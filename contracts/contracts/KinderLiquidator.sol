// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {IFlashLender, IFlashLoanSimpleReceiver} from "./interfaces/IFlashLender.sol";
import {ILiquidationMarket} from "./interfaces/ILiquidationMarket.sol";
import {ISwapRouter} from "./interfaces/ISwapRouter.sol";

/// @title KinderLiquidator
/// @notice Liquidates an unhealthy position with a flash loan and refunds a share of
/// the profit to the borrower in the same transaction.
/// @dev No external dependencies. Not audited. Do not use with real funds yet.
contract KinderLiquidator is IFlashLoanSimpleReceiver {
    struct LiquidationRequest {
        address borrower;
        address market;
        address collateralAsset;
        address debtAsset;
        uint256 debtToCover;
        uint256 minProfit;
        address swapRouter;
        /// @dev Floor for the swap output, in debt asset units. Must cover the flash
        /// loan repayment (amount + premium). The swap adapter also enforces its own
        /// slippage limit against a live quote.
        uint256 minSwapOutput;
    }

    /// @dev ABI layout matches the encoded flash loan params.
    struct CallbackParams {
        address borrower;
        address market;
        address collateralAsset;
        address debtAsset;
        uint256 debtToCover;
        uint256 minProfit;
        address swapRouter;
        address keeper;
        uint256 minSwapOutput;
    }

    uint16 public constant BPS = 10_000;
    uint16 public constant MAX_REFUND_SHARE_BPS = 9_000;

    address public owner;
    address public flashLender;
    uint16 public refundShareBps;

    mapping(address => bool) public allowedMarkets;
    mapping(address => bool) public allowedRouters;

    event RefundShareUpdated(uint16 oldBps, uint16 newBps);
    event OwnerUpdated(address indexed oldOwner, address indexed newOwner);
    event FlashLenderUpdated(address indexed oldLender, address indexed newLender);
    event MarketAllowed(address indexed market, bool allowed);
    event RouterAllowed(address indexed router, bool allowed);
    event LiquidationExecuted(
        address indexed borrower,
        address indexed keeper,
        address indexed market,
        address collateralAsset,
        address debtAsset,
        uint256 debtRepaid,
        uint256 collateralSeized,
        uint256 profit,
        uint256 refund,
        uint256 ownerFee
    );

    error NotOwner();
    error ZeroAddress();
    error ShareTooHigh(uint16 bps, uint16 max);
    error MarketNotAllowed(address market);
    error RouterNotAllowed(address router);
    error OnlyFlashLender();
    error InvalidInitiator();
    error InvalidRequest();
    error HealthyPosition(uint256 healthFactor);
    error MinOutputTooLow(uint256 minSwapOutput, uint256 owed);
    error NoProfit();
    error ProfitBelowMinimum(uint256 profit, uint256 minProfit);
    error InsufficientRepayment(uint256 received, uint256 owed);
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_, address flashLender_, uint16 refundShareBps_) {
        if (owner_ == address(0) || flashLender_ == address(0)) revert ZeroAddress();
        if (refundShareBps_ > MAX_REFUND_SHARE_BPS) revert ShareTooHigh(refundShareBps_, MAX_REFUND_SHARE_BPS);
        owner = owner_;
        flashLender = flashLender_;
        refundShareBps = refundShareBps_;
        emit OwnerUpdated(address(0), owner_);
        emit FlashLenderUpdated(address(0), flashLender_);
        emit RefundShareUpdated(0, refundShareBps_);
    }

    // ---------------------------------------------------------------------
    // Owner settings
    // ---------------------------------------------------------------------

    /// @notice Sets the borrower share of liquidation profit, in basis points.
    function setRefundShareBps(uint16 newBps) external onlyOwner {
        if (newBps > MAX_REFUND_SHARE_BPS) revert ShareTooHigh(newBps, MAX_REFUND_SHARE_BPS);
        uint16 oldBps = refundShareBps;
        refundShareBps = newBps;
        emit RefundShareUpdated(oldBps, newBps);
    }

    function setMarketAllowed(address market, bool allowed) external onlyOwner {
        if (market == address(0)) revert ZeroAddress();
        allowedMarkets[market] = allowed;
        emit MarketAllowed(market, allowed);
    }

    function setRouterAllowed(address router, bool allowed) external onlyOwner {
        if (router == address(0)) revert ZeroAddress();
        allowedRouters[router] = allowed;
        emit RouterAllowed(router, allowed);
    }

    function setFlashLender(address newLender) external onlyOwner {
        if (newLender == address(0)) revert ZeroAddress();
        address oldLender = flashLender;
        flashLender = newLender;
        emit FlashLenderUpdated(oldLender, newLender);
    }

    function setOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address oldOwner = owner;
        owner = newOwner;
        emit OwnerUpdated(oldOwner, newOwner);
    }

    // ---------------------------------------------------------------------
    // Liquidation
    // ---------------------------------------------------------------------

    /// @notice Liquidates an unhealthy position. Anyone can call this, but the refund
    /// always goes to `request.borrower` and the fee always goes to the owner.
    function liquidate(LiquidationRequest calldata request) external {
        if (
            request.borrower == address(0) || request.debtAsset == address(0)
                || request.collateralAsset == address(0)
        ) {
            revert ZeroAddress();
        }
        if (request.debtToCover == 0) revert InvalidRequest();
        if (!allowedMarkets[request.market]) revert MarketNotAllowed(request.market);
        if (!allowedRouters[request.swapRouter]) revert RouterNotAllowed(request.swapRouter);

        (, , uint256 healthFactor) = ILiquidationMarket(request.market).getUserAccountData(request.borrower);
        if (healthFactor >= 1e18) revert HealthyPosition(healthFactor);

        bytes memory params = abi.encode(
            request.borrower,
            request.market,
            request.collateralAsset,
            request.debtAsset,
            request.debtToCover,
            request.minProfit,
            request.swapRouter,
            msg.sender,
            request.minSwapOutput
        );

        IFlashLender(flashLender).flashLoanSimple(address(this), request.debtAsset, request.debtToCover, params, 0);
    }

    /// @inheritdoc IFlashLoanSimpleReceiver
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external override returns (bool) {
        if (msg.sender != flashLender) revert OnlyFlashLender();
        if (initiator != address(this)) revert InvalidInitiator();

        CallbackParams memory p = abi.decode(params, (CallbackParams));

        if (asset != p.debtAsset || amount != p.debtToCover) revert InvalidRequest();
        if (!allowedMarkets[p.market]) revert MarketNotAllowed(p.market);
        if (!allowedRouters[p.swapRouter]) revert RouterNotAllowed(p.swapRouter);

        // The swap output alone must repay the flash loan plus premium.
        uint256 owed = amount + premium;
        if (p.minSwapOutput < owed) revert MinOutputTooLow(p.minSwapOutput, owed);

        // 1. Liquidate the position. The market pulls the debt asset from this contract.
        _approve(asset, p.market, amount);
        (uint256 debtRepaid, uint256 collateralSeized) =
            ILiquidationMarket(p.market).liquidate(p.borrower, asset, p.collateralAsset, amount);
        if (debtRepaid == 0 || collateralSeized == 0) revert InvalidRequest();

        // 2. Swap the seized collateral back to the debt asset. The adapter checks
        // minSwapOutput and its own slippage limit. If the swap fails or the output is
        // too low, this call reverts and the whole liquidation (and flash loan) reverts.
        _approve(p.collateralAsset, p.swapRouter, collateralSeized);
        uint256 received = ISwapRouter(p.swapRouter).swapExactTokensForTokens(
            collateralSeized, p.collateralAsset, asset, p.minSwapOutput, address(this)
        );

        // 3. Split the profit after the flash loan is repaid. Any part of the flash
        // loan the market did not pull (close factor, collateral cap) stays here and
        // counts toward repayment.
        uint256 available = received + (amount - debtRepaid);
        _settle(p, amount, premium, available, debtRepaid, collateralSeized);

        return true;
    }

    function _settle(
        CallbackParams memory p,
        uint256 amount,
        uint256 premium,
        uint256 available,
        uint256 debtRepaid,
        uint256 collateralSeized
    ) private {
        uint256 owed = amount + premium;
        if (available < owed) revert InsufficientRepayment(available, owed);
        uint256 profit = available - owed;
        if (profit == 0) revert NoProfit();
        if (profit < p.minProfit) revert ProfitBelowMinimum(profit, p.minProfit);

        uint256 refund = (profit * refundShareBps) / BPS;
        uint256 ownerFee = profit - refund;

        _approve(p.debtAsset, flashLender, owed);
        if (refund > 0) _safeTransfer(p.debtAsset, p.borrower, refund);
        if (ownerFee > 0) _safeTransfer(p.debtAsset, owner, ownerFee);

        emit LiquidationExecuted(
            p.borrower,
            p.keeper,
            p.market,
            p.collateralAsset,
            p.debtAsset,
            debtRepaid,
            collateralSeized,
            profit,
            refund,
            ownerFee
        );
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------

    function _approve(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
