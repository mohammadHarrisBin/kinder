import { Contract, JsonRpcProvider, formatUnits } from "ethers";
import { loadChainConfigs, loadDeployments, loadOwnerConfig, rpcUrlFor } from "./config";
import type { RegistryEntry, RegistryEntryView } from "./types";
import { protocolLabel } from "./consent";

const AAVE_ABI = [
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
];

// The local MockLendingPool returns the same three values it needs: collateral value,
// debt value and health factor.
const MOCK_MARKET_ABI = [
  "function getUserAccountData(address user) view returns (uint256 collateralValueUsd, uint256 debtValueUsd, uint256 healthFactor)",
];

const MORPHO_ABI = [
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function idToMarketParams(bytes32 id) view returns (address loanToken, address collateralToken, address oracle, address iri, uint256 lltv)",
];

const ERC20_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

const ORACLE_ABI = ["function price() view returns (uint256)"];

const providers = new Map<string, JsonRpcProvider>();

function providerFor(chainId: number): JsonRpcProvider | null {
  const url = process.env.KINDER_RPC_OVERRIDE_LOCAL && chainId === 31337
    ? process.env.KINDER_RPC_OVERRIDE_LOCAL
    : (() => {
        const chain = loadChainConfigs()[String(chainId)];
        return chain ? rpcUrlFor(chain) : "";
      })();
  if (!url) return null;
  let provider = providers.get(url);
  if (!provider) {
    provider = new JsonRpcProvider(url, chainId, { staticNetwork: true, cacheTimeout: -1 });
    providers.set(url, provider);
  }
  return provider;
}

export interface HealthResult {
  healthFactor: string | null;
  healthNote: string | null;
  estimatedRefund: string | null;
  estimatedRefundSymbol: string | null;
}

async function readAaveV3(entry: RegistryEntry): Promise<HealthResult> {
  const provider = providerFor(entry.chainId);
  if (!provider) {
    return {
      healthFactor: null,
      healthNote: "RPC not configured on the server",
      estimatedRefund: null,
      estimatedRefundSymbol: null,
    };
  }
  let healthFactor: bigint;
  let debtValueUsd: bigint;
  try {
    const market = new Contract(entry.market, AAVE_ABI, provider);
    const data = await market.getUserAccountData(entry.wallet);
    healthFactor = BigInt(data[5]);
    debtValueUsd = BigInt(data[1]);
  } catch (err) {
    if (!err || (err as { code?: string }).code !== "BAD_DATA") throw err;
    const market = new Contract(entry.market, MOCK_MARKET_ABI, provider);
    const data = await market.getUserAccountData(entry.wallet);
    healthFactor = BigInt(data[2]);
    debtValueUsd = BigInt(data[1]);
  }

  // The refund estimate uses the mock market parameters and is only shown on the
  // local test chain, where those parameters apply.
  const owner = loadOwnerConfig();
  const chain = loadChainConfigs()[String(entry.chainId)];
  let estimatedRefund: string | null = null;
  if (chain && chain.local && debtValueUsd > 0n) {
    const BPS = 10_000n;
    const repayUsd = (debtValueUsd * BigInt(owner.mock.closeFactorBps)) / BPS;
    const seizedUsd = (repayUsd * BigInt(BPS + BigInt(owner.mock.liquidationBonusBps))) / BPS;
    const swapOutUsd = (seizedUsd * BigInt(BPS - BigInt(owner.mock.swapFeeBps))) / BPS;
    const owedUsd = (repayUsd * BigInt(BPS + BigInt(owner.mock.flashLoanFeeBps))) / BPS;
    if (swapOutUsd > owedUsd) {
      const profitUsd = swapOutUsd - owedUsd;
      const refundUsd = (profitUsd * BigInt(owner.refundShareBps)) / BPS;
      const debtPrice = BigInt(owner.mock.debtPriceUsd) * 10n ** 18n;
      estimatedRefund = ((refundUsd * 10n ** 18n) / debtPrice).toString();
    }
  }

  return {
    healthFactor: healthFactor.toString(),
    healthNote: null,
    estimatedRefund,
    estimatedRefundSymbol: chain?.local ? "mUSDC" : null,
  };
}

