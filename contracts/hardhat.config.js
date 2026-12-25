require("@nomicfoundation/hardhat-ethers");

const BASE_SEPOLIA_RPC_URL = process.env.BASE_SEPOLIA_RPC_URL || "";
const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY || "";
// Optional local fork of Base Sepolia (round 5 proof). Without the env vars the local
// Hardhat network behaves exactly as before (chain 31337, no fork).
const HARDHAT_FORK_URL = process.env.HARDHAT_FORK_URL || "";
const HARDHAT_CHAIN_ID = process.env.HARDHAT_CHAIN_ID ? Number(process.env.HARDHAT_CHAIN_ID) : 31337;

/** @type import("hardhat/config").HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    hardhat: {
      chainId: HARDHAT_CHAIN_ID,
      // A fork of Base Sepolia needs an explicit hardfork: Hardhat has no built-in
      // activation history for chain 84532. "cancun" is supported by Base Sepolia.
      ...(HARDHAT_FORK_URL ? { forking: { url: HARDHAT_FORK_URL }, hardfork: "cancun" } : {}),
    },
    localhost: {
      url: "http://127.0.0.1:8545",
      chainId: 31337,
    },
    baseSepolia: {
      url: BASE_SEPOLIA_RPC_URL,
      chainId: 84532,
      accounts: DEPLOYER_PRIVATE_KEY ? [DEPLOYER_PRIVATE_KEY] : [],
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};
