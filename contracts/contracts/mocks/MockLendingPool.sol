// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {ILiquidationMarket} from "../interfaces/ILiquidationMarket.sol";

/// @notice A tiny one-pair lending market for local tests. Not for production.
/// @dev Exposes `getUserAccountData` with the same shape as Aave v3.
contract MockLendingPool is ILiquidationMarket {
    uint256 public constant BPS = 10_000;
    uint256 public constant PRICE_SCALE = 1e18;

    IERC20 public immutable collateralToken;
    IERC20 public immutable debtToken;

    address public owner;

    uint256 public collateralPriceUsd;
    uint256 public debtPriceUsd;
    uint16 public ltvBps;
    uint16 public liquidationThresholdBps;
    uint16 public liquidationBonusBps;
    uint16 public closeFactorBps;

    mapping(address => uint256) public collateral;
    mapping(address => uint256) public debt;

    event CollateralDeposited(address indexed user, uint256 amount);
    event Borrowed(address indexed user, uint256 amount);
    event Liquidated(
        address indexed borrower,
        address indexed liquidator,
        uint256 debtRepaid,
        uint256 collateralSeized
    );
    event PricesUpdated(uint256 collateralPriceUsd, uint256 debtPriceUsd);

    error NotOwner();
    error HealthyPosition(uint256 healthFactor);
    error InvalidAmount();
    error LtvTooHigh();
    error NothingToLiquidate();
    error TransferFailed();

    constructor(
        address collateralToken_,
        address debtToken_,
        uint256 collateralPriceUsd_,
        uint256 debtPriceUsd_,
        uint16 ltvBps_,
        uint16 liquidationThresholdBps_,
        uint16 liquidationBonusBps_,
        uint16 closeFactorBps_
    ) {
        collateralToken = IERC20(collateralToken_);
        debtToken = IERC20(debtToken_);
        collateralPriceUsd = collateralPriceUsd_;
        debtPriceUsd = debtPriceUsd_;
        ltvBps = ltvBps_;
        liquidationThresholdBps = liquidationThresholdBps_;
        liquidationBonusBps = liquidationBonusBps_;
        closeFactorBps = closeFactorBps_;
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice Test helper: moves prices so a position can become unhealthy.
    function setPrices(uint256 collateralPriceUsd_, uint256 debtPriceUsd_) external onlyOwner {
        collateralPriceUsd = collateralPriceUsd_;
        debtPriceUsd = debtPriceUsd_;
        emit PricesUpdated(collateralPriceUsd_, debtPriceUsd_);
    }

    function depositCollateral(uint256 amount) external {
        if (amount == 0) revert InvalidAmount();
        _pull(address(collateralToken), msg.sender, amount);
        collateral[msg.sender] += amount;
        emit CollateralDeposited(msg.sender, amount);
    }

    function borrow(uint256 amount) external {
        if (amount == 0) revert InvalidAmount();
        uint256 newDebt = debt[msg.sender] + amount;
        (uint256 collateralValueUsd, , ) = this.getUserAccountData(msg.sender);
        uint256 newDebtUsd = (newDebt * debtPriceUsd) / PRICE_SCALE;
        if (newDebtUsd * BPS > collateralValueUsd * ltvBps) revert LtvTooHigh();
        debt[msg.sender] = newDebt;
        _push(address(debtToken), msg.sender, amount);
        emit Borrowed(msg.sender, amount);
    }

    function getUserAccountData(address user)
        external
        view
        override
        returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor)
    {
        collateralValueUsd = (collateral[user] * collateralPriceUsd) / PRICE_SCALE;
        debtValueUsd = (debt[user] * debtPriceUsd) / PRICE_SCALE;
        if (debtValueUsd == 0) {
            healthFactor = type(uint256).max;
        } else {
            healthFactor = (collateralValueUsd * liquidationThresholdBps * PRICE_SCALE)
                / (BPS * debtValueUsd);
        }
    }

    function liquidate(
        address borrower,
        address debtAsset,
        address collateralAsset,
        uint256 debtToCover
    ) external override returns (uint256 debtRepaid, uint256 collateralSeized) {
        if (debtAsset != address(debtToken) || collateralAsset != address(collateralToken)) revert InvalidAmount();
        (, , uint256 healthFactor) = this.getUserAccountData(borrower);
        if (healthFactor >= PRICE_SCALE) revert HealthyPosition(healthFactor);

        uint256 borrowerDebt = debt[borrower];
        uint256 borrowerCollateral = collateral[borrower];
        if (borrowerDebt == 0 || borrowerCollateral == 0) revert NothingToLiquidate();

        uint256 maxRepay = (borrowerDebt * closeFactorBps) / BPS;
        debtRepaid = debtToCover > maxRepay ? maxRepay : debtToCover;

        // Seized collateral = repaid value * (1 + bonus) / collateral price.
        collateralSeized = (debtRepaid * debtPriceUsd * (BPS + liquidationBonusBps))
            / (BPS * collateralPriceUsd);

        // Cap by the borrower's collateral and scale the repayment down.
        if (collateralSeized > borrowerCollateral) {
            collateralSeized = borrowerCollateral;
            debtRepaid = (borrowerCollateral * collateralPriceUsd * BPS)
                / (debtPriceUsd * (BPS + liquidationBonusBps));
        }
        if (debtRepaid == 0 || collateralSeized == 0) revert NothingToLiquidate();

        debt[borrower] = borrowerDebt - debtRepaid;
        collateral[borrower] = borrowerCollateral - collateralSeized;

        _pull(address(debtToken), msg.sender, debtRepaid);
        _push(address(collateralToken), msg.sender, collateralSeized);

        emit Liquidated(borrower, msg.sender, debtRepaid, collateralSeized);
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
}