async function readMorpho(entry: RegistryEntry): Promise<HealthResult> {
  const provider = providerFor(entry.chainId);
  if (!provider) {
    return {
      healthFactor: null,
      healthNote: "RPC not configured on the server",
      estimatedRefund: null,
      estimatedRefundSymbol: null,
    };
  }
  if (!entry.marketId) {
    return { healthFactor: null, healthNote: "Market id missing", estimatedRefund: null, estimatedRefundSymbol: null };
  }
  const morpho = new Contract(entry.market, MORPHO_ABI, provider);
  const params = await morpho.idToMarketParams(entry.marketId);
  const position = await morpho.position(entry.marketId, entry.wallet);
  const borrowShares: bigint = position[1];
  const collateral: bigint = position[2];
  if (borrowShares === 0n) {
    return { healthFactor: (2n ** 256n - 1n).toString(), healthNote: "No debt", estimatedRefund: null, estimatedRefundSymbol: null };
  }
  // Market totals stored on Morpho. Interest since the last market update is not
  // accrued in a view call; Morpho accrues it on every write.
  const market = await morpho.market(entry.marketId);
  const totalBorrowAssets: bigint = market[2];
  const totalBorrowShares: bigint = market[3];
  if (totalBorrowShares === 0n) {
    return { healthFactor: null, healthNote: "Market has no borrowers", estimatedRefund: null, estimatedRefundSymbol: null };
  }
  const oracle = new Contract(params[2], ORACLE_ABI, provider);
  const [price] = await Promise.all([
    oracle.price(),
  ]);
  // Morpho shares -> assets, rounded up (virtual shares: 1e6 shares, 1 asset).
  const numerator = borrowShares * (totalBorrowAssets + 1n);
  const denominator = totalBorrowShares + 1_000_000n;
  const borrowAssets = (numerator + denominator - 1n) / denominator;
  if (borrowAssets === 0n) {
    return { healthFactor: (2n ** 256n - 1n).toString(), healthNote: "No debt", estimatedRefund: null, estimatedRefundSymbol: null };
  }
  // Morpho oracle price is scaled by 1e36 (collateral raw units -> loan raw units).
  const priceScale = 10n ** 36n;
  const collateralValue = (collateral * price) / priceScale; // in loan asset units
  const lltv: bigint = params[4];
  const healthFactor = (collateralValue * lltv) / borrowAssets;
  return {
    healthFactor: healthFactor.toString(),
    healthNote: "Approximate: Morpho interest since the last market update is not included",
    estimatedRefund: null,
    estimatedRefundSymbol: null,
  };
}

export async function readHealth(entry: RegistryEntry): Promise<HealthResult> {
  try {
    if (entry.protocol === "aave-v3") return await readAaveV3(entry);
    return await readMorpho(entry);
  } catch (err) {
    const message = err instanceof Error ? err.message.split("\n")[0] : "Health check failed";
    return {
      healthFactor: null,
      healthNote: `Health check failed: ${message.slice(0, 120)}`,
      estimatedRefund: null,
      estimatedRefundSymbol: null,
    };
  }
}

export async function withHealth(entry: RegistryEntry): Promise<RegistryEntryView> {
  const owner = loadOwnerConfig();
  const chains = loadChainConfigs();
  const health = await readHealth(entry);
  const chain = chains[String(entry.chainId)];
  const deployment = loadDeployments()[String(entry.chainId)];
  const symbol = deployment?.debtSymbol ?? health.estimatedRefundSymbol ?? null;
  return {
    ...entry,
    chainName: chain?.name ?? `Chain ${entry.chainId}`,
    protocolLabel: protocolLabel(entry.protocol),
    healthFactor: health.healthFactor,
    healthNote: health.healthNote,
    estimatedRefund: health.estimatedRefund,
    estimatedRefundSymbol: health.estimatedRefund ? (symbol ?? health.estimatedRefundSymbol) : null,
  };
}

export { formatUnits };
