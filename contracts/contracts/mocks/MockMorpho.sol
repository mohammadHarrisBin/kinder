// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {IOracle, Market, MarketParams, Position} from "../interfaces/IMorpho.sol";

/// @notice Price oracle for the local Morpho mock. Price is scaled by 1e36.
contract MockMorphoOracle is IOracle {
    uint256 public override price;

    constructor(uint256 price_) {
        price = price_;
    }

    function setPrice(uint256 price_) external {
        price = price_;
    }
}

/// @notice Mimics the Morpho Blue functions used by MorphoAdapter for local tests.
/// @dev Not a full Morpho implementation. It keeps the same storage shape
/// (market id = keccak256(abi.encode(marketParams)), positions in shares, market
/// totals) and the same health and liquidation math, including Morpho's virtual
/// shares (1e6) and liquidation incentive factor. Not for production.
contract MockMorpho {
    uint256 public constant WAD = 1e18;
    uint256 public constant ORACLE_PRICE_SCALE = 1e36;
    uint256 public constant VIRTUAL_SHARES = 1e6;
    uint256 public constant VIRTUAL_ASSETS = 1;
    uint256 public constant LIQUIDATION_CURSOR = 0.3e18;
    uint256 public constant MAX_LIQUIDATION_INCENTIVE_FACTOR = 1.15e18;

    mapping(bytes32 => Market) private _markets;
    mapping(bytes32 => mapping(address => Position)) private _positions;
    mapping(bytes32 => MarketParams) private _params;
    mapping(bytes32 => bool) private _created;
    mapping(bytes32 => uint256) public totalBorrowAssetsCheck;

    event Liquidate(
        bytes32 indexed id,
        address indexed caller,
        address indexed borrower,
        uint256 repaidAssets,
        uint256 repaidShares,
        uint256 seizedAssets
    );

    error MarketNotCreated();
    error AlreadyCreated();
    error InconsistentInput();
    error HealthyPosition();
    error InsufficientBorrowShares();
    error InsufficientCollateral();
    error InvalidAmount();
    error TransferFailed();

    function idFor(MarketParams memory p) public pure returns (bytes32) {
        return keccak256(abi.encode(p));
    }

    function createMarket(MarketParams calldata p) external returns (bytes32 id) {
        id = idFor(p);
        if (_created[id]) revert AlreadyCreated();
        _created[id] = true;
        _params[id] = p;
        _markets[id].lastUpdate = uint128(block.timestamp);
    }

    /// @notice Test setup: sets the borrower's collateral and debt. Shares are 1e6
    /// per asset unit, so the virtual share math is exact and 1:1.
    function setPosition(MarketParams calldata p, address user, uint128 collateral, uint128 borrowAssets) external {
        bytes32 id = idFor(p);
        if (!_created[id]) revert MarketNotCreated();
        Position storage pos = _positions[id][user];
        Market storage m = _markets[id];

        uint256 oldAssets = uint256(pos.borrowShares) / VIRTUAL_SHARES;
        uint256 newTotal = uint256(m.totalBorrowAssets) - oldAssets + borrowAssets;
        m.totalBorrowAssets = uint128(newTotal);
        m.totalBorrowShares = uint128(newTotal * VIRTUAL_SHARES);
        pos.borrowShares = uint128(uint256(borrowAssets) * VIRTUAL_SHARES);
        pos.collateral = collateral;
        _markets[id] = m;
    }

    function idToMarketParams(bytes32 id) external view returns (MarketParams memory) {
        return _params[id];
    }

    function position(bytes32 id, address user) external view returns (Position memory) {
        return _positions[id][user];
    }

    function market(bytes32 id) external view returns (Market memory) {
        return _markets[id];
    }

    /// @notice Convenience for the bot on the local chain: current debt of a user.
    function debtOf(bytes32 id, address user) external view returns (uint256) {
        Position memory pos = _positions[id][user];
        if (pos.borrowShares == 0) return 0;
        Market memory m = _markets[id];
        return _toAssetsUp(pos.borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
    }

    /// @notice Morpho's liquidation incentive factor: min(1.15, 1 / (1 - 0.3 * (1 - lltv))).
    function liquidationIncentiveFactor(uint256 lltv) public pure returns (uint256) {
        uint256 oneMinusLltv = WAD - lltv;
        uint256 denominator = WAD - (LIQUIDATION_CURSOR * oneMinusLltv) / WAD;
        uint256 factor = (WAD * WAD) / denominator;
        return factor < MAX_LIQUIDATION_INCENTIVE_FACTOR ? factor : MAX_LIQUIDATION_INCENTIVE_FACTOR;
    }

    function isHealthy(MarketParams memory p, bytes32 id, address borrower) public view returns (bool) {
        Position memory pos = _positions[id][borrower];
        if (pos.borrowShares == 0) return true;
        Market memory m = _markets[id];
        uint256 borrowed = _toAssetsUp(pos.borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
        uint256 collateralValue = (uint256(pos.collateral) * IOracle(p.oracle).price()) / ORACLE_PRICE_SCALE;
        uint256 maxBorrow = (collateralValue * p.lltv) / WAD;
        return maxBorrow >= borrowed;
    }

    /// @notice Same signature as Morpho Blue v1.0.0 `liquidate`. Only the
    /// `seizedAssets = 0` (repay shares) path is implemented.
    function liquidate(
        MarketParams calldata p,
        address borrower,
        uint256 seizedAssets,
        uint256 repaidShares,
        bytes calldata /* data */
    ) external returns (uint256, uint256) {
        bytes32 id = idFor(p);
        if (!_created[id]) revert MarketNotCreated();
        if (seizedAssets != 0 || repaidShares == 0) revert InconsistentInput();
        if (isHealthy(p, id, borrower)) revert HealthyPosition();

        Position storage pos = _positions[id][borrower];
        if (repaidShares > uint256(pos.borrowShares)) revert InsufficientBorrowShares();
        Market storage m = _markets[id];

        uint256 collateralPrice = IOracle(p.oracle).price();
        uint256 repaidAssets = _toAssetsUp(repaidShares, m.totalBorrowAssets, m.totalBorrowShares);
        uint256 seized = (repaidAssets * liquidationIncentiveFactor(p.lltv)) / WAD;
        seized = (seized * ORACLE_PRICE_SCALE) / collateralPrice;
        if (seized == 0) revert InvalidAmount();
        if (seized > uint256(pos.collateral)) revert InsufficientCollateral();

        pos.borrowShares -= uint128(repaidShares);
        pos.collateral -= uint128(seized);
        m.totalBorrowShares -= uint128(repaidShares);
        m.totalBorrowAssets -= uint128(repaidAssets);

        _push(p.collateralToken, msg.sender, seized);
        _pull(p.loanToken, msg.sender, repaidAssets);

        emit Liquidate(id, msg.sender, borrower, repaidAssets, repaidShares, seized);
        return (seized, repaidAssets);
    }

    function _toAssetsUp(uint256 shares, uint128 totalAssets, uint128 totalShares) private pure returns (uint256) {
        uint256 numerator = shares * (uint256(totalAssets) + VIRTUAL_ASSETS);
        uint256 denominator = uint256(totalShares) + VIRTUAL_SHARES;
        return (numerator + denominator - 1) / denominator;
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
