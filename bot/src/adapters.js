import { Contract, Interface } from "ethers";

const AAVE_ABI = [
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
];
const MOCK_MARKET_ABI = [
  "function getUserAccountData(address user) view returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor)",
  "function debt(address user) view returns (uint256)",
];

const MORPHO_ABI = [
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function idToMarketParams(bytes32 id) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
];

const ERC20_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

const ORACLE_ABI = ["function price() view returns (uint256)"];

const MAX_UINT256 = 2n ** 256n - 1n;
const WAD = 10n ** 18n;
// Morpho's oracle price is scaled by 1e36 and maps collateral raw units to loan raw units.
const ORACLE_PRICE_SCALE = 10n ** 36n;
const VIRTUAL_SHARES = 1_000_000n;
const VIRTUAL_ASSETS = 1n;

/** Aave v3 health check. Falls back to the 3-value shape of the local MockLendingPool. */
async function readAaveV3(provider, entry) {
  try {
    const market = new Contract(entry.market, AAVE_ABI, provider);
    const data = await market.getUserAccountData(entry.wallet);
    return { healthFactor: BigInt(data[5]) };
  } catch (err) {
    if (err && err.code !== "BAD_DATA") throw err;
    const market = new Contract(entry.market, MOCK_MARKET_ABI, provider);
    const data = await market.getUserAccountData(entry.wallet);
    return { healthFactor: BigInt(data[2]) };
  }
}

/** Morpho shares -> assets, rounded up (Morpho's toAssetsUp with virtual shares). */
function morphoSharesToAssetsUp(shares, totalAssets, totalShares) {
  const numerator = shares * (totalAssets + VIRTUAL_ASSETS);
  const denominator = totalShares + VIRTUAL_SHARES;
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Morpho Blue health check (read only).
 * Uses the market totals stored on Morpho (interest since the last market update is
 * not accrued in a view call; Morpho accrues it on every write) and the oracle price.
 * `healthFactor = collateral * price / 1e36 * lltv / borrowAssets`, 18 decimals.
 */
async function readMorpho(provider, entry) {
  if (!entry.marketId) throw new Error("Morpho entry has no marketId");
  const morpho = new Contract(entry.market, MORPHO_ABI, provider);
  const params = await morpho.idToMarketParams(entry.marketId);
  const position = await morpho.position(entry.marketId, entry.wallet);
  const borrowShares = BigInt(position[1]);
  const collateral = BigInt(position[2]);
  if (borrowShares === 0n) return { healthFactor: MAX_UINT256 };

  const market = await morpho.market(entry.marketId);
  const totalBorrowAssets = BigInt(market[2]);
  const totalBorrowShares = BigInt(market[3]);
  if (totalBorrowShares === 0n) throw new Error("Morpho market has no borrowers");

  const borrowAssets = morphoSharesToAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);
  if (borrowAssets === 0n) return { healthFactor: MAX_UINT256 };
  const price = BigInt(await new Contract(params[2], ORACLE_ABI, provider).price());
  const collateralValue = (collateral * price) / ORACLE_PRICE_SCALE;
  const lltv = BigInt(params[4]);
  return { healthFactor: (collateralValue * lltv) / borrowAssets };
}

/** Health factor with 18 decimals. Below 1e18 means liquidatable. */
export async function readHealthFactor(provider, entry) {
  if (entry.protocol === "aave-v3") return (await readAaveV3(provider, entry)).healthFactor;
  if (entry.protocol === "morpho") return (await readMorpho(provider, entry)).healthFactor;
  throw new Error(`Unsupported protocol: ${entry.protocol}`);
}

/** Debt amount of the borrower, when the market exposes it (local mock Aave market). */
export async function readDebtAmount(provider, entry) {
  try {
    const market = new Contract(entry.market, MOCK_MARKET_ABI, provider);
    return BigInt(await market.debt(entry.wallet));
  } catch {
    return null;
  }
}

/** Debt amount for the local Morpho mock (MockMorpho.debtOf). */
export async function readMockMorphoDebt(provider, morphoAddress, marketId, wallet) {
  const morpho = new Contract(morphoAddress, ["function debtOf(bytes32 id, address user) view returns (uint256)"], provider);
  return BigInt(await morpho.debtOf(marketId, wallet));
}

/** Debt assets owed by a borrower on a real Morpho market (shares -> assets, rounded up). */
export async function readMorphoBorrowAssets(provider, morphoAddress, marketId, wallet) {
  const morpho = new Contract(morphoAddress, MORPHO_ABI, provider);
  const position = await morpho.position(marketId, wallet);
  const borrowShares = BigInt(position[1]);
  if (borrowShares === 0n) return 0n;
  const market = await morpho.market(marketId);
  const totalBorrowAssets = BigInt(market[2]);
  const totalBorrowShares = BigInt(market[3]);
  if (totalBorrowShares === 0n) return 0n;
  return morphoSharesToAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);
}

const AAVE_DATA_PROVIDER_ABI = [
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint256 stableRateLastUpdated, bool usageAsCollateralEnabled)",
];

/** Aave v3 variable debt balance of a user for one asset (real Aave data provider). */
export async function readAaveVariableDebt(provider, dataProvider, asset, user) {
  const dp = new Contract(dataProvider, AAVE_DATA_PROVIDER_ABI, provider);
  const data = await dp.getUserReserveData(asset, user);
  return BigInt(data[2]);
}

