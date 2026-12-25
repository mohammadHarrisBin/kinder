const { expect } = require("chai");
const { ethers } = require("hardhat");
const ownerConfig = require("../../config/owner.config.json");

const { parseEther } = ethers;

const REFUND_BPS = ownerConfig.refundShareBps; // 5000
const BPS = 10_000n;
const TOLERANCE = parseEther("0.01");
// Base Sepolia style fee tier: 500 = 0.05% = 5 bps.
const FEE_TIER = 500;
const MAX_SLIPPAGE_BPS = 300; // 3%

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

describe("Real path: AaveV3Adapter + UniswapV3SwapAdapter + KinderLiquidator", function () {
  let owner, borrower, keeper, outsider;
  let weth, usdc, pool, router, quoter, lender, aaveAdapter, swapAdapter, liquidator;

  async function deployFixture() {
    [owner, borrower, keeper, outsider] = await ethers.getSigners();

    weth = await ethers.deployContract("MockERC20", ["Mock WETH", "mWETH"]);
    usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);

    pool = await ethers.deployContract("MockAaveV3Pool", [
      await weth.getAddress(),
      await usdc.getAddress(),
      parseEther("2000"),
      parseEther("1"),
    ]);

    router = await ethers.deployContract("MockUniswapV3Router");
    await router.setPrice(weth.target, parseEther("2000"));
    await router.setPrice(usdc.target, parseEther("1"));
    quoter = await ethers.deployContract("MockQuoterV2");
    await quoter.setPrice(weth.target, parseEther("2000"));
    await quoter.setPrice(usdc.target, parseEther("1"));

    lender = await ethers.deployContract("MockFlashLender", [ownerConfig.mock.flashLoanFeeBps]);

    // Aave adapter: default path (receiveAToken = false).
    aaveAdapter = await ethers.deployContract("AaveV3Adapter", [await pool.getAddress(), owner.address, false]);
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

    await liquidator.setMarketAllowed(await aaveAdapter.getAddress(), true);
    await liquidator.setRouterAllowed(await swapAdapter.getAddress(), true);

    // Borrower: 10 mWETH collateral, 12,000 mUSDC debt. Health factor 1.375.
    await pool.setPosition(borrower.address, parseEther("10"), parseEther("12000"));
    await weth.mint(await pool.getAddress(), parseEther("20"));
    await usdc.mint(await lender.getAddress(), parseEther("1000000"));
    await usdc.mint(await router.getAddress(), parseEther("1000000"));
  }

  // Collateral price falls from $2,000 to $1,432.73: health factor 0.985.
  const DROP_PRICE = parseEther("1432.73");
  async function dropPrice() {
    await pool.setPrices(DROP_PRICE, parseEther("1"));
    await router.setPrice(weth.target, DROP_PRICE);
    await quoter.setPrice(weth.target, DROP_PRICE);
  }

  function request(overrides = {}) {
    return {
      borrower: borrower.address,
      market: aaveAdapter.target,
      collateralAsset: weth.target,
      debtAsset: usdc.target,
      debtToCover: parseEther("6000"),
      minProfit: 0n,
      swapRouter: swapAdapter.target,
      minSwapOutput: parseEther("6003"), // flash loan 6,000 + 3 premium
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

  beforeEach(async () => {
    await deployFixture();
  });

  it("forwards the Aave health factor and refuses a healthy position", async function () {
    const data = await aaveAdapter.getUserAccountData(borrower.address);
    expect(data.healthFactor).to.equal(parseEther("1.375"));
    await expectRevert(liquidator.connect(keeper).liquidate(request()), "HealthyPosition");
  });

  it("liquidates through the Aave default path (underlying collateral), swaps on Uniswap, refunds borrower and pays owner", async function () {
    await usdc.connect(borrower).transfer(outsider.address, await usdc.balanceOf(borrower.address));
    await dropPrice();

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);

    const tx = await liquidator.connect(keeper).liquidate(request());
    const receipt = await tx.wait();

    const forwarded = parseLogs(receipt, aaveAdapter, "LiquidationForwarded");
    expect(forwarded.length).to.equal(1);
    expect(forwarded[0].args.viaAToken).to.equal(false);
    expect(forwarded[0].args.debtRepaid).to.equal(parseEther("6000"));
    expectClose(forwarded[0].args.collateralSeized, parseEther("4.60655"), "collateral seized");

    const swapped = parseLogs(receipt, swapAdapter, "Swapped");
    expect(swapped.length).to.equal(1);
    // 4.60655 mWETH * $1,432.73 * 0.9995 (Uniswap 0.05% tier) = about $6,596.7.
    expectClose(swapped[0].args.quotedOut, parseEther("6596.7"), "quoted out");
    // The 3% slippage floor (about 6,398.8) is higher than the liquidator floor
    // (6,003), so the adapter uses the slippage floor as the minimum output.
    expectClose(swapped[0].args.minAmountOut, parseEther("6398.8"), "min amount out");
    expect(swapped[0].args.minAmountOut).to.equal((swapped[0].args.quotedOut * 97n) / 100n);

    const executed = parseLogs(receipt, liquidator, "LiquidationExecuted");
    expect(executed.length).to.equal(1);
    const ev = executed[0].args;

    // Profit = about 6,596.7 - 6,003 = about 593.7. Split 50/50.
    expectClose(ev.profit, parseEther("593.7"), "profit");
    expect(ev.refund).to.equal(ev.profit / 2n);
    expect(ev.ownerFee).to.equal(ev.profit - ev.refund);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore + ev.ownerFee);
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore + parseEther("3"));
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
    expect(await usdc.balanceOf(aaveAdapter.target)).to.equal(0n);
    expect(await usdc.balanceOf(swapAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(aaveAdapter.target)).to.equal(0n);
  });

  it("liquidates through the alternate path (aToken collateral, then redeem)", async function () {
    await usdc.connect(borrower).transfer(outsider.address, await usdc.balanceOf(borrower.address));
    await aaveAdapter.connect(owner).setReceiveAToken(true);
    expect(await aaveAdapter.receiveAToken()).to.equal(true);
    await dropPrice();

    const tx = await liquidator.connect(keeper).liquidate(request());
    const receipt = await tx.wait();

    const forwarded = parseLogs(receipt, aaveAdapter, "LiquidationForwarded");
    expect(forwarded.length).to.equal(1);
    expect(forwarded[0].args.viaAToken).to.equal(true);

    const ev = parseLogs(receipt, liquidator, "LiquidationExecuted")[0].args;
    expectClose(ev.profit, parseEther("593.7"), "profit");
    expect(ev.refund + ev.ownerFee).to.equal(ev.profit);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    expect(await usdc.balanceOf(owner.address)).to.equal(ev.ownerFee);
    // The adapter redeemed all aTokens: it holds no aToken and no collateral now.
    expect(await pool.aToken()).to.not.equal(ethers.ZeroAddress);
    const aToken = await ethers.getContractAt("MockAToken", await pool.aToken());
    expect(await aToken.balanceOf(aaveAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(aaveAdapter.target)).to.equal(0n);
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
  });

  it("returns unused debt from the Aave adapter when the close factor caps repayment", async function () {
    await usdc.connect(borrower).transfer(outsider.address, await usdc.balanceOf(borrower.address));
    await dropPrice();

    // Ask for 6,050: Aave only repays 6,000. The adapter must return the unused 50.
    const tx = await liquidator.connect(keeper).liquidate(
      request({ debtToCover: parseEther("6050"), minSwapOutput: parseEther("6053.025") })
    );
    const receipt = await tx.wait();
    const ev = parseLogs(receipt, liquidator, "LiquidationExecuted")[0].args;
    expect(ev.debtRepaid).to.equal(parseEther("6000"));
    expect(await usdc.balanceOf(aaveAdapter.target)).to.equal(0n);
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
  });

  it("reverts everything when slippage is too high and leaves balances and position untouched", async function () {
    await usdc.connect(borrower).transfer(outsider.address, await usdc.balanceOf(borrower.address));
    await dropPrice();

    // The quoter still says $1,432.73 per mWETH, so the 3% slippage floor is about
    // 6,398. But the execution price falls 10% to $1,289.46: the router would pay
    // about 5,757, below the floor. The adapter must revert, and with it the whole
    // liquidation, the flash loan and the Aave call.
    await router.setPrice(weth.target, parseEther("1289.46"));

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);
    const poolDebtBefore = await pool.debt(borrower.address);
    const poolCollateralBefore = await pool.collateral(borrower.address);

    await expectRevert(liquidator.connect(keeper).liquidate(request()), "SlippageTooHigh");

    expect(await usdc.balanceOf(borrower.address)).to.equal(0n);
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore);
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore);
    expect(await pool.debt(borrower.address)).to.equal(poolDebtBefore);
    expect(await pool.collateral(borrower.address)).to.equal(poolCollateralBefore);
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
    expect(await usdc.balanceOf(swapAdapter.target)).to.equal(0n);
    expect(await weth.balanceOf(aaveAdapter.target)).to.equal(0n);
  });

  it("rejects a minimum output above the live quote, and a floor below the loan owed", async function () {
    await dropPrice();
    // Above the quote (about 6,596): the swap adapter reverts before any swap.
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minSwapOutput: parseEther("7000") })),
      "MinOutputAboveQuote"
    );
    // Below the flash loan owed (6,003): the liquidator reverts first.
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minSwapOutput: parseEther("6000") })),
      "MinOutputTooLow"
    );
    // Unchanged position after both reverts.
    expect(await pool.debt(borrower.address)).to.equal(parseEther("12000"));
  });

  it("limits owner settings on the swap adapter and the Aave adapter", async function () {
    await expectRevert(swapAdapter.connect(outsider).setMaxSlippageBps(100), "NotOwner");
    await expectRevert(swapAdapter.connect(owner).setMaxSlippageBps(5001), "SlippageTooHighBps");
    await expectRevert(swapAdapter.connect(owner).setFee(250), "InvalidFeeTier");
    await expectRevert(aaveAdapter.connect(outsider).setReceiveAToken(true), "NotOwner");

    await swapAdapter.connect(owner).setMaxSlippageBps(100);
    expect(await swapAdapter.maxSlippageBps()).to.equal(100n);
    await swapAdapter.connect(owner).setFee(3000);
    expect(await swapAdapter.fee()).to.equal(3000n);
  });

  it("uses the tighter slippage floor when the market moves slightly inside the limit", async function () {
    await usdc.connect(borrower).transfer(outsider.address, await usdc.balanceOf(borrower.address));
    await dropPrice();
    // 2% drop: inside the 3% limit. The quoter still sees the old price, the router
    // executes at the new lower price. The swap still succeeds and the refund is smaller.
    await router.setPrice(weth.target, (DROP_PRICE * 98n) / 100n);

    const tx = await liquidator.connect(keeper).liquidate(request());
    const receipt = await tx.wait();
    const ev = parseLogs(receipt, liquidator, "LiquidationExecuted")[0].args;
    // Output about 6,464.7, owed 6,003, profit about 461.77.
    expectClose(ev.profit, parseEther("461.77"), "profit");
    expect(ev.refund).to.equal(ev.profit / 2n);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
  });
});
