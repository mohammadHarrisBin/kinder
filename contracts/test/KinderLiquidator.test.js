const { expect } = require("chai");
const { ethers } = require("hardhat");
const ownerConfig = require("../../config/owner.config.json");

const { parseEther } = ethers;

const REFUND_BPS = ownerConfig.refundShareBps; // 5000
const BONUS_BPS = ownerConfig.mock.liquidationBonusBps; // 1000
const FLASH_FEE_BPS = ownerConfig.mock.flashLoanFeeBps; // 5
const SWAP_FEE_BPS = ownerConfig.mock.swapFeeBps; // 30
const CLOSE_FACTOR_BPS = ownerConfig.mock.closeFactorBps; // 5000
const COLLATERAL_PRICE = parseEther(ownerConfig.mock.collateralPriceUsd); // $2000
const DEBT_PRICE = parseEther(ownerConfig.mock.debtPriceUsd); // $1
const DROP_PRICE = parseEther(String(Number(ownerConfig.mock.collateralPriceUsd) * 0.7)); // $1400

const BPS = 10_000n;
const TOLERANCE = parseEther("0.001"); // rounding dust from integer division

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

describe("KinderLiquidator", function () {
  let owner, borrower, keeper, outsider;
  let weth, usdc, pool, router, lender, liquidator;

  async function deployFixture() {
    [owner, borrower, keeper, outsider] = await ethers.getSigners();

    weth = await ethers.deployContract("MockERC20", ["Mock WETH", "mWETH"]);
    usdc = await ethers.deployContract("MockERC20", ["Mock USDC", "mUSDC"]);

    pool = await ethers.deployContract("MockLendingPool", [
      await weth.getAddress(),
      await usdc.getAddress(),
      COLLATERAL_PRICE,
      DEBT_PRICE,
      ownerConfig.mock.ltvBps,
      ownerConfig.mock.liquidationThresholdBps,
      BONUS_BPS,
      CLOSE_FACTOR_BPS,
    ]);

    router = await ethers.deployContract("MockRouter", [SWAP_FEE_BPS]);
    await router.setPrice(await weth.getAddress(), COLLATERAL_PRICE);
    await router.setPrice(await usdc.getAddress(), DEBT_PRICE);

    lender = await ethers.deployContract("MockFlashLender", [FLASH_FEE_BPS]);
    liquidator = await ethers.deployContract("KinderLiquidator", [
      owner.address,
      await lender.getAddress(),
      REFUND_BPS,
    ]);

    await liquidator.setMarketAllowed(await pool.getAddress(), true);
    await liquidator.setRouterAllowed(await router.getAddress(), true);

    // Borrower: 10 mWETH collateral ($20,000), 12,000 mUSDC debt. Health = 1.375.
    await weth.mint(borrower.address, parseEther("10"));
    await weth.connect(borrower).approve(await pool.getAddress(), parseEther("10"));
    await pool.connect(borrower).depositCollateral(parseEther("10"));
    await usdc.mint(await pool.getAddress(), parseEther("1000000"));
    await pool.connect(borrower).borrow(parseEther("12000"));

    // Flash loan liquidity and swap liquidity.
    await usdc.mint(await lender.getAddress(), parseEther("1000000"));
    await usdc.mint(await router.getAddress(), parseEther("1000000"));
  }

  // Collateral price falls from $2,000 to $1,400 on the pool and the router.
  async function dropPrice() {
    await pool.setPrices(DROP_PRICE, DEBT_PRICE);
    await router.setPrice(await weth.getAddress(), DROP_PRICE);
  }

  async function drainBorrowerDebtToken() {
    const balance = await usdc.balanceOf(borrower.address);
    if (balance > 0n) await usdc.connect(borrower).transfer(outsider.address, balance);
  }

  function request(overrides = {}) {
    return {
      borrower: borrower.address,
      market: pool.target,
      collateralAsset: weth.target,
      debtAsset: usdc.target,
      debtToCover: parseEther("6000"), // 50% close factor of the 12,000 debt
      minProfit: 0n,
      swapRouter: router.target,
      minSwapOutput: parseEther("6003"), // flash loan 6,000 + 3 premium
      ...overrides,
    };
  }

  function liquidationEvent(receipt) {
    const events = receipt.logs
      .map((log) => {
        try {
          return liquidator.interface.parseLog(log);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === "LiquidationExecuted");
    expect(events.length).to.equal(1);
    return events[0].args;
  }

  beforeEach(async () => {
    await deployFixture();
  });

  it("refuses to liquidate a healthy position", async function () {
    const data = await pool.getUserAccountData(borrower.address);
    expect(data.healthFactor).to.equal(parseEther("1.375"));
    await expectRevert(liquidator.connect(keeper).liquidate(request()), "HealthyPosition");
  });

  it("splits profit 50/50 and repays the flash loan in one transaction", async function () {
    await drainBorrowerDebtToken();
    await dropPrice();

    // Health factor is 0.9625: liquidatable.
    const data = await pool.getUserAccountData(borrower.address);
    expect(data.healthFactor).to.equal(parseEther("0.9625"));

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);
    const liquidatorBefore = await usdc.balanceOf(liquidator.target);

    const tx = await liquidator.connect(keeper).liquidate(request());
    const receipt = await tx.wait();
    const ev = liquidationEvent(receipt);

    // Expected numbers from the mock parameters.
    const debtRepaid = parseEther("6000");
    const collateralSeized = parseEther("4.714285714285714285"); // $6,600 / $1,400
    const received = (collateralSeized * DROP_PRICE * (BPS - BigInt(SWAP_FEE_BPS))) / (BPS * DEBT_PRICE);
    const owed = debtRepaid + (debtRepaid * BigInt(FLASH_FEE_BPS)) / BPS;
    const profit = received - owed;

    expect(ev.borrower).to.equal(borrower.address);
    expect(ev.keeper).to.equal(keeper.address);
    expect(ev.market).to.equal(pool.target);
    expect(ev.debtRepaid).to.equal(debtRepaid);
    expect(ev.collateralSeized).to.equal(collateralSeized);
    expectClose(ev.profit, profit, "profit");
    expectClose(ev.profit, parseEther("577.2"), "profit target");
    expectClose(ev.refund, parseEther("288.6"), "refund target");
    expectClose(ev.ownerFee, parseEther("288.6"), "owner fee target");
    expect(ev.refund + ev.ownerFee).to.equal(ev.profit);

    // Borrower receives the refund.
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    // Owner receives the rest of the profit.
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore + ev.ownerFee);
    // Flash lender is repaid and keeps only the premium.
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore + parseEther("3"));
    // Liquidator keeps nothing.
    expect(await usdc.balanceOf(liquidator.target)).to.equal(liquidatorBefore);

    // The pool lent 12,000, got 6,000 back, and gave 4.714285... mWETH.
    expect(await usdc.balanceOf(pool.target)).to.equal(parseEther("994000"));
    expect(await weth.balanceOf(pool.target)).to.equal(parseEther("10") - collateralSeized);
    // The borrower still owes the other 6,000 mUSDC of debt.
    expect(await pool.debt(borrower.address)).to.equal(parseEther("6000"));
  });

  it("returns unused flash loan funds when the market repays less than requested", async function () {
    await drainBorrowerDebtToken();
    await dropPrice();

    // Ask for 6,050: the close factor caps repayment at 6,000. The unused 50 stays
    // in the liquidator and counts toward repayment.
    const tx = await liquidator.connect(keeper).liquidate(
      request({ debtToCover: parseEther("6050"), minSwapOutput: parseEther("6053.025") })
    );
    const ev = liquidationEvent(await tx.wait());

    expect(ev.debtRepaid).to.equal(parseEther("6000"));
    expect(ev.refund).to.equal(ev.profit / 2n);
    expect(ev.refund + ev.ownerFee).to.equal(ev.profit);
    expectClose(ev.profit, parseEther("577.175"), "profit");
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    expect(await usdc.balanceOf(liquidator.target)).to.equal(0n);
  });

  it("reverts when the minimum swap output cannot repay the flash loan", async function () {
    await drainBorrowerDebtToken();
    await dropPrice();
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minSwapOutput: parseEther("6000") })),
      "MinOutputTooLow"
    );
  });

  it("reverts the whole transaction when the swap output is below the floor", async function () {
    await drainBorrowerDebtToken();
    await dropPrice();
    // The router only pays $1,000 per mWETH instead of $1,400: the swap output
    // (about 4,700) is below the 6,003 floor. Nothing may change.
    await router.setPrice(weth.target, parseEther("1000"));

    const ownerBefore = await usdc.balanceOf(owner.address);
    const lenderBefore = await usdc.balanceOf(lender.target);
    const poolBefore = await usdc.balanceOf(pool.target);
    await expectRevert(liquidator.connect(keeper).liquidate(request()), "SlippageTooHigh");

    expect(await usdc.balanceOf(borrower.address)).to.equal(0n);
    expect(await usdc.balanceOf(owner.address)).to.equal(ownerBefore);
    expect(await usdc.balanceOf(lender.target)).to.equal(lenderBefore);
    expect(await usdc.balanceOf(pool.target)).to.equal(poolBefore);
    expect(await pool.debt(borrower.address)).to.equal(parseEther("12000"));
  });

  it("uses the owner's new refund share for the next liquidation", async function () {
    await drainBorrowerDebtToken();
    await liquidator.connect(owner).setRefundShareBps(7000);
    expect(await liquidator.refundShareBps()).to.equal(7000n);

    await dropPrice();
    const tx = await liquidator.connect(keeper).liquidate(request());
    const ev = liquidationEvent(await tx.wait());

    const expectedRefund = (ev.profit * 7000n) / BPS;
    expect(ev.refund).to.equal(expectedRefund);
    expect(ev.ownerFee).to.equal(ev.profit - expectedRefund);
    expect(await usdc.balanceOf(borrower.address)).to.equal(ev.refund);
    expect(ev.refund > ev.ownerFee).to.equal(true);
  });

  it("limits owner settings", async function () {
    await expectRevert(liquidator.connect(outsider).setRefundShareBps(6000), "NotOwner");
    await expectRevert(liquidator.connect(owner).setRefundShareBps(9001), "ShareTooHigh");
    await expectRevert(liquidator.connect(outsider).setMarketAllowed(outsider.address, true), "NotOwner");
    await expectRevert(liquidator.connect(outsider).setOwner(outsider.address), "NotOwner");

    await liquidator.connect(owner).setRefundShareBps(9000);
    expect(await liquidator.refundShareBps()).to.equal(9000n);
    await liquidator.connect(owner).setRefundShareBps(0);
    expect(await liquidator.refundShareBps()).to.equal(0n);
    await expectRevert(liquidator.connect(owner).setOwner(ethers.ZeroAddress), "ZeroAddress");
  });

  it("rejects markets and routers the owner has not allowed", async function () {
    await dropPrice();
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ market: outsider.address })),
      "MarketNotAllowed"
    );
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ swapRouter: outsider.address })),
      "RouterNotAllowed"
    );
  });

  it("rejects a minimum profit that the trade cannot reach", async function () {
    await dropPrice();
    await expectRevert(
      liquidator.connect(keeper).liquidate(request({ minProfit: parseEther("1000000") })),
      "ProfitBelowMinimum"
    );
  });

  it("rejects a flash loan callback from anyone but the flash lender", async function () {
    await expectRevert(
      liquidator.connect(outsider).executeOperation(usdc.target, 1n, 0n, liquidator.target, "0x"),
      "OnlyFlashLender"
    );
  });

  it("reverts instead of making a loss when the swap cannot repay the loan", async function () {
    // Pool still credits $1,400 per mWETH, but the router only pays $1,000.
    // The swap output (about 4,700) is below the 6,003 floor, so the swap reverts.
    await router.setPrice(weth.target, parseEther("1000"));
    await pool.setPrices(DROP_PRICE, DEBT_PRICE);
    await expectRevert(liquidator.connect(keeper).liquidate(request()), "SlippageTooHigh");
  });
});
