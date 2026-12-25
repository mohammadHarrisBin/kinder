import test from "node:test";
import assert from "node:assert/strict";
import {
  BPS,
  DEFAULT_CLOSE_FACTOR_BPS,
  HF_CLOSE_FACTOR_THRESHOLD,
  MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD,
  MIN_LEFTOVER_BASE,
  aaveMaxLiquidatableDebt,
  chooseAaveClose,
  evaluateProfit,
  gasCostInDebtUnits,
} from "../src/risk.js";

// Numbers from the round 5 fork test: 0.06 WBTC at $45,336.52, WBTC liquidation
// bonus 5% (10500 bps), 6-decimal USDC debt.
const WBTC_PRICE = 45_336_520_000_00n; // 8 decimals
const USDC_PRICE = 100_000_000n; // $1.00, 8 decimals
const BONUS_BPS = 10_500n;

const BASE_DEBT = {
  debtPrice: USDC_PRICE,
  debtDecimals: 6,
  collateralPrice: WBTC_PRICE,
  collateralDecimals: 8,
  liquidationBonusBps: BONUS_BPS,
};

test("small loan under $2,000 chooses a 100% close", () => {
  // 0.02 WBTC = $906.73 collateral, 735.45 USDC debt, HF 0.9775 after a 4.5% drop.
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 735_452_148n,
    totalDebtBase: 735_290_349_53n,
    collateralBalance: 2_000_000n,
    healthFactor: 977_464_006_828_848_967n,
  });
  assert.equal(choice.skip, undefined);
  assert.equal(choice.fullClose, true);
  assert.equal(choice.closeFactorBps, 10_000n);
  assert.ok(choice.debtToCover > 735_452_148n, "full close adds a small interest buffer");
  assert.ok(choice.debtToCover < 737_000_000n, "buffer stays small");
  assert.equal(choice.expectedRepaid, 735_452_148n);
  assert.ok(choice.expectedCollateralSeized > 0n && choice.expectedCollateralSeized < 2_000_000n);
});

test("large loan above $2,000 with HF above 0.95 chooses the default 50% close", () => {
  // Round 5 large position: 0.06 WBTC = $2,597.78 collateral, 2,205.87 USDC debt.
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 2_205_871_049n,
    totalDebtBase: 2_205_871_049_59n,
    collateralBalance: 6_000_000n,
    healthFactor: 977_464_006_828_848_967n,
  });
  assert.equal(choice.skip, undefined);
  assert.equal(choice.fullClose, false);
  assert.equal(choice.closeFactorBps, DEFAULT_CLOSE_FACTOR_BPS);
  assert.equal(choice.debtToCover, 1_102_935_524n); // 50% of debt, rounded down
  assert.equal(choice.dustSafe, true);
});

test("large loan with HF at or below 0.95 chooses a 100% close", () => {
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 2_205_871_049n,
    totalDebtBase: 2_205_871_049_59n,
    collateralBalance: 6_000_000n,
    healthFactor: 940_000_000_000_000_000n,
  });
  assert.equal(choice.fullClose, true);
  assert.equal(choice.closeFactorBps, 10_000n);
  assert.equal(choice.expectedRepaid, 2_205_871_049n);
});

test("reserve debt below $2,000 forces a full close even when total debt is larger", () => {
  // Multi-debt borrower: $10,000 total debt, but only $800 in this USDC reserve.
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 800_000_000n,
    totalDebtBase: 1_000_000_000_000n,
    collateralBalance: 2_000_000n,
    healthFactor: 980_000_000_000_000_000n,
  });
  assert.equal(choice.fullClose, true);
  assert.equal(choice.closeFactorBps, 10_000n);
  assert.equal(choice.expectedRepaid, 800_000_000n);
});

test("partial close is clamped so the dust rule (>= $1,000 debt and collateral) passes", () => {
  // Both sides above $2,000. With a 10% bonus, a 50% close ($1,000 repaid, $1,100
  // seized) would leave $943 collateral (< $1,000) and revert MustNotLeaveDust.
  // The clamp repays less so both leftovers stay at or above the line.
  const debtPrice = USDC_PRICE;
  const choice = chooseAaveClose({
    debtPrice,
    debtDecimals: 6,
    collateralPrice: USDC_PRICE,
    collateralDecimals: 6,
    liquidationBonusBps: 11_000n, // 10% bonus
    variableDebt: 2_000_000_000n, // $2,000
    totalDebtBase: 200_000_000_000n,
    collateralBalance: 2_043_000_000n, // $2,043
    healthFactor: 980_000_000_000_000_000n,
  });
  assert.equal(choice.skip, undefined);
  assert.equal(choice.fullClose, false);
  assert.equal(choice.dustSafe, true);
  assert.ok(choice.debtToCover < 1_000_000_000n, "clamped below the 50% cap");

  const repaidBase = (choice.debtToCover * debtPrice) / 1_000_000n;
  const seizedBase = (repaidBase * 11_000n) / BPS;
  const remainingCollateral = 2_043_000_000_00n - seizedBase;
  const remainingDebt = 200_000_000_000n - repaidBase;
  assert.ok(remainingCollateral >= MIN_LEFTOVER_BASE, "collateral leftover >= $1,000");
  assert.ok(remainingDebt >= MIN_LEFTOVER_BASE, "debt leftover >= $1,000");
});

