// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";
import {ISwapRouter} from "../interfaces/ISwapRouter.sol";

/// @notice Fixed-price swap adapter for local tests. Same interface as the real
/// Uniswap adapter, including the minimum output check. Not for production.
contract MockRouter is ISwapRouter {
    uint256 public constant BPS = 10_000;

    address public owner;
    uint16 public feeBps;
    mapping(address => uint256) public priceUsd;

    error NotOwner();
    error UnsupportedToken(address token);
    error InvalidMinOutput();
    error SlippageTooHigh(uint256 amountOut, uint256 minAmountOut);
    error TransferFailed();

    constructor(uint16 feeBps_) {
        owner = msg.sender;
        feeBps = feeBps_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function setPrice(address token, uint256 priceUsd_) external onlyOwner {
        priceUsd[token] = priceUsd_;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        address tokenIn,
        address tokenOut,
        uint256 minAmountOut,
        address recipient
    ) external override returns (uint256 amountOut) {
        if (minAmountOut == 0) revert InvalidMinOutput();
        uint256 priceIn = priceUsd[tokenIn];
        uint256 priceOut = priceUsd[tokenOut];
        if (priceIn == 0) revert UnsupportedToken(tokenIn);
        if (priceOut == 0) revert UnsupportedToken(tokenOut);

        _pull(tokenIn, msg.sender, amountIn);

        amountOut = (amountIn * priceIn * (BPS - feeBps)) / (BPS * priceOut);
        if (amountOut < minAmountOut) revert SlippageTooHigh(amountOut, minAmountOut);
        require(IERC20(tokenOut).balanceOf(address(this)) >= amountOut, "router liquidity");
        _push(tokenOut, recipient, amountOut);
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
