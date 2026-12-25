// Deploys the real-path Kinder contracts on Base Sepolia:
// - AaveV3Adapter (real Aave v3 Pool liquidationCall, default or aToken path)
// - UniswapV3SwapAdapter (Uniswap v3 SwapRouter02 + QuoterV2, slippage limit)
// - KinderLiquidator (flash loan = Aave v3 Pool flashLoanSimple)
//
// Reads all settings from ../config/owner.config.json (networks["84532"]).
// Needs BASE_SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY in the environment.
// Usage: npm --prefix contracts run deploy:base-sepolia
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const ownerConfig = require("../../config/owner.config.json");

const CHAIN_ID = 84532;

async function main() {
  const network = ownerConfig.networks[String(CHAIN_ID)];
  if (!network) throw new Error(`config/owner.config.json has no networks["${CHAIN_ID}"]`);

  const [deployer] = await ethers.getSigners();
  const owner = ownerConfig.ownerAddress || deployer.address;
  const provider = ethers.provider;
  const actualChainId = Number((await provider.getNetwork()).chainId);
  if (actualChainId !== CHAIN_ID) {
    throw new Error(`Wrong chain: expected ${CHAIN_ID} (Base Sepolia), got ${actualChainId}`);
  }

  console.log("Deploying Kinder on Base Sepolia");
  console.log("  deployer:", deployer.address);
  console.log("  owner:   ", owner);
  console.log("  refundShareBps:", ownerConfig.refundShareBps);
  console.log("  Aave v3 Pool:  ", network.aaveV3Pool);
  console.log("  Uni v3 router: ", network.uniswapV3Router);
  console.log("  Uni v3 quoter: ", network.uniswapV3Quoter);

  // Sanity check the external contracts from the config.
  for (const [label, address] of [
    ["aaveV3Pool", network.aaveV3Pool],
    ["uniswapV3Router", network.uniswapV3Router],
    ["uniswapV3Quoter", network.uniswapV3Quoter],
  ]) {
    const code = await provider.getCode(address);
    if (!code || code === "0x") throw new Error(`${label} has no code at ${address}`);
  }
  const dataProviderCode = await provider.getCode(network.aaveDataProvider);
  if (!dataProviderCode || dataProviderCode === "0x") {
    throw new Error(`aaveDataProvider has no code at ${network.aaveDataProvider}`);
  }

  // Every transaction hash is written to deployments/base-sepolia.json so the
  // deployment can be checked on BaseScan and against the RPC later.
  const transactions = [];
  async function record(name, txPromise, contractAddress) {
    const tx = await txPromise;
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`${name} transaction failed: ${tx.hash}`);
    transactions.push({
      name,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      ...(contractAddress ? { contractAddress } : {}),
    });
    return receipt;
  }
  async function deploy(name, contractName, args) {
    const contract = await ethers.deployContract(contractName, args);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    const deployTx = contract.deploymentTransaction();
    const receipt = await deployTx.wait();
    if (!receipt || receipt.status !== 1) throw new Error(`${name} deployment failed`);
    transactions.push({ name, txHash: receipt.hash, blockNumber: receipt.blockNumber, contractAddress: address });
    return contract;
  }

  const aaveAdapter = await deploy("AaveV3Adapter", "AaveV3Adapter", [
    network.aaveV3Pool,
    owner,
    Boolean(network.useATokenPath),
  ]);

  const swapAdapter = await deploy("UniswapV3SwapAdapter", "UniswapV3SwapAdapter", [
    network.uniswapV3Router,
    network.uniswapV3Quoter,
    network.swapFeeTier,
    network.maxSlippageBps,
    owner,
  ]);

  // Aave v3 Pool is the flash loan lender.
  const liquidator = await deploy("KinderLiquidator", "KinderLiquidator", [
    owner,
    network.aaveV3Pool,
    ownerConfig.refundShareBps,
  ]);

  await record("setMarketAllowed(AaveV3Adapter)", liquidator.setMarketAllowed(await aaveAdapter.getAddress(), true));
  await record("setRouterAllowed(UniswapV3SwapAdapter)", liquidator.setRouterAllowed(await swapAdapter.getAddress(), true));

  // Morpho adapter: deployed only when the owner has filled one Morpho market in
  // config/owner.config.json networks["84532"].morphoMarket. A market's parameters
  // (loan token, collateral token, oracle, LLTV) must come from the market you want
  // to cover: find them from the market id on Morpho's site or the Morpho API.
  let morphoDeployment = null;
  const morphoMarket = network.morphoMarket || {};
  const morphoReady = Boolean(
    network.morpho && morphoMarket.loanToken && morphoMarket.collateralToken && morphoMarket.oracle && morphoMarket.lltv,
  );
  if (morphoReady) {
    for (const [label, address] of [
      ["morpho", network.morpho],
      ["morpho oracle", morphoMarket.oracle],
    ]) {
      const code = await provider.getCode(address);
      if (!code || code === "0x") throw new Error(`${label} has no code at ${address}`);
    }
    const morphoParams = {
      loanToken: morphoMarket.loanToken,
      collateralToken: morphoMarket.collateralToken,
      oracle: morphoMarket.oracle,
      irm: morphoMarket.irm || network.morphoIrm,
      lltv: morphoMarket.lltv,
    };
    const morphoAdapter = await deploy("MorphoAdapter", "MorphoAdapter", [network.morpho, owner, morphoParams]);
    await record("setMarketAllowed(MorphoAdapter)", liquidator.setMarketAllowed(await morphoAdapter.getAddress(), true));
    morphoDeployment = {
      morpho: network.morpho,
      morphoAdapter: await morphoAdapter.getAddress(),
      morphoMarket: morphoParams,
      morphoMarketId: await morphoAdapter.marketId(),
    };
    console.log("  MorphoAdapter:        ", morphoDeployment.morphoAdapter, "(market", morphoDeployment.morphoMarketId + ")");
  } else {
    console.log('  MorphoAdapter: skipped (fill networks["84532"].morphoMarket in config/owner.config.json to deploy it)');
  }

  const deployment = {
    chainId: CHAIN_ID,
    network: "base-sepolia",
    deployedAt: new Date().toISOString(),
    owner,
    liquidator: await liquidator.getAddress(),
    flashLender: network.aaveV3Pool,
    aaveAdapter: await aaveAdapter.getAddress(),
    uniswapAdapter: await swapAdapter.getAddress(),
    market: network.aaveV3Pool,
    router: network.uniswapV3Router,
    refundShareBps: ownerConfig.refundShareBps,
    maxSlippageBps: network.maxSlippageBps,
    swapFeeTier: network.swapFeeTier,
    transactions,
    ...(morphoDeployment || {}),
  };

  const outDir = path.join(__dirname, "..", "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, "base-sepolia.json");
  fs.writeFileSync(outFile, JSON.stringify(deployment, null, 2) + "\n");

  console.log("Contracts:");
  console.log("  KinderLiquidator:      ", deployment.liquidator);
  console.log("  AaveV3Adapter:         ", deployment.aaveAdapter);
  console.log("  UniswapV3SwapAdapter:  ", deployment.uniswapAdapter);
  console.log("Wrote", outFile);
  console.log("");
  console.log("Next steps:");
  console.log("  1. Set BASE_SEPOLIA_RPC_URL, BOT_PRIVATE_KEY, KINDER_BOT_SECRET for the site and bot.");
  console.log("  2. Register a position on /registry (network: Base Sepolia).");
  console.log("  3. Start the bot: node bot/src/index.js");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
