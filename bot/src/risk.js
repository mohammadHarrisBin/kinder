// Pure close-factor and profit math for the bot.
// The close factor rules mirror Aave v3.3 LiquidationLogic.sol:
// - 100% close when health factor <= 0.95.
// - 100% close when the user's debt OR collateral in the liquidated reserve is
//   below MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD ($2,000 in base currency, 8 decimals).
// - Otherwise the default close factor (50% of total debt, capped at the reserve debt).
// - A partial liquidation must leave at least MIN_LEFTOVER_BASE ($1,000) of debt AND
//   collateral in the reserve, or it reverts with MustNotLeaveDust(). A full debt
//   repayment skips that check.

export const BPS = 10_000n;
export const WAD = 10n ** 18n;

// Aave v3.3 defaults (LiquidationLogic.sol).
export const HF_CLOSE_FACTOR_THRESHOLD = 95n * 10n ** 16n; // 0.95e18
export const DEFAULT_CLOSE_FACTOR_BPS = 5_000n;
export const MAX_CLOSE_FACTOR_BPS = 10_000n;
export const MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD = 2_000n * 10n ** 8n; // $2,000, 8 decimals
export const MIN_LEFTOVER_BASE = 1_000n * 10n ** 8n; // $1,000, 8 decimals

const min = (...values) => values.reduce((a, b) => (b < a ? b : a));
const ceilDiv = (a, b) => (a + b - 1n) / b;
// Aave PercentageMath.percentMul rounds half up.
const percentMul = (value, bps) => (value * bps + BPS / 2n) / BPS;

/** Collateral tokens Aave would seize for `repayTokens` (floor rounding). */
export function expectedSeizedTokens({
  repayTokens,
  debtPrice,
  debtUnit,
  bonusBps,
  collateralPrice,
  collUnit,
}) {
  const repayBase = (repayTokens * debtPrice) / debtUnit;
  const seizedBase = (repayBase * bonusBps) / BPS;
  return (seizedBase * collUnit) / collateralPrice;
}

/**
 * Maximum debt Aave v3.3 lets a liquidator repay for one reserve, in debt tokens.
 * `limits` may hold values read from Aave when exposed (hfThreshold,
 * defaultCloseFactorBps, maxCloseFactorBps, minBaseMaxCloseFactorThreshold,
 * minLeftoverBase). Missing values use the Aave v3.3 defaults above.
 */
export function aaveMaxLiquidatableDebt({
  variableDebt,
  debtPrice,
  debtDecimals,
  totalDebtBase,
  collateralBalance,
  collateralPrice,
  collateralDecimals,
  healthFactor,
  limits = {},
}) {
  const hfThreshold = limits.hfThreshold ?? HF_CLOSE_FACTOR_THRESHOLD;
  const defaultBps = limits.defaultCloseFactorBps ?? DEFAULT_CLOSE_FACTOR_BPS;
  const maxBps = limits.maxCloseFactorBps ?? MAX_CLOSE_FACTOR_BPS;
  const minBase = limits.minBaseMaxCloseFactorThreshold ?? MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD;
  const debtUnit = 10n ** BigInt(debtDecimals);
  const collUnit = 10n ** BigInt(collateralDecimals);
  const debtReserveBase = ceilDiv(variableDebt * debtPrice, debtUnit);
  const collateralReserveBase = (collateralBalance * collateralPrice) / collUnit;

  let maxDebt = variableDebt;
  let fullClose = true;
  if (collateralReserveBase >= minBase && debtReserveBase >= minBase && healthFactor > hfThreshold) {
    const totalDefaultBase = percentMul(totalDebtBase, defaultBps);
    if (debtReserveBase > totalDefaultBase) {
      maxDebt = min(variableDebt, (totalDefaultBase * debtUnit) / debtPrice);
      fullClose = false;
    }
  }
  return {
    maxDebt,
    fullClose,
    closeFactorBps: fullClose ? maxBps : defaultBps,
    debtReserveBase,
    collateralReserveBase,
    debtUnit,
    collUnit,
    minLeftoverBase: limits.minLeftoverBase ?? MIN_LEFTOVER_BASE,
  };
}

/**
 * Picks the debt to repay for an Aave v3.3 position and checks the dust rule.
 * Returns `{ skip }` when no safe amount exists (do not send a transaction), or:
 * `{ closeFactorBps, fullClose, debtToCover, expectedRepaid,
 *    expectedCollateralSeized, dustSafe }`.
 *
 * A full close adds a small buffer so repayment still covers the full debt after a
 * little interest accrues between the read and the transaction. Aave repays at most
 * the full debt; the unused part comes back through the adapter.
 */
