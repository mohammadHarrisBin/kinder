// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";

/// @notice Mimics Uniswap v3 SwapRouter02 `exactInputSingle` for local tests.
/// @dev Fixed prices per token, fee tier in hundredths of a basis point
/// (500 = 0.05% = 5 bps). Reverts with SlippageTooHigh when the output is below
/// `amountOutMinimum`, like the real router does.
contract MockUniswapV3Router {
    uint256 public constant BPS = 10_000;
    uint256 public constant PRICE_SCALE = 1e18;

    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    mapping(address => uint256) public priceUsd;

    error UnsupportedToken(address token);
    error SlippageTooHigh(uint256 amountOut, uint256 minimum);
    error TransferFailed();

    function setPrice(address token, uint256 priceUsd_) external {
        priceUsd[token] = priceUsd_;
    }

    function quote(uint256 amountIn, address tokenIn, address tokenOut, uint24 fee)
        public
        view
        returns (uint256)
    {
        uint256 priceIn = priceUsd[tokenIn];
        uint256 priceOut = priceUsd[tokenOut];
        if (priceIn == 0) revert UnsupportedToken(tokenIn);
        if (priceOut == 0) revert UnsupportedToken(tokenOut);
        uint256 feeBps = uint256(fee) / 100;
        return (amountIn * priceIn * (BPS - feeBps)) / (BPS * priceOut);
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external returns (uint256 amountOut) {
        amountOut = quote(p.amountIn, p.tokenIn, p.tokenOut, p.fee);
        if (amountOut < p.amountOutMinimum) revert SlippageTooHigh(amountOut, p.amountOutMinimum);
        _pull(p.tokenIn, msg.sender, p.amountIn);
        require(IERC20(p.tokenOut).balanceOf(address(this)) >= amountOut, "router liquidity");
        _push(p.tokenOut, p.recipient, amountOut);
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

/// @notice Mimics Uniswap v3 QuoterV2 `quoteExactInputSingle` for local tests.
/// @dev Has its own price map so a test can model a quote that is stale compared
/// with the execution price (the slippage case).
contract MockQuoterV2 {
    uint256 public constant BPS = 10_000;
    mapping(address => uint256) public priceUsd;

    error UnsupportedToken(address token);

    function setPrice(address token, uint256 priceUsd_) external {
        priceUsd[token] = priceUsd_;
    }

    function quote(uint256 amountIn, address tokenIn, address tokenOut, uint24 fee) public view returns (uint256) {
        uint256 priceIn = priceUsd[tokenIn];
        uint256 priceOut = priceUsd[tokenOut];
        if (priceIn == 0) revert UnsupportedToken(tokenIn);
        if (priceOut == 0) revert UnsupportedToken(tokenOut);
        uint256 feeBps = uint256(fee) / 100;
        return (amountIn * priceIn * (BPS - feeBps)) / (BPS * priceOut);
    }

    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams calldata p)
        external
        view
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)
    {
        return (quote(p.amountIn, p.tokenIn, p.tokenOut, p.fee), 0, 0, 0);
    }
}
