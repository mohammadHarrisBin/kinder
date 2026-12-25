import fs from "node:fs";
import path from "node:path";
import type { ChainInfo, DeploymentInfo, NetworkSettings, PublicConfig } from "./types";

const CONFIG_DIR = path.join(process.cwd(), "config");
const DEPLOYMENTS_DIR = path.join(process.cwd(), "deployments");

export interface OwnerConfigFile {
  projectName: string;
  ownerAddress: string;
  refundShareBps: number;
  maxRefundShareBps: number;
  minProfitWei: string;
  bot: {
    name: string;
    intervalMs: number;
    minProfitWei: string;
    paused: boolean;
    dryRun: boolean;
    maxPerTxWei: string;
    maxDailyVolumeWei: string;
  };
  mock: {
    liquidationBonusBps: number;
    closeFactorBps: number;
    ltvBps: number;
    liquidationThresholdBps: number;
    swapFeeBps: number;
    flashLoanFeeBps: number;
    collateralPriceUsd: string;
    debtPriceUsd: string;
  };
  networks: Record<string, NetworkSettings>;
}

export interface ChainConfigFile {
  chainId: number;
  name: string;
  shortName: string;
  local: boolean;
  testnet: boolean;
  fork?: boolean;
  explorerUrl: string;
  rpcEnv: string;
  defaultRpcUrl: string;
  aaveV3Pool: string;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function loadOwnerConfig(): OwnerConfigFile {
  return readJson<OwnerConfigFile>(path.join(CONFIG_DIR, "owner.config.json"));
}

export function loadChainConfigs(): Record<string, ChainConfigFile> {
  return readJson<Record<string, ChainConfigFile>>(path.join(CONFIG_DIR, "chains.json"));
}

export function loadDeployments(): Record<string, DeploymentInfo> {
  const result: Record<string, DeploymentInfo> = {};
  if (!fs.existsSync(DEPLOYMENTS_DIR)) return result;
  for (const name of fs.readdirSync(DEPLOYMENTS_DIR)) {
    if (!name.endsWith(".json")) continue;
    try {
      const data = readJson<DeploymentInfo>(path.join(DEPLOYMENTS_DIR, name));
      if (data && typeof data.chainId === "number" && data.liquidator) {
        result[String(data.chainId)] = data;
      }
    } catch {
      // Skip a broken deployment file.
    }
  }
  return result;
}

/** Server-side RPC URL for a chain. Never sent to the browser. */
export function rpcUrlFor(chain: ChainConfigFile): string {
  return process.env[chain.rpcEnv] || chain.defaultRpcUrl || "";
}

export function chainInfo(chain: ChainConfigFile, deployments: Record<string, DeploymentInfo>): ChainInfo {
  return {
    chainId: chain.chainId,
    name: chain.name,
    shortName: chain.shortName,
    local: chain.local,
    testnet: Boolean(chain.testnet),
    fork: Boolean(chain.fork),
    explorerUrl: chain.explorerUrl,
    rpcUrl: chain.local && deployments[String(chain.chainId)] ? "/api/rpc/local" : null,
    aaveV3Pool: chain.aaveV3Pool,
  };
}

export function getPublicConfig(): PublicConfig {
  const owner = loadOwnerConfig();
  const chains = loadChainConfigs();
  const deployments = loadDeployments();
  return {
    projectName: owner.projectName,
    refundShareBps: owner.refundShareBps,
    maxRefundShareBps: owner.maxRefundShareBps,
    mock: {
      liquidationBonusBps: owner.mock.liquidationBonusBps,
      closeFactorBps: owner.mock.closeFactorBps,
      swapFeeBps: owner.mock.swapFeeBps,
      flashLoanFeeBps: owner.mock.flashLoanFeeBps,
      collateralPriceUsd: owner.mock.collateralPriceUsd,
      debtPriceUsd: owner.mock.debtPriceUsd,
    },
    // Local chain first, then testnets, then mainnets.
    chains: Object.values(chains)
      .sort(
        (a, b) =>
          Number(b.local) - Number(a.local) ||
          Number(b.testnet) - Number(a.testnet) ||
          a.chainId - b.chainId,
      )
      .map((c) => chainInfo(c, deployments)),
    deployments,
    networks: owner.networks ?? {},
  };
}
