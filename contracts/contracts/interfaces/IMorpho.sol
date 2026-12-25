// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice The parts of Morpho Blue (v1.0.0) used by Kinder.
/// @dev Matches the Morpho Blue singleton deployed at
/// 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb on Ethereum, Base and Base Sepolia.
/// The market id is `keccak256(abi.encode(marketParams))`.
struct MarketParams {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

struct Position {
    uint256 supplyShares;
    uint128 borrowShares;
    uint128 collateral;
}

struct Market {
    uint128 totalSupplyAssets;
    uint128 totalSupplyShares;
    uint128 totalBorrowAssets;
    uint128 totalBorrowShares;
    uint128 lastUpdate;
    uint128 fee;
}

interface IOracle {
    /// @notice Price of 1 collateral token in loan token, scaled by 1e36.
    function price() external view returns (uint256);
}

interface IMorpho {
    /// @notice Liquidates `borrower`. Exactly one of `seizedAssets` and `repaidShares`
    /// must be zero. With `seizedAssets = 0`, `repaidShares` debt shares are repaid in
    /// loan token and the matching collateral goes to `msg.sender`.
    /// @return Collateral sent to the caller, then loan token pulled from the caller.
    function liquidate(
        MarketParams memory marketParams,
        address borrower,
        uint256 seizedAssets,
        uint256 repaidShares,
        bytes calldata data
    ) external returns (uint256, uint256);

    function position(bytes32 id, address user) external view returns (Position memory);

    function market(bytes32 id) external view returns (Market memory);

    function idToMarketParams(bytes32 id) external view returns (MarketParams memory);
}