export function chooseAaveClose({
  variableDebt,
  debtPrice,
  debtDecimals,
  totalDebtBase,
  collateralBalance,
  collateralPrice,
  collateralDecimals,
  liquidationBonusBps,
  healthFactor,
  limits = {},
  fullCloseBufferBps = 10n, // 0.10% buffer for a full close
}) {
  if (variableDebt <= 0n) return { skip: "no-debt" };
  if (collateralBalance <= 0n) return { skip: "no-collateral" };
  const {
    maxDebt,
    fullClose,
    closeFactorBps,
    debtReserveBase,
    collateralReserveBase,
    debtUnit,
    collUnit,
    minLeftoverBase,
  } = aaveMaxLiquidatableDebt({
    variableDebt,
    debtPrice,
    debtDecimals,
    totalDebtBase,
    collateralBalance,
    collateralPrice,
    collateralDecimals,
    healthFactor,
    limits,
  });

  if (maxDebt <= 0n) {
    return { skip: "close-amount-zero", closeFactorBps, fullClose, debtReserveBase, collateralReserveBase };
  }

  if (fullClose) {
    const debtToCover = variableDebt + (variableDebt * fullCloseBufferBps) / BPS + 1n;
    const expectedCollateralSeized = min(
      expectedSeizedTokens({
        repayTokens: variableDebt,
        debtPrice,
        debtUnit,
        bonusBps: liquidationBonusBps,
        collateralPrice,
        collUnit,
      }),
      collateralBalance,
    );
    return {
      closeFactorBps,
      fullClose: true,
      debtToCover,
      expectedRepaid: variableDebt,
      expectedCollateralSeized,
      debtReserveBase,
      collateralReserveBase,
      dustSafe: true,
    };
  }

  // Partial close: clamp the repayment so both leftovers stay at or above $1,000.
  const maxRepayBaseByDebt = debtReserveBase - minLeftoverBase;
  const maxRepayBaseByCollateral =
    ((collateralReserveBase - minLeftoverBase) * BPS) / liquidationBonusBps;
  if (maxRepayBaseByDebt <= 0n || maxRepayBaseByCollateral <= 0n) {
    return { skip: "dust-rule", closeFactorBps, fullClose: false, debtReserveBase, collateralReserveBase };
  }
  const capBase = (maxDebt * debtPrice) / debtUnit;
  const maxRepayBase = min(capBase, maxRepayBaseByDebt, maxRepayBaseByCollateral);
  let candidate = min(variableDebt, (maxRepayBase * debtUnit) / debtPrice);

  // Verify with rounding and shrink a little if needed. Never return an amount that
  // can trip MustNotLeaveDust.
  for (let i = 0; i < 8 && candidate > 0n; i++) {
    const remainingDebtBase = ceilDiv((variableDebt - candidate) * debtPrice, debtUnit);
    const seized = min(
      expectedSeizedTokens({
        repayTokens: candidate,
        debtPrice,
        debtUnit,
        bonusBps: liquidationBonusBps,
        collateralPrice,
        collUnit,
      }),
      collateralBalance,
    );
    const remainingCollateralBase = ((collateralBalance - seized) * collateralPrice) / collUnit;
    if (remainingDebtBase >= minLeftoverBase && remainingCollateralBase >= minLeftoverBase) {
      return {
        closeFactorBps,
        fullClose: false,
        debtToCover: candidate,
        expectedRepaid: candidate,
        expectedCollateralSeized: seized,
        debtReserveBase,
        collateralReserveBase,
        dustSafe: true,
      };
    }
    candidate = (candidate * 99n) / 100n;
  }
  return { skip: "dust-rule", closeFactorBps, fullClose: false, debtReserveBase, collateralReserveBase };
}

/**
 * Profit after the flash loan fee and gas, in debt asset units.
 * Mirrors KinderLiquidator._settle: profit = swap output - debt repaid - premium.
 */
export function evaluateProfit({ swapOut, repaid, premium, gasCostDebt = 0n, minNetProfit = 0n }) {
  const profitBeforeGas = swapOut - repaid - premium;
  const netProfit = profitBeforeGas - gasCostDebt;
  if (profitBeforeGas <= 0n) return { ok: false, reason: "no-profit", profitBeforeGas, netProfit };
  if (netProfit <= 0n) return { ok: false, reason: "negative-after-gas", profitBeforeGas, netProfit };
  if (netProfit < minNetProfit) {
    return { ok: false, reason: "below-min-profit", profitBeforeGas, netProfit };
  }
  return { ok: true, reason: null, profitBeforeGas, netProfit };
}

/** Converts a gas cost in native gas tokens to debt asset units with Aave USD prices. */
export function gasCostInDebtUnits({
  gasUnits,
  feePerGasWei,
  gasTokenPrice,
  gasTokenDecimals = 18,
  debtPrice,
  debtDecimals,
}) {
  if (debtPrice <= 0n || gasTokenPrice <= 0n) return 0n;
  return (
    (gasUnits * feePerGasWei * gasTokenPrice * 10n ** BigInt(debtDecimals)) /
    (10n ** BigInt(gasTokenDecimals) * debtPrice)
  );
}
