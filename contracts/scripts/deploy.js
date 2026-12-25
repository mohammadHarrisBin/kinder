// Deploys the local mock market stack and KinderLiquidator, then opens one borrower
// position. Reads all owner settings from ../config/owner.config.json.
// Usage: npx hardhat run scripts/deploy.js --network localhost
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const ownerConfig = require("../../config/owner.config.json");

const { parseEther } = ethers;

async function main() {
  const [deployer, borrower] = await ethers.getSigners();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const owner = ownerConfig.ownerAddress || deployer.address;

  console.log("Deploying local Kinder stack");
  console.log("  chainId:", chainId);
  console.log("  deployer:", deployer.address);
  console.log("  owner:", owner);
  console.log("  refundShareBps:", ownerConfig.refundShareBps);

  const weth = await ethers.deployContract("MockERC20", ["Mock WETH", "mWETH"]);
  const usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);
  await weth.waitForDeployment();
  await usdc.waitForDeployment();

  const collateralPrice = parseEther(ownerConfig.mock.collateralPriceUsd);
  const debtPrice = parseEther(ownerConfig.mock.debtPriceUsd);

  const pool = await ethers.deployContract("MockLendingPool", [
    await weth.getAddress(),
    await usdc.getAddress(),
    collateralPrice,
    debtPrice,
    ownerConfig.mock.ltvBps,
    ownerConfig.mock.liquidationThresholdBps,
    ownerConfig.mock.liquidationBonusBps,
    ownerConfig.mock.closeFactorBps,
  ]);
  await pool.waitForDeployment();

  const router = await ethers.deployContract("MockRouter", [ownerConfig.mock.swapFeeBps]);
  await router.waitForDeployment();
  await (await router.setPrice(await weth.getAddress(), collateralPrice)).wait();
  await (await router.setPrice(await usdc.getAddress(), debtPrice)).wait();

  const lender = await ethers.deployContract("MockFlashLender", [ownerConfig.mock.flashLoanFeeBps]);
  await lender.waitForDeployment();

  const liquidator = await ethers.deployContract("KinderLiquidator", [
    owner,
    await lender.getAddress(),
    ownerConfig.refundShareBps,
  ]);
  await liquidator.waitForDeployment();

  await (await liquidator.setMarketAllowed(await pool.getAddress(), true)).wait();
  await (await liquidator.setRouterAllowed(await router.getAddress(), true)).wait();

  if ((await liquidator.owner()) !== owner) {
    throw new Error("Owner mismatch after deploy");
  }

  // Morpho stack for the local demo: MockMorpho keeps the real Morpho Blue shape
  // (market params, shares, health factor, liquidation incentive).
  const morphoLltv = 860_000_000_000_000_000n; // 86%, a common WETH/USDC LLTV
  const morphoOracle = await ethers.deployContract("MockMorphoOracle", [collateralPrice]);
  await morphoOracle.waitForDeployment();
  const morpho = await ethers.deployContract("MockMorpho");
  await morpho.waitForDeployment();
  const morphoParams = {
    loanToken: await usdc.getAddress(),
    collateralToken: await weth.getAddress(),
    oracle: await morphoOracle.getAddress(),
    irm: owner,
    lltv: morphoLltv,
  };
  await (await morpho.createMarket(morphoParams)).wait();
  const morphoAdapter = await ethers.deployContract("MorphoAdapter", [
    await morpho.getAddress(),
    owner,
    morphoParams,
  ]);
  await morphoAdapter.waitForDeployment();
  await (await liquidator.setMarketAllowed(await morphoAdapter.getAddress(), true)).wait();

  // Morpho demo borrower: 8 mWETH collateral, 10,000 mUSDC debt. At $2,000 and 86%
  // LLTV the health factor is 1.376. MockMorpho pays out seized collateral from its
  // own mWETH balance.
  const morphoCollateral = parseEther("8");
  const morphoDebt = parseEther("10000");
  await (await morpho.setPosition(morphoParams, borrower.address, morphoCollateral, morphoDebt)).wait();
  await (await weth.mint(await morpho.getAddress(), parseEther("20"))).wait();

  // Flash loan and swap liquidity.
  await (await usdc.mint(await lender.getAddress(), parseEther("1000000"))).wait();
  await (await usdc.mint(await router.getAddress(), parseEther("1000000"))).wait();

  // Demo borrower: 10 mWETH collateral, 12,000 mUSDC debt. Health factor = 1.375.
  await (await weth.mint(borrower.address, parseEther("10"))).wait();
  await (await usdc.mint(await pool.getAddress(), parseEther("1000000"))).wait();
  await (await weth.connect(borrower).approve(await pool.getAddress(), parseEther("10"))).wait();
  await (await pool.connect(borrower).depositCollateral(parseEther("10"))).wait();
  await (await pool.connect(borrower).borrow(parseEther("12000"))).wait();

  const deployment = {
    chainId,
    network: "localhost",
    deployedAt: new Date().toISOString(),
    owner,
    liquidator: await liquidator.getAddress(),
    flashLender: await lender.getAddress(),
    market: await pool.getAddress(),
    router: await router.getAddress(),
    collateralToken: await weth.getAddress(),
    debtToken: await usdc.getAddress(),
    collateralSymbol: "mWETH",
    debtSymbol: "mUSDC",
    refundShareBps: ownerConfig.refundShareBps,
    morpho: await morpho.getAddress(),
    morphoOracle: await morphoOracle.getAddress(),
    morphoAdapter: await morphoAdapter.getAddress(),
    morphoMarket: {
      loanToken: morphoParams.loanToken,
      collateralToken: morphoParams.collateralToken,
      oracle: morphoParams.oracle,
      irm: morphoParams.irm,
      lltv: morphoLltv.toString(),
    },
    morphoMarketId: await morpho.idFor(morphoParams),
    morphoDemo: {
      borrower: borrower.address,
      collateralAmount: morphoCollateral.toString(),
      debtAmount: morphoDebt.toString(),
      healthyPriceUsd: ownerConfig.mock.collateralPriceUsd,
    },
    demo: {
      borrower: borrower.address,
      collateralAmount: parseEther("10").toString(),
      debtAmount: parseEther("12000").toString(),
      healthyPriceUsd: ownerConfig.mock.collateralPriceUsd,
      dropPriceUsd: (Number(ownerConfig.mock.collateralPriceUsd) * 0.7).toString(),
    },
  };

  const outDir = path.join(__dirname, "..", "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, "local.json");
  fs.writeFileSync(outFile, JSON.stringify(deployment, null, 2) + "\n");

  console.log("Contracts:");
  console.log("  liquidator:   ", deployment.liquidator);
  console.log("  market:       ", deployment.market);
  console.log("  flashLender:  ", deployment.flashLender);
  console.log("  router:       ", deployment.router);
  console.log("  mWETH:        ", deployment.collateralToken);
  console.log("  mUSDC:        ", deployment.debtToken);
  console.log("  morpho:       ", deployment.morpho);
  console.log("  morphoAdapter:", deployment.morphoAdapter);
  console.log("Borrower:", borrower.address);
  console.log("Wrote", outFile);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
