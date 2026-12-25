// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice The parts of the Aave v3 Pool used by the Kinder Aave adapter.
/// @dev Matches the Aave v3 Pool interface (Base Sepolia, Base, Ethereum).
interface IAaveV3Pool {
    function liquidationCall(
        address collateralAsset,
        address debtAsset,
        address user,
        uint256 debtToCover,
        bool receiveAToken
    ) external;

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
        );

    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
}
