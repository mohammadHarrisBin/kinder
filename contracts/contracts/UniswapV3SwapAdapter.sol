// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {ISwapRouter} from "./interfaces/ISwapRouter.sol";

/// @notice The Uniswap v3 SwapRouter02 `exactInputSingle` interface (no deadline field).
interface IUniswapV3SwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @notice The Uniswap v3 QuoterV2 interface.
interface IUniswapV3QuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams calldata params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

/// @title UniswapV3SwapAdapter
/// @notice Swaps seized collateral to the flash loan debt asset through Uniswap v3.
/// @dev Two output floors are enforced:
/// 1. `minAmountOut` from the liquidator. It must cover the flash loan plus premium.
/// 2. A slippage floor from a live QuoterV2 quote: `quotedOut * (1 - maxSlippageBps)`.
/// The swap uses the higher of the two as `amountOutMinimum`, so the Uniswap router
/// reverts ("Too little received") when the market moved too far. If the swap fails,
/// the whole liquidation transaction reverts and the flash loan is not taken.
contract UniswapV3SwapAdapter is ISwapRouter {
    uint256 public constant BPS = 10_000;
    uint16 public constant MAX_SLIPPAGE_CAP_BPS = 5_000; // 50%

    address public owner;
    address public immutable router;
    address public immutable quoter;
    uint24 public fee;
    uint16 public maxSlippageBps;

    event FeeUpdated(uint24 oldFee, uint24 newFee);
    event MaxSlippageUpdated(uint16 oldBps, uint16 newBps);
    event OwnerUpdated(address indexed oldOwner, address indexed newOwner);
    event Swapped(
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 minAmountOut,
        uint256 quotedOut
    );

    error NotOwner();
    error ZeroAddress();
    error InvalidFeeTier(uint24 fee);
    error SlippageTooHighBps(uint16 bps, uint16 max);
    error InvalidMinOutput();
    error MinOutputAboveQuote(uint256 minAmountOut, uint256 quotedOut);
    error SlippageTooHigh(uint256 amountOut, uint256 minAmountOut);
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address router_, address quoter_, uint24 fee_, uint16 maxSlippageBps_, address owner_) {
        if (router_ == address(0) || quoter_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        if (maxSlippageBps_ > MAX_SLIPPAGE_CAP_BPS) revert SlippageTooHighBps(maxSlippageBps_, MAX_SLIPPAGE_CAP_BPS);
        router = router_;
        quoter = quoter_;
        fee = fee_;
        maxSlippageBps = maxSlippageBps_;
        owner = owner_;
        emit FeeUpdated(0, fee_);
        emit MaxSlippageUpdated(0, maxSlippageBps_);
        emit OwnerUpdated(address(0), owner_);
    }

    function setMaxSlippageBps(uint16 newBps) external onlyOwner {
        if (newBps > MAX_SLIPPAGE_CAP_BPS) revert SlippageTooHighBps(newBps, MAX_SLIPPAGE_CAP_BPS);
        uint16 oldBps = maxSlippageBps;
        maxSlippageBps = newBps;
        emit MaxSlippageUpdated(oldBps, newBps);
    }

    function setFee(uint24 newFee) external onlyOwner {
        if (newFee != 100 && newFee != 500 && newFee != 3000 && newFee != 10000) revert InvalidFeeTier(newFee);
        uint24 oldFee = fee;
        fee = newFee;
        emit FeeUpdated(oldFee, newFee);
    }

    function setOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address oldOwner = owner;
        owner = newOwner;
        emit OwnerUpdated(oldOwner, newOwner);
    }

    /// @inheritdoc ISwapRouter
    function swapExactTokensForTokens(
        uint256 amountIn,
        address tokenIn,
        address tokenOut,
        uint256 minAmountOut,
        address recipient
    ) external override returns (uint256 amountOut) {
        if (amountIn == 0 || recipient == address(0)) revert InvalidMinOutput();
        if (minAmountOut == 0) revert InvalidMinOutput();

        // 1. Live quote for the slippage limit.
        (uint256 quotedOut, , , ) = IUniswapV3QuoterV2(quoter).quoteExactInputSingle(
            IUniswapV3QuoterV2.QuoteExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                amountIn: amountIn,
                fee: fee,
                sqrtPriceLimitX96: 0
            })
        );
        if (quotedOut == 0) revert MinOutputAboveQuote(minAmountOut, quotedOut);
        if (minAmountOut > quotedOut) revert MinOutputAboveQuote(minAmountOut, quotedOut);

        uint256 slippageFloor = (quotedOut * (BPS - maxSlippageBps)) / BPS;
        uint256 amountOutMinimum = slippageFloor > minAmountOut ? slippageFloor : minAmountOut;

        // 2. Pull the collateral and swap. The router reverts if the output is below
        // amountOutMinimum.
        _pull(tokenIn, msg.sender, amountIn);
        _approve(tokenIn, router, amountIn);
        amountOut = IUniswapV3SwapRouter02(router).exactInputSingle(
            IUniswapV3SwapRouter02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: fee,
                recipient: recipient,
                amountIn: amountIn,
                amountOutMinimum: amountOutMinimum,
                sqrtPriceLimitX96: 0
            })
        );
        if (amountOut < amountOutMinimum) revert SlippageTooHigh(amountOut, amountOutMinimum);

        emit Swapped(tokenIn, tokenOut, amountIn, amountOut, amountOutMinimum, quotedOut);
    }

    function _pull(address token, address from, uint256 amount) private {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _approve(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
