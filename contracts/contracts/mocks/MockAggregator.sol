// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title MockAggregator
/// @notice A tiny Chainlink-style price feed for the local Base Sepolia fork test.
/// It lets the fork test lower a collateral price through the Aave oracle the same way
/// an oracle change would, without touching the real testnet. Test use only.
contract MockAggregator {
    int256 private answer;
    uint256 private updatedAt;

    constructor(int256 answer_) {
        setAnswer(answer_);
    }

    function setAnswer(int256 answer_) public {
        answer = answer_;
        updatedAt = block.timestamp;
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestAnswer() external view returns (int256) {
        return answer;
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer_, uint256 startedAt, uint256 updatedAt_, uint80 answeredInRound)
    {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}
