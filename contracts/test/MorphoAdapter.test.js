const { expect } = require("chai");
const { ethers } = require("hardhat");
const ownerConfig = require("../../config/owner.config.json");

const { parseEther } = ethers;

const REFUND_BPS = ownerConfig.refundShareBps; // 5000
const BPS = 10_000n;
const TOLERANCE = parseEther("0.01");
const FEE_TIER = 500;
const MAX_SLIPPAGE_BPS = 300;
const WAD = 10n ** 18n;
const PRICE_SCALE = 10n ** 36n;
const LLTV = 860_000_000_000_000_000n; // 86%, a common WETH/USDC LLTV
const START_PRICE = parseEther("2000");
const DROP_PRICE = parseEther("1420");

// Oracle price: 1 mWETH quoted in mUSDC, scaled by 1e36. Both mock tokens have
// 18 decimals, so raw ratio = whole price and price = whole price * 1e36.
function oraclePrice(usdPrice) {
  return (usdPrice * PRICE_SCALE) / WAD;
}

function expectClose(actual, expected, label) {
  const diff = actual > expected ? actual - expected : expected - actual;
  expect(diff <= TOLERANCE, `${label}: ${actual} is not close to ${expected}`).to.equal(true);
}

async function expectRevert(promise, errorName) {
  try {
    await promise;
  } catch (err) {
    const text = err && (err.message || String(err));
    expect(text, `expected ${errorName}, got: ${text}`).to.include(errorName);
    return;
  }
  throw new Error(`expected revert ${errorName}, but call succeeded`);
}