export async function readTokenInfo(provider, token, fallbackSymbol, fallbackDecimals = 18) {
  try {
    const erc20 = new Contract(token, ERC20_ABI, provider);
    const [symbol, decimals] = await Promise.all([erc20.symbol(), erc20.decimals()]);
    return { symbol: String(symbol), decimals: Number(decimals) };
  } catch {
    return { symbol: fallbackSymbol || "TOKEN", decimals: fallbackDecimals };
  }
}

// ---------------------------------------------------------------------------
// Reads for close-size and profit checks on the real Aave path.
// ---------------------------------------------------------------------------

const AAVE_RESERVE_ABI = [
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint256 stableRateLastUpdated, bool usageAsCollateralEnabled)",
  "function getReserveConfigurationData(address asset) view returns (uint256 decimals, uint256 ltv, uint256 liquidationThreshold, uint256 liquidationBonus, uint256 reserveFactor, bool usageAsCollateralEnabled, bool borrowingEnabled, bool stableBorrowRateEnabled, bool active, bool frozen)",
];

const AAVE_ACCOUNT_ABI = [
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
];

const AAVE_PRICE_ABI = ["function getAssetPrice(address asset) view returns (uint256)"];

const QUOTER_V2_ABI = [
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
];

// Close-factor constants. Aave v3.3 keeps these in a library, so most Pools do not
// expose them. Each one is read when the deployed Pool has a getter, and skipped
// otherwise (the risk module then uses the Aave v3.3 defaults).
const AAVE_OPTIONAL_LIMITS = [
  ["hfThreshold", "CLOSE_FACTOR_HF_THRESHOLD"],
  ["defaultCloseFactorBps", "DEFAULT_LIQUIDATION_CLOSE_FACTOR"],
  ["maxCloseFactorBps", "MAX_LIQUIDATION_CLOSE_FACTOR"],
  ["minBaseMaxCloseFactorThreshold", "MIN_BASE_MAX_CLOSE_FACTOR_THRESHOLD"],
  ["minLeftoverBase", "MIN_LEFTOVER_BASE"],
];

/** Collateral aToken balance and variable debt of a user in one Aave reserve. */
export async function readAaveReserveState(provider, dataProvider, asset, user) {
  const dp = new Contract(dataProvider, AAVE_RESERVE_ABI, provider);
  const data = await dp.getUserReserveData(asset, user);
  return { collateralBalance: BigInt(data[0]), variableDebt: BigInt(data[2]) };
}

/** Reserve decimals and liquidation bonus (in bps) from the Aave data provider. */
export async function readAaveReserveConfig(provider, dataProvider, asset) {
  const dp = new Contract(dataProvider, AAVE_RESERVE_ABI, provider);
  const data = await dp.getReserveConfigurationData(asset);
  return {
    decimals: Number(data[0]),
    ltv: BigInt(data[1]),
    liquidationThreshold: BigInt(data[2]),
    liquidationBonusBps: BigInt(data[3]),
  };
}

/** Asset price in the Aave base currency (USD, 8 decimals on Base Sepolia). */
export async function readAaveAssetPrice(provider, oracle, asset) {
  const c = new Contract(oracle, AAVE_PRICE_ABI, provider);
  return BigInt(await c.getAssetPrice(asset));
}

/** Account totals from the Aave Pool. */
export async function readAaveAccountData(provider, pool, user) {
  const c = new Contract(pool, AAVE_ACCOUNT_ABI, provider);
  const data = await c.getUserAccountData(user);
  return {
    totalCollateralBase: BigInt(data[0]),
    totalDebtBase: BigInt(data[1]),
    healthFactor: BigInt(data[5]),
  };
}

/**
 * Reads close-factor constants from the Aave Pool when it exposes them.
 * Returns an object with only the values found. Never throws.
 */
export async function readAaveCloseLimits(provider, pool) {
  const limits = {};
  for (const [key, fn] of AAVE_OPTIONAL_LIMITS) {
    try {
      const iface = new Interface([`function ${fn}() view returns (uint256)`]);
      const value = await provider.call({ to: pool, data: iface.encodeFunctionData(fn, []) });
      if (value && value !== "0x") {
        limits[key] = BigInt(iface.decodeFunctionResult(fn, value)[0]);
      }
    } catch {
      // This Aave version does not expose the getter. Use the v3.3 defaults.
    }
  }
  return limits;
}

/**
 * Live Uniswap v3 quote for an exact input swap (QuoterV2).
 * QuoterV2.quoteExactInputSingle is intentionally non-view (it reverts inside to
 * return the quote), so it is read with eth_call instead of a contract call.
 */
export async function quoteUniswapV3(provider, quoter, { tokenIn, tokenOut, amountIn, fee }) {
  const iface = new Interface(QUOTER_V2_ABI);
  const data = iface.encodeFunctionData("quoteExactInputSingle", [
    { tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n },
  ]);
  const result = await provider.call({ to: quoter, data });
  if (!result || result === "0x") throw new Error("QuoterV2 returned no data");
  return BigInt(iface.decodeFunctionResult("quoteExactInputSingle", result)[0]);
}

export { WAD };
