// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {IAaveV3Pool} from "./interfaces/IAaveV3Pool.sol";
import {ILiquidationMarket} from "./interfaces/ILiquidationMarket.sol";

/// @title AaveV3Adapter
/// @notice Connects KinderLiquidator to a real Aave v3 Pool.
/// @dev The liquidator calls `liquidate`. The adapter pulls `debtToCover` from the
/// liquidator, approves the Pool, calls `liquidationCall`, and forwards the seized
/// collateral back to the liquidator.
///
/// Two collateral paths are supported:
/// - default (`receiveAToken = false`): the Pool sends the underlying collateral.
/// - alternate (`receiveAToken = true`): the Pool sends aTokens, and the adapter
///   redeems them for the underlying collateral through `Pool.withdraw`.
///   This path is needed when the liquidator cannot receive the underlying directly
///   or when the owner chooses it.
///
/// If the Pool repays less than `debtToCover` (close factor, collateral cap), the
/// adapter returns the unused debt asset to the liquidator, so the flash loan can
/// still be repaid.
contract AaveV3Adapter is ILiquidationMarket {
    uint256 public constant PRICE_SCALE = 1e18;

    address public owner;
    IAaveV3Pool public immutable pool;
    bool public receiveAToken;

    event ReceiveATokenUpdated(bool useAToken);
    event LiquidationForwarded(
        address indexed borrower,
        address indexed collateralAsset,
        address indexed debtAsset,
        uint256 debtRepaid,
        uint256 collateralSeized,
        bool viaAToken
    );

    error NotOwner();
    error ZeroAddress();
    error HealthyPosition(uint256 healthFactor);
    error InvalidAmount();
    error NothingToLiquidate();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address pool_, address owner_, bool receiveAToken_) {
        if (pool_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        pool = IAaveV3Pool(pool_);
        owner = owner_;
        receiveAToken = receiveAToken_;
        emit ReceiveATokenUpdated(receiveAToken_);
    }

    /// @notice Switches between the default path (underlying collateral) and the
    /// alternate path (aToken collateral, then redeem).
    function setReceiveAToken(bool useAToken) external onlyOwner {
        receiveAToken = useAToken;
        emit ReceiveATokenUpdated(useAToken);
    }

    function setOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }

    /// @inheritdoc ILiquidationMarket
    function getUserAccountData(address user)
        external
        view
        override
        returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor)
    {
        (collateralValueUsd, debtValueUsd, , , , healthFactor) = pool.getUserAccountData(user);
    }

    /// @inheritdoc ILiquidationMarket
    function liquidate(
        address borrower,
        address debtAsset,
        address collateralAsset,
        uint256 debtToCover
    ) external override returns (uint256 debtRepaid, uint256 collateralSeized) {
        if (debtAsset == address(0) || collateralAsset == address(0)) revert ZeroAddress();
        if (debtToCover == 0) revert InvalidAmount();

        (, , , , , uint256 healthFactor) = pool.getUserAccountData(borrower);
        if (healthFactor >= PRICE_SCALE) revert HealthyPosition(healthFactor);

        bool viaAToken = receiveAToken;

        // Pull the debt asset from the liquidator and approve the Pool.
        _pull(debtAsset, msg.sender, debtToCover);
        _approve(debtAsset, address(pool), debtToCover);
        uint256 debtBalance = IERC20(debtAsset).balanceOf(address(this));
        uint256 collateralBefore = IERC20(collateralAsset).balanceOf(address(this));

        pool.liquidationCall(collateralAsset, debtAsset, borrower, debtToCover, viaAToken);

        // Alternate path: the Pool sent aTokens. Redeem all of them for underlying.
        if (viaAToken) {
            pool.withdraw(collateralAsset, type(uint256).max, address(this));
        }

        uint256 debtAfter = IERC20(debtAsset).balanceOf(address(this));
        debtRepaid = debtBalance > debtAfter ? debtBalance - debtAfter : 0;
        if (debtRepaid == 0) revert NothingToLiquidate();

        collateralSeized = IERC20(collateralAsset).balanceOf(address(this)) - collateralBefore;
        if (collateralSeized == 0) revert NothingToLiquidate();

        // Return unused debt (close factor, collateral cap) and the collateral to the
        // liquidator.
        uint256 unusedDebt = debtToCover - debtRepaid;
        if (unusedDebt > 0) _push(debtAsset, msg.sender, unusedDebt);
        _push(collateralAsset, msg.sender, collateralSeized);

        emit LiquidationForwarded(borrower, collateralAsset, debtAsset, debtRepaid, collateralSeized, viaAToken);
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------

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
