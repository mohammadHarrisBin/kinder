// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Flash loan entry point with the Aave v3 Pool `flashLoanSimple` signature.
interface IFlashLender {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

/// @notice Callback with the Aave v3 `IFlashLoanSimpleReceiver` signature.
interface IFlashLoanSimpleReceiver {
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool);
}