describe("Real path: MorphoAdapter + UniswapV3SwapAdapter + KinderLiquidator", function () {
  let owner, borrower, keeper, outsider;
  let weth, usdc, oracle, morpho, router, quoter, lender, morphoAdapter, swapAdapter, liquidator;
  let params;

  async function deployFixture() {
    [owner, borrower, keeper, outsider] = await ethers.getSigners();

    weth = await ethers.deployContract("MockERC20", ["Mock WETH", "mWETH"]);
    usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);

    oracle = await ethers.deployContract("MockMorphoOracle", [oraclePrice(START_PRICE)]);
    morpho = await ethers.deployContract("MockMorpho");

    // Same token pair and decimals as the Aave tests (18/18 in the mock).
    params = {
      loanToken: await usdc.getAddress(),
      collateralToken: await weth.getAddress(),
      oracle: await oracle.getAddress(),
      irm: owner.address,
      lltv: LLTV,
    };
    await morpho.createMarket(params);

    router = await ethers.deployContract("MockUniswapV3Router");
    await router.setPrice(weth.target, START_PRICE);
    await router.setPrice(usdc.target, parseEther("1"));
    quoter = await ethers.deployContract("MockQuoterV2");
    await quoter.setPrice(weth.target, START_PRICE);
    await quoter.setPrice(usdc.target, parseEther("1"));

    lender = await ethers.deployContract("MockFlashLender", [ownerConfig.mock.flashLoanFeeBps]);

    morphoAdapter = await ethers.deployContract("MorphoAdapter", [await morpho.getAddress(), owner.address, params]);
    swapAdapter = await ethers.deployContract("UniswapV3SwapAdapter", [
      await router.getAddress(),
      await quoter.getAddress(),
      FEE_TIER,
      MAX_SLIPPAGE_BPS,
      owner.address,
    ]);
    liquidator = await ethers.deployContract("KinderLiquidator", [
      owner.address,
      await lender.getAddress(),
      REFUND_BPS,
    ]);

    await liquidator.setMarketAllowed(await morphoAdapter.getAddress(), true);
    await liquidator.setRouterAllowed(await swapAdapter.getAddress(), true);

    // Borrower: 8 mWETH collateral, 10,000 mUSDC debt at 86% LLTV.
    // Health = 8 * 2000 * 0.86 / 10,000 = 1.376.
    await morpho.setPosition(params, borrower.address, parseEther("8"), parseEther("10000"));
    await weth.mint(await morpho.getAddress(), parseEther("20"));
    await usdc.mint(await lender.getAddress(), parseEther("1000000"));
    await usdc.mint(await router.getAddress(), parseEther("1000000"));
  }

  // Collateral falls to $1,420: health = 8 * 1420 * 0.86 / 10,000 = 0.97696.
  async function dropPrice() {
    await oracle.setPrice(oraclePrice(DROP_PRICE));
    await router.setPrice(weth.target, DROP_PRICE);
    await quoter.setPrice(weth.target, DROP_PRICE);
  }

  async function drainBorrower() {
    const balance = await usdc.balanceOf(borrower.address);
    if (balance > 0n) await usdc.connect(borrower).transfer(outsider.address, balance);
  }

  function request(overrides = {}) {
    return {
      borrower: borrower.address,
      market: morphoAdapter.target,
      collateralAsset: weth.target,
      debtAsset: usdc.target,
      debtToCover: parseEther("5000"), // half of the 10,000 debt
      minProfit: 0n,
      swapRouter: swapAdapter.target,
      minSwapOutput: parseEther("5002.5"), // flash loan 5,000 + 2.5 premium
      ...overrides,
    };
  }

  function parseLogs(receipt, contract, name) {
    return receipt.logs
      .map((log) => {
        try {
          return contract.interface.parseLog({ topics: log.topics, data: log.data });
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === name);
  }

  async function expectedSeized(debtRepaid) {
    const lif = await morpho.liquidationIncentiveFactor(LLTV);
    const value = (debtRepaid * lif) / WAD;
    return (value * PRICE_SCALE) / oraclePrice(DROP_PRICE);
  }

  beforeEach(async () => {
    await deployFixture();
  });

  it("forwards the Morpho health factor and refuses a healthy position", async function () {
    const data = await morphoAdapter.getUserAccountData(borrower.address);
    // 8 * 2000 * 0.86 / 10000 = 1.376
    expect(data.healthFactor).to.equal(parseEther("1.376"));
    expect(await morphoAdapter.marketId()).to.equal(await morpho.idFor(params));
    await expectRevert(liquidator.connect(keeper).liquidate(request()), "HealthyPosition");
  });

  it("liquidates on Morpho, swaps on Uniswap, repays the flash loan, refunds the borrower and pays the owner", async function () {
    await drainBorrower();
    await dropPrice();

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);
    const seizedExpected = await expectedSeized(parseEther("5000"));
    // Swap output: seized * $1,420 * 0.9995 (Uniswap 0.05% tier).
    const quotedOut = (seizedExpected * DROP_PRICE * 9995n) / (BPS * parseEther("1"));

    const tx = await liquidator.connect(keeper).liquidate(request());
    const receipt = await tx.wait();

    const forwarded = parseLogs(receipt, morphoAdapter, "MorphoLiquidationForwarded");
    expect(forwarded.length).to.equal(1);
    expect(forwarded[0].args.debtRepaid).to.equal(parseEther("5000"));
    expectClose(forwarded[0].args.collateralSeized, seizedExpected, "collateral seized");

    const swapped = parseLogs(receipt, swapAdapter, "Swapped");
    expect(swapped.length).to.equal(1);
    expectClose(swapped[0].args.quotedOut, quotedOut, "quoted out");
    // The 3% slippage floor (about 5,060) is higher than the liquidator floor
    // (5,002.50), so the adapter uses the slippage floor as the minimum output.
    expect(swapped[0].args.minAmountOut).to.equal((swapped[0].args.quotedOut * 97n) / 100n);

    const executed = parseLogs(receipt, liquidator, "LiquidationExecuted");
    expect(executed.length).to.equal(1);
    const ev = executed[0].args;

    // About 5,219.2 collateral value -> about 5,216.6 after the 0.05% swap fee
    // (already included in quotedOut). Owed 5,002.5, profit about 214.1, split 50/50.
    const profitExpected = quotedOut - parseEther("5002.5");
    expectClose(ev.profit, profitExpected, "profit");
    expect(ev.refund).to.equal(ev.profit / 2n);
    expect(ev.ownerFee).to.equal(ev.profit - ev.refund);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore + ev.ownerFee);
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore + parseEther("2.5"));
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
    expect(await usdc.balanceOf(morphoAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(morphoAdapter.target)).to.equal(0n);

    // Morpho position: debt 10,000 -> 5,000, collateral 8 -> 8 - seized.
    const id = await morpho.idFor(params);
    const pos = await morpho.position(id, borrower.address);
    expect(await morpho.debtOf(id, borrower.address)).to.equal(parseEther("5000"));
    expectClose(pos.collateral, parseEther("8") - seizedExpected, "remaining collateral");
  });

  it("caps repayment at the borrower's shares, repays the full position and returns unused debt", async function () {
    await dropPrice();

    // Call the adapter directly with 11,000 for a 10,000 debt. Morpho repays the full
    // position (shares capped at the borrower's balance); the adapter returns the
    // unused 1,000 to the caller together with the seized collateral.
    await usdc.mint(keeper.address, parseEther("11000"));
    await usdc.connect(keeper).approve(morphoAdapter.target, parseEther("11000"));
    const debtBefore = await usdc.balanceOf(keeper.address);

    const tx = await morphoAdapter.connect(keeper).liquidate(
      borrower.address,
      usdc.target,
      weth.target,
      parseEther("11000")
    );
    const receipt = await tx.wait();
    const forwarded = parseLogs(receipt, morphoAdapter, "MorphoLiquidationForwarded");
    expect(forwarded.length).to.equal(1);
    expect(forwarded[0].args.debtRepaid).to.equal(parseEther("10000"));

    // 1,000 unused debt came back in mUSDC, and the seized collateral came back in mWETH.
    const debtAfter = await usdc.balanceOf(keeper.address);
    expect(debtAfter).to.equal(debtBefore - parseEther("10000"));
    expect(await weth.balanceOf(keeper.address)).to.equal(forwarded[0].args.collateralSeized);
    expect(await usdc.balanceOf(morphoAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(morphoAdapter.target)).to.equal(0n);

    // Debt is fully repaid. Collateral worth the repaid debt plus the liquidation
    // bonus was seized; the rest stays with the borrower in Morpho.
    const id = await morpho.idFor(params);
    const pos = await morpho.position(id, borrower.address);
    expect(pos.borrowShares).to.equal(0n);
    expectClose(pos.collateral, parseEther("8") - forwarded[0].args.collateralSeized, "remaining collateral");
  });

  it("reverts the whole transaction when slippage is too high and leaves balances and position untouched", async function () {
    await drainBorrower();
    await dropPrice();

    // The quoter still sees $1,420. The router pays only $1,000: the swap output
    // (about 3,674) is below the 5,002.5 floor, so the router reverts. The whole
    // liquidation and the flash loan must revert with it.
    await router.setPrice(weth.target, parseEther("1000"));

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);
    const id = await morpho.idFor(params);
    const posBefore = await morpho.position(id, borrower.address);

    await expectRevert(liquidator.connect(keeper).liquidate(request()), "SlippageTooHigh");

    expect(await usdc.balanceOf(borrower.address)).to.equal(0n);
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore);
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore);
    const posAfter = await morpho.position(id, borrower.address);
    expect(posAfter.borrowShares).to.equal(posBefore.borrowShares);
    expect(posAfter.collateral).to.equal(posBefore.collateral);
    expect(await morpho.debtOf(id, borrower.address)).to.equal(parseEther("10000"));
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
    expect(await usdc.balanceOf(swapAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(morphoAdapter.target)).to.equal(0n);
  });

  it("reverts when the minimum swap output is above the live quote, or below the loan owed", async function () {
    await dropPrice();
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minSwapOutput: parseEther("6000") })),
      "MinOutputAboveQuote"
    );
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minSwapOutput: parseEther("5000") })),
      "MinOutputTooLow"
    );
    const id = await morpho.idFor(params);
    expect(await morpho.debtOf(id, borrower.address)).to.equal(parseEther("10000"));
  });

  it("rejects assets that are not the adapter's market and limits owner settings", async function () {
    await dropPrice();
    const otherToken = await ethers.deployContract("MockERC20", ["Other", "OTH"]);
    await expectRevert(
      morphoAdapter.connect(keeper).liquidate(borrower.address, usdc.target, otherToken.target, parseEther("5000")),
      "WrongMarket"
    );
    await expectRevert(
      morphoAdapter.connect(keeper).liquidate(borrower.address, otherToken.target, weth.target, parseEther("5000")),
      "WrongMarket"
    );

    await expectRevert(morphoAdapter.connect(outsider).setMarketParams(params), "NotOwner");
    await expectRevert(morphoAdapter.connect(outsider).setOwner(outsider.address), "NotOwner");
    const badLltv = { ...params, lltv: WAD };
    await expectRevert(morphoAdapter.connect(owner).setMarketParams(badLltv), "InvalidLltv");
    const badOracle = { ...params, oracle: ethers.ZeroAddress };
    await expectRevert(morphoAdapter.connect(owner).setMarketParams(badOracle), "ZeroAddress");
    await expectRevert(
      morphoAdapter.connect(owner).setMarketParams({ ...params, loanToken: params.collateralToken }),
      "InvalidAmount"
    );

    // The owner can point the adapter at another market.
    const otherOracle = await ethers.deployContract("MockMorphoOracle", [oraclePrice(START_PRICE)]);
    const newParams = { ...params, oracle: await otherOracle.getAddress(), lltv: 915_000_000_000_000_000n };
    await morphoAdapter.connect(owner).setMarketParams(newParams);
    expect(await morphoAdapter.marketId()).to.equal(await morpho.idFor(newParams));
  });

  it("works with the mock router instead of the Uniswap adapter as well", async function () {
    await drainBorrower();
    await dropPrice();

    const mockRouter = await ethers.deployContract("MockRouter", [ownerConfig.mock.swapFeeBps]);
    await mockRouter.setPrice(weth.target, DROP_PRICE);
    await mockRouter.setPrice(usdc.target, parseEther("1"));
    await usdc.mint(await mockRouter.getAddress(), parseEther("1000000"));
    await liquidator.connect(owner).setRouterAllowed(await mockRouter.getAddress(), true);

    const tx = await liquidator.connect(keeper).liquidate(request({ swapRouter: await mockRouter.getAddress() }));
    const ev = parseLogs(await tx.wait(), liquidator, "LiquidationExecuted")[0].args;
    expect(ev.refund).to.equal(ev.profit / 2n);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
  });
});
