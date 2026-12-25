// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {IFlashLender, IFlashLoanSimpleReceiver} from "../interfaces/IFlashLender.sol";

/// @notice Flash lender with the Aave v3 `flashLoanSimple` flow for local tests.
/// @dev Pulls `amount + premium` from the receiver after `executeOperation`.
contract MockFlashLender is IFlashLender {
    uint256 public constant BPS = 10_000;

    address public owner;
    uint256 public feeBps;

    event FlashLoan(address indexed receiver, address indexed asset, uint256 amount, uint256 premium);

    error NotOwner();
    error InsufficientLiquidity();
    error CallbackFailed();
    error NotRepaid(uint256 balanceAfter, uint256 owed);

    constructor(uint256 feeBps_) {
        owner = msg.sender;
        feeBps = feeBps_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function setFeeBps(uint256 feeBps_) external onlyOwner {
        feeBps = feeBps_;
    }

    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16
    ) external override {
        IERC20 token = IERC20(asset);
        if (token.balanceOf(address(this)) < amount) revert InsufficientLiquidity();

        uint256 premium = (amount * feeBps) / BPS;
        uint256 owed = amount + premium;

        uint256 balanceBefore = token.balanceOf(address(this));
        require(token.transfer(receiverAddress, amount), "transfer failed");

        bool ok = IFlashLoanSimpleReceiver(receiverAddress).executeOperation(
            asset, amount, premium, msg.sender, params
        );
        if (!ok) revert CallbackFailed();

        require(token.transferFrom(receiverAddress, address(this), owed), "repay failed");
        if (token.balanceOf(address(this)) < balanceBefore + premium) revert NotRepaid(token.balanceOf(address(this)), owed);

        emit FlashLoan(receiverAddress, asset, amount, premium);
    }
}
