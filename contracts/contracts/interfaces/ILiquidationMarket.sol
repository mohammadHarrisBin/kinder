// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice A lending market Kinder can liquidate on.
/// @dev The local MockLendingPool implements this. A real adapter for Aave v3 or
/// Morpho must implement the same two functions.
interface ILiquidationMarket {
    /// @return collateralValueUsd Collateral value in USD, 18 decimals.
    /// @return debtValueUsd Debt value in USD, 18 decimals.
    /// @return healthFactor Position health, 18 decimals. Below 1e18 is liquidatable.
    function getUserAccountData(address user)
        external
        view
        returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor);

    /// @notice Liquidates `borrower`. The caller pays `debtToCover` of the debt asset
    /// and receives seized collateral.
    /// @return debtRepaid Amount of debt asset pulled from the caller.
    /// @return collateralSeized Amount of collateral asset sent to the caller.
    function liquidate(
        address borrower,
        address debtAsset,
        address collateralAsset,
        uint256 debtToCover
    ) external returns (uint256 debtRepaid, uint256 collateralSeized);
}
