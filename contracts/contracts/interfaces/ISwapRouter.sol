// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Swap adapter used by KinderLiquidator. Pulls `amountIn` of `tokenIn` from
/// the caller and sends at least `minAmountOut` of `tokenOut` to `recipient`.
interface ISwapRouter {
    function swapExactTokensForTokens(
        uint256 amountIn,
        address tokenIn,
        address tokenOut,
        uint256 minAmountOut,
        address recipient
    ) external returns (uint256 amountOut);
}
