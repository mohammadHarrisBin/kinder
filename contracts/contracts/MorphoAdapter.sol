// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {ILiquidationMarket} from "./interfaces/ILiquidationMarket.sol";
import {IMorpho, IOracle, Market, MarketParams, Position} from "./interfaces/IMorpho.sol";

/// @title MorphoAdapter
/// @notice Connects KinderLiquidator to one Morpho Blue market.
/// @dev Same shape as AaveV3Adapter. The adapter is tied to one Morpho market
/// (loan token, collateral token, oracle, IRM, LLTV). The owner can point it at
/// another market with `setMarketParams` if a market is created with new parameters.
///
/// Flow inside `liquidate`:
/// 1. Check the position is unhealthy (health factor below 1.00).
/// 2. Pull `debtToCover` of the loan token from the liquidator and approve Morpho.
/// 3. Convert the loan amount to Morpho borrow shares (round down, capped at the
///    borrower's shares) and call `Morpho.liquidate(params, borrower, 0, shares, "")`.
/// 4. Forward the seized collateral and any unused loan token back to the liquidator.
///
/// Shares and assets follow Morpho's virtual shares/assets math (1e6 virtual shares).
contract MorphoAdapter is ILiquidationMarket {
    uint256 public constant WAD = 1e18;
    uint256 public constant ORACLE_PRICE_SCALE = 1e36;
    uint256 public constant VIRTUAL_SHARES = 1e6;
    uint256 public constant VIRTUAL_ASSETS = 1;

    address public owner;
    IMorpho public immutable morpho;
    MarketParams public marketParams;
    bytes32 public marketId;

    event MarketParamsUpdated(bytes32 indexed marketId);
    event MorphoLiquidationForwarded(
        bytes32 indexed marketId,
        address indexed borrower,
        address indexed collateralAsset,
        address debtAsset,
        uint256 debtRepaid,
        uint256 collateralSeized
    );

    error NotOwner();
    error ZeroAddress();
    error InvalidLltv(uint256 lltv);
    error WrongMarket(address debtAsset, address collateralAsset);
    error HealthyPosition(uint256 healthFactor);
    error InvalidAmount();
    error NothingToLiquidate();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address morpho_, address owner_, MarketParams memory params_) {
        if (morpho_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        morpho = IMorpho(morpho_);
        owner = owner_;
        _setMarketParams(params_);
    }

    function setMarketParams(MarketParams calldata params) external onlyOwner {
        _setMarketParams(params);
    }

    function setOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }

    /// @notice Health factor of a borrower on this market, 18 decimals.
    /// @dev `healthFactor = collateral * price / 1e36 * lltv / borrowAssets`.
    /// Below 1e18 the position is liquidatable. Values follow Morpho's own health
    /// check, so `healthFactor < 1e18` is exactly when Morpho allows liquidation.
    /// Interest since the last market update is not included (Morpho accrues it on
    /// every state-changing call).
    function getUserAccountData(address user)
        external
        view
        override
        returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor)
    {
        Position memory pos = morpho.position(marketId, user);
        if (pos.borrowShares == 0) return (0, 0, type(uint256).max);

        Market memory m = morpho.market(marketId);
        uint256 borrowAssets = _toAssetsUp(pos.borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
        uint256 collateralValue = (uint256(pos.collateral) * IOracle(marketParams.oracle).price()) / ORACLE_PRICE_SCALE;

        if (borrowAssets == 0) return (collateralValue, 0, type(uint256).max);

        uint256 maxBorrow = (collateralValue * marketParams.lltv) / WAD;
        healthFactor = (maxBorrow * WAD) / borrowAssets;

        // Both values are in the loan asset, scaled to 18 decimals. They are not USD;
        // the liquidator only uses the health factor.
        uint256 scale = _decimalScale(marketParams.loanToken);
        collateralValueUsd = collateralValue * scale;
        debtValueUsd = borrowAssets * scale;
    }

    /// @inheritdoc ILiquidationMarket
    function liquidate(
        address borrower,
        address debtAsset,
        address collateralAsset,
        uint256 debtToCover
    ) external override returns (uint256 debtRepaid, uint256 collateralSeized) {
        if (debtAsset != marketParams.loanToken || collateralAsset != marketParams.collateralToken) {
            revert WrongMarket(debtAsset, collateralAsset);
        }
        if (borrower == address(0)) revert ZeroAddress();
        if (debtToCover == 0) revert InvalidAmount();

        (, , uint256 healthFactor) = this.getUserAccountData(borrower);
        if (healthFactor >= WAD) revert HealthyPosition(healthFactor);

        uint256 repaidShares = _sharesToRepay(borrower, debtToCover);

        // Pull the loan token from the liquidator and approve Morpho. Morpho pulls
        // only the repaid assets (at most debtToCover); the rest is returned below.
        _pull(debtAsset, msg.sender, debtToCover);
        _approve(debtAsset, address(morpho), debtToCover);
        uint256 debtBefore = IERC20(debtAsset).balanceOf(address(this));
        uint256 collateralBefore = IERC20(collateralAsset).balanceOf(address(this));

        morpho.liquidate(marketParams, borrower, 0, repaidShares, "");

        uint256 debtAfter = IERC20(debtAsset).balanceOf(address(this));
        if (debtBefore <= debtAfter) revert NothingToLiquidate();
        debtRepaid = debtBefore - debtAfter;
        if (debtRepaid == 0 || debtRepaid > debtToCover) revert NothingToLiquidate();

        collateralSeized = IERC20(collateralAsset).balanceOf(address(this)) - collateralBefore;
        if (collateralSeized == 0) revert NothingToLiquidate();

        uint256 unusedDebt = debtToCover - debtRepaid;
        if (unusedDebt > 0) _push(debtAsset, msg.sender, unusedDebt);
        _push(collateralAsset, msg.sender, collateralSeized);

        emit MorphoLiquidationForwarded(marketId, borrower, collateralAsset, debtAsset, debtRepaid, collateralSeized);
    }

    /// @dev Morpho takes repaidShares, not an asset amount. Round shares down so the
    /// repaid assets never exceed debtToCover. Cap at the borrower's shares so the
    /// position is fully closed instead of reverting.
    function _sharesToRepay(address borrower, uint256 debtToCover) private view returns (uint256) {
        Position memory pos = morpho.position(marketId, borrower);
        if (pos.borrowShares == 0 || pos.collateral == 0) revert NothingToLiquidate();
        Market memory m = morpho.market(marketId);
        uint256 shares = _toSharesDown(debtToCover, m.totalBorrowAssets, m.totalBorrowShares);
        if (shares > uint256(pos.borrowShares)) shares = uint256(pos.borrowShares);
        if (shares == 0) revert InvalidAmount();
        return shares;
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------

    function _setMarketParams(MarketParams memory p) private {
        if (p.loanToken == address(0) || p.collateralToken == address(0) || p.oracle == address(0)) {
            revert ZeroAddress();
        }
        if (p.loanToken == p.collateralToken) revert InvalidAmount();
        if (p.lltv == 0 || p.lltv >= WAD) revert InvalidLltv(p.lltv);
        marketParams = p;
        marketId = keccak256(abi.encode(p));
        emit MarketParamsUpdated(marketId);
    }

    /// @dev Morpho's `toAssetsUp`: shares * (totalAssets + 1) / (totalShares + 1e6), rounded up.
    function _toAssetsUp(uint256 shares, uint128 totalAssets, uint128 totalShares) private pure returns (uint256) {
        uint256 numerator = shares * (uint256(totalAssets) + VIRTUAL_ASSETS);
        uint256 denominator = uint256(totalShares) + VIRTUAL_SHARES;
        return (numerator + denominator - 1) / denominator;
    }

    /// @dev Morpho's `toSharesDown`: assets * (totalShares + 1e6) / (totalAssets + 1), rounded down.
    function _toSharesDown(uint256 assets, uint128 totalAssets, uint128 totalShares) private pure returns (uint256) {
        return (assets * (uint256(totalShares) + VIRTUAL_SHARES)) / (uint256(totalAssets) + VIRTUAL_ASSETS);
    }

    /// @dev Scale for a loan token with fewer than 18 decimals. 18-decimal tokens: 1.
    function _decimalScale(address token) private view returns (uint256) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSelector(0x313ce567)); // decimals()
        if (!ok || data.length < 32) return 1;
        uint256 decimals = abi.decode(data, (uint256));
        if (decimals >= 18) return 1;
        return 10 ** (18 - decimals);
    }

    function _pull(address token, address from, uint256 amount) private {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _push(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _approve(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