test("partial close is skipped when no amount can pass the dust rule", () => {
  // A limits object with a very high leftover floor leaves no room (test hook for
  // the Aave constants): skip instead of sending a reverting transaction.
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 2_205_871_049n,
    totalDebtBase: 2_205_871_049_59n,
    collateralBalance: 6_000_000n,
    healthFactor: 977_464_006_828_848_967n,
    limits: { minLeftoverBase: 3_000n * 10n ** 8n },
  });
  assert.equal(choice.skip, "dust-rule");
  assert.equal(choice.fullClose, false);
});

test("zero debt is skipped (no transaction)", () => {
  const choice = chooseAaveClose({
    ...BASE_DEBT,
    variableDebt: 0n,
    totalDebtBase: 0n,
    collateralBalance: 6_000_000n,
    healthFactor: 900_000_000_000_000_000n,
  });
  assert.equal(choice.skip, "no-debt");
});

test("values read from Aave override the fallback limits when present", () => {
  const base = {
    ...BASE_DEBT,
    variableDebt: 2_205_871_049n,
    totalDebtBase: 2_205_871_049_59n,
    collateralBalance: 6_000_000n,
    healthFactor: 850_000_000_000_000_000n, // below the Aave default 0.95
  };
  const withDefaults = aaveMaxLiquidatableDebt(base);
  assert.equal(withDefaults.fullClose, true, "HF 0.85 <= 0.95 closes 100% by default");

  const withAaveLimits = aaveMaxLiquidatableDebt({
    ...base,
    limits: {
      hfThreshold: 800_000_000_000_000_000n, // Aave reports 0.80
      defaultCloseFactorBps: 4_000n,
      maxCloseFactorBps: 10_000n,
      minBaseMaxCloseFactorThreshold: MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD,
      minLeftoverBase: MIN_LEFTOVER_BASE,
    },
  });
  assert.equal(withAaveLimits.fullClose, false, "HF 0.85 > 0.80 uses the default close factor");
  assert.equal(withAaveLimits.closeFactorBps, 4_000n);
  const totalDefaultBase = (2_205_871_049_59n * 4_000n + 5_000n) / 10_000n;
  const expectedTokens = (totalDefaultBase * 1_000_000n) / USDC_PRICE;
  assert.equal(withAaveLimits.maxDebt, expectedTokens);
});

test("profit guard: small full close is profitable after flash fee and gas", () => {
  // Small position: repay 735.452148 USDC, flash fee 0.37 USDC, swap out 819 USDC.
  const gas = gasCostInDebtUnits({
    gasUnits: 900_000n,
    feePerGasWei: 1_000_000_000n, // 1 gwei
    gasTokenPrice: 300_000_000_000n, // ETH $3,000 (8 decimals)
    debtPrice: USDC_PRICE,
    debtDecimals: 6,
  });
  // 900,000 * 1e9 wei = 0.0009 ETH -> $2.70 -> 2,700,000 USDC units.
  assert.equal(gas, 2_700_000n);
  const result = evaluateProfit({
    swapOut: 819_000_000n,
    repaid: 735_452_148n,
    premium: 367_727n,
    gasCostDebt: gas,
    minNetProfit: 500_000n, // 0.50 USDC
  });
  assert.equal(result.ok, true);
  assert.ok(result.netProfit > 80_000_000n);
});

test("profit guard: zero or negative profit after gas is rejected", () => {
  const noProfit = evaluateProfit({
    swapOut: 735_452_148n + 367_727n, // swap covers exactly the loan + fee
    repaid: 735_452_148n,
    premium: 367_727n,
    gasCostDebt: 2_700_000n,
    minNetProfit: 500_000n,
  });
  assert.equal(noProfit.ok, false);
  assert.equal(noProfit.reason, "no-profit");
  assert.ok(noProfit.netProfit < 0n);

  const negativeAfterGas = evaluateProfit({
    swapOut: 735_452_148n + 367_727n + 1_000_000n, // $1 profit before gas
    repaid: 735_452_148n,
    premium: 367_727n,
    gasCostDebt: 2_700_000n, // $2.70 gas
    minNetProfit: 0n,
  });
  assert.equal(negativeAfterGas.ok, false);
  assert.equal(negativeAfterGas.reason, "negative-after-gas");

  const belowMin = evaluateProfit({
    swapOut: 735_452_148n + 367_727n + 3_000_000n, // $3 profit before gas
    repaid: 735_452_148n,
    premium: 367_727n,
    gasCostDebt: 2_700_000n, // $0.30 after gas
    minNetProfit: 500_000n, // want $0.50 after gas
  });
  assert.equal(belowMin.ok, false);
  assert.equal(belowMin.reason, "below-min-profit");
});

test("close factor constants match Aave v3.3", () => {
  assert.equal(HF_CLOSE_FACTOR_THRESHOLD, 950_000_000_000_000_000n);
  assert.equal(MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD, 200_000_000_000n);
  assert.equal(MIN_LEFTOVER_BASE, 100_000_000_000n);
});
