// Public Hardhat test keys for the local dev chain only.
// These keys are printed by `hardhat node` for every developer. They control no real
// funds. Never use them on Base, Ethereum, or any real network.
export const LOCAL_KEYS = {
  // Account #0: deployer, owner, bot
  owner:
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  // Account #1: demo borrower / fork large-loan borrower
  borrower:
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  // Account #2: fork small-loan borrower (0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC)
  borrower2:
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
};
