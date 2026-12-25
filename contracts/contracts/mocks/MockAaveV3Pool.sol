// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";

/// @notice Minimal aToken for local tests. Mint and burn are pool-only.
contract MockAToken {
    string public name = "Mock aToken";
    string public symbol = "amTOKEN";
    uint8 public constant decimals = 18;
    address public immutable pool;
    mapping(address => uint256) public balanceOf;

    error OnlyPool();
    error InsufficientBalance();

    constructor(address pool_) {
        pool = pool_;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != pool) revert OnlyPool();
        balanceOf[to] += amount;
    }

    function burn(address from, uint256 amount) external {
        if (msg.sender != pool) revert OnlyPool();
        if (balanceOf[from] < amount) revert InsufficientBalance();
        balanceOf[from] -= amount;
    }
}

/// @notice Mimics the Aave v3 Pool functions used by AaveV3Adapter for local tests.
/// @dev `liquidationCall` supports both receiveAToken paths. Not for production.
contract MockAaveV3Pool {
    uint256 public constant BPS = 10_000;
    uint256 public constant PRICE_SCALE = 1e18;

    address public owner;
    IERC20 public immutable collateralToken;
    IERC20 public immutable debtToken;
    MockAToken public aToken;

    uint256 public collateralPriceUsd;
    uint256 public debtPriceUsd;
    uint16 public ltvBps = 8000;
    uint16 public liquidationThresholdBps = 8250;
    uint16 public liquidationBonusBps = 1000;
    uint16 public closeFactorBps = 5000;

    mapping(address => uint256) public collateral;
    mapping(address => uint256) public debt;

    event LiquidationCall(
        address indexed collateralAsset,
        address indexed debtAsset,
        address indexed user,
        uint256 debtToCover,
        bool receiveAToken,
        uint256 debtRepaid,
        uint256 collateralSeized
    );

    error NotOwner();
    error HealthyPosition(uint256 healthFactor);
    error InvalidAmount();
    error NothingToLiquidate();
    error TransferFailed();

    constructor(address collateralToken_, address debtToken_, uint256 collateralPriceUsd_, uint256 debtPriceUsd_) {
        owner = msg.sender;
        collateralToken = IERC20(collateralToken_);
        debtToken = IERC20(debtToken_);
        collateralPriceUsd = collateralPriceUsd_;
        debtPriceUsd = debtPriceUsd_;
        aToken = new MockAToken(address(this));
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function setPrices(uint256 collateralPriceUsd_, uint256 debtPriceUsd_) external onlyOwner {
        collateralPriceUsd = collateralPriceUsd_;
        debtPriceUsd = debtPriceUsd_;
    }

    /// @notice Test setup: sets the borrower's collateral and debt balances.
    function setPosition(address user, uint256 collateralAmount, uint256 debtAmount) external onlyOwner {
        collateral[user] = collateralAmount;
        debt[user] = debtAmount;
    }

    /// @notice Aave v3 shape: six return values.
    function getUserAccountData(address user)
        external
        view
        returns (
            uint256 totalCollateralBase,
            uint256 totalDebtBase,
            uint256 availableBorrowsBase,
            uint256 currentLiquidationThreshold,
            uint256 ltv,
            uint256 healthFactor
        )
    {
        totalCollateralBase = (collateral[user] * collateralPriceUsd) / PRICE_SCALE;
        totalDebtBase = (debt[user] * debtPriceUsd) / PRICE_SCALE;
        currentLiquidationThreshold = liquidationThresholdBps;
        ltv = ltvBps;
        availableBorrowsBase = 0;
        if (totalDebtBase == 0) {
            healthFactor = type(uint256).max;
        } else {
            healthFactor = (totalCollateralBase * liquidationThresholdBps * PRICE_SCALE)
                / (BPS * totalDebtBase);
        }
    }

    function liquidationCall(
        address collateralAsset,
        address debtAsset,
        address user,
        uint256 debtToCover,
        bool receiveAToken
    ) external {
        if (collateralAsset != address(collateralToken) || debtAsset != address(debtToken)) revert InvalidAmount();
        (, , , , , uint256 healthFactor) = this.getUserAccountData(user);
        if (healthFactor >= PRICE_SCALE) revert HealthyPosition(healthFactor);

        uint256 userDebt = debt[user];
        uint256 userCollateral = collateral[user];
        if (userDebt == 0 || userCollateral == 0) revert NothingToLiquidate();

        uint256 maxRepay = (userDebt * closeFactorBps) / BPS;
        uint256 repay = debtToCover > maxRepay ? maxRepay : debtToCover;
        uint256 seize = (repay * debtPriceUsd * (BPS + liquidationBonusBps)) / (BPS * collateralPriceUsd);
        if (seize > userCollateral) {
            seize = userCollateral;
            repay = (userCollateral * collateralPriceUsd * BPS) / (debtPriceUsd * (BPS + liquidationBonusBps));
        }
        if (repay == 0 || seize == 0) revert NothingToLiquidate();

        debt[user] = userDebt - repay;
        collateral[user] = userCollateral - seize;

        _pull(debtAsset, msg.sender, repay);
        if (receiveAToken) {
            aToken.mint(msg.sender, seize);
        } else {
            _push(collateralAsset, msg.sender, seize);
        }

        emit LiquidationCall(collateralAsset, debtAsset, user, debtToCover, receiveAToken, repay, seize);
    }

    function withdraw(address asset, uint256 amount, address to) external returns (uint256) {
        if (asset != address(collateralToken)) revert InvalidAmount();
        uint256 balance = aToken.balanceOf(msg.sender);
        uint256 burned = amount == type(uint256).max ? balance : amount;
        if (burned == 0) revert InvalidAmount();
        aToken.burn(msg.sender, burned);
        _push(asset, to, burned);
        return burned;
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
