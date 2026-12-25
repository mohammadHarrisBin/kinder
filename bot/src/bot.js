import fs from "node:fs";
import path from "node:path";
import { AbiCoder, Contract, Interface, JsonRpcProvider, NonceManager, Wallet, isAddress, keccak256 } from "ethers";
import {
  quoteUniswapV3,
  readAaveAccountData,
  readAaveAssetPrice,
  readAaveCloseLimits,
  readAaveReserveConfig,
  readAaveReserveState,
  readDebtAmount,
  readHealthFactor,
  readMockMorphoDebt,
  readMorphoBorrowAssets,
  readTokenInfo,
} from "./adapters.js";
import { chooseAaveClose, evaluateProfit, gasCostInDebtUnits } from "./risk.js";

const WETH_ADDRESS = "0x4200000000000000000000000000000000000006";

const ROOT = process.cwd();
const CONFIG_DIR = path.join(ROOT, "config");
const DEPLOYMENTS_DIR = path.join(ROOT, "deployments");

export const LIQUIDATOR_ABI = [
  "function liquidate((address,address,address,address,uint256,uint256,address,uint256))",
  "function refundShareBps() view returns (uint16)",
  "function owner() view returns (address)",
  "event LiquidationExecuted(address indexed borrower, address indexed keeper, address indexed market, address collateralAsset, address debtAsset, uint256 debtRepaid, uint256 collateralSeized, uint256 profit, uint256 refund, uint256 ownerFee)",
];

const liquidatorInterface = new Interface(LIQUIDATOR_ABI);
const LOCAL_DEFAULT_SECRET = "kinder-local-dev-secret";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;

// Positions liquidated by this process. Together with the saved receipts this keeps
// the bot from liquidating the same position twice in a row.
const recentLiquidations = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/** Pacing and retry settings for RPC and API reads. Overridable from the environment. */
export function rpcTuning() {
  return {
    delayMs: Number(process.env.RPC_CALL_DELAY_MS ?? 120),
    attempts: Number(process.env.RPC_RETRIES ?? 4),
    baseDelayMs: Number(process.env.RPC_RETRY_BASE_MS ?? 800),
  };
}

/**
 * Runs one read-only call with a small gap between calls and retries with backoff.
 * Public RPCs (like https://sepolia.base.org) are rate limited and fail from time to
 * time. Writes are never passed through this helper: a retried send could race with
 * the first one. The recheck before sending keeps the write path safe instead.
 */
export async function withRetry(label, fn, options = {}) {
  const tuning = rpcTuning();
  const attempts = Math.max(1, options.attempts ?? tuning.attempts);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? tuning.baseDelayMs);
  const delayMs = Math.max(0, options.delayMs ?? tuning.delayMs);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (delayMs > 0) await sleep(delayMs);
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (err && err.noRetry) throw err;
      if (attempt === attempts) break;
      const waitMs = baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 150);
      logLine(
        "WARN",
        `step=retry label=${label} attempt=${attempt}/${attempts} waitMs=${waitMs} error=${errorText(err).slice(0, 160)}`,
      );
      await sleep(waitMs);
    }
  }
  throw lastError;
}

/** A missing or invalid value in the config or a deployment file. The bot refuses to run. */
export class ConfigError extends Error {
  constructor(problems) {
    const list = Array.isArray(problems) ? problems : [problems];
    super(`Kinder bot config is not valid:\n  - ${list.join("\n  - ")}`);
    this.name = "ConfigError";
    this.problems = list;
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function loadConfig() {
  const problems = [];
  const configFile = path.join(CONFIG_DIR, "owner.config.json");
  const chainsFile = path.join(CONFIG_DIR, "chains.json");
  let owner;
  let chains;
  try {
    owner = readJson(configFile);
  } catch (err) {
    problems.push(`config/owner.config.json is missing or unreadable (${err instanceof Error ? err.message : String(err)})`);
  }
  try {
    chains = readJson(chainsFile);
  } catch (err) {
    problems.push(`config/chains.json is missing or unreadable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (problems.length) throw new ConfigError(problems);
  return { owner, chains };
}

export function loadDeployment(file) {
  const target = file || path.join(DEPLOYMENTS_DIR, "local.json");
  if (!fs.existsSync(target)) return null;
  try {
    return readJson(target);
  } catch {
    return null;
  }
}

/** Loads the deployment file for a chain id (local.json, base-sepolia.json, ...). */
export function loadDeploymentForChain(chainId) {
  if (!fs.existsSync(DEPLOYMENTS_DIR)) return null;
  for (const name of fs.readdirSync(DEPLOYMENTS_DIR)) {
    if (!name.endsWith(".json")) continue;
    try {
      const data = readJson(path.join(DEPLOYMENTS_DIR, name));
      if (Number(data.chainId) === Number(chainId)) return data;
    } catch {
      // A broken file is reported by validateDeploymentFile during the startup check.
    }
  }
  return null;
}

/** Plain log line with a timestamp and a level. */
export function logLine(level, message) {
  const stamp = new Date().toISOString();
  const line = `${stamp} [${level}] ${message}`;
  if (level === "ERROR" || level === "WARN") console.error(line);
  else console.log(line);
  return line;
}

function isLocalUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url);
}

/** Bot secret: env first. Local dev uses a fixed local-only default. */
export function resolveBotSecret(registryUrl) {
  if (process.env.KINDER_BOT_SECRET) return process.env.KINDER_BOT_SECRET;
  if (isLocalUrl(registryUrl)) return LOCAL_DEFAULT_SECRET;
  return "";
}

async function fetchJson(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    throw new Error(`Request failed ${url}: ${errorText(err)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const error = new Error(`Request failed ${res.status} ${url}: ${text.slice(0, 200)}`);
    error.status = res.status;
    // A clear client error (bad body, wrong secret) will not fix itself on a retry.
    if ([400, 401, 403, 404, 422].includes(res.status)) error.noRetry = true;
    throw error;
  }
  return res.json();
}

/** Posts a heartbeat to the registry API (authenticated). Never throws. */
export async function sendHeartbeat(options = {}) {
  const registryUrl = (options.registryUrl || process.env.REGISTRY_URL || "http://localhost:3000").replace(/\/$/, "");
  const secret = options.botSecret ?? resolveBotSecret(registryUrl);
  const { owner } = loadConfig();
  const payload = {
    botName: options.botName || owner.bot?.name || "kinder-bot",
    chainId: options.chainId ?? null,
    status: options.status || "alive",
    detail: options.detail || "",
  };
  try {
    await withRetry(
      "heartbeat",
      () =>
        fetchJson(`${registryUrl}/api/bot/heartbeat`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-kinder-bot-secret": secret },
          body: JSON.stringify(payload),
        }),
      { attempts: 2, baseDelayMs: 500, delayMs: 0 },
    );
    logLine("INFO", `step=heartbeat status=${payload.status} chain=${payload.chainId ?? "-"} detail=${payload.detail || "-"}`);
    return true;
  } catch (err) {
    logLine("WARN", `step=heartbeat status=failed error=${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Config and deployment validation. The bot refuses to run on missing values.
// ---------------------------------------------------------------------------

const isDigits = (value) => typeof value === "string" && /^\d+$/.test(value);
const isPositiveDigits = (value) => isDigits(value) && BigInt(value) > 0n;

/** Returns a list of problems in config/owner.config.json. Empty list = valid. */
export function validateOwnerConfig(owner) {
  const problems = [];
  if (!owner || typeof owner !== "object") return ["config/owner.config.json has no object"];
  if (typeof owner.projectName !== "string" || !owner.projectName.trim()) problems.push("projectName is missing");
  if (!Number.isInteger(owner.refundShareBps)) problems.push("refundShareBps is missing or not a number");

  const bot = owner.bot;
  if (!bot || typeof bot !== "object") {
    problems.push("bot section is missing");
  } else {
    if (typeof bot.name !== "string" || !bot.name.trim()) problems.push("bot.name is missing");
    if (!Number.isFinite(bot.intervalMs) || bot.intervalMs <= 0) problems.push("bot.intervalMs is missing or not a positive number");
    if (!isDigits(bot.minProfitWei)) problems.push("bot.minProfitWei is missing or not a whole number string");
    if (typeof bot.paused !== "boolean") problems.push("bot.paused is missing (true or false)");
    if (typeof bot.dryRun !== "boolean") problems.push("bot.dryRun is missing (true or false)");
    if (!isPositiveDigits(bot.maxPerTxWei)) problems.push("bot.maxPerTxWei is missing or not a positive whole number string");
    if (!isPositiveDigits(bot.maxDailyVolumeWei)) problems.push("bot.maxDailyVolumeWei is missing or not a positive whole number string");
    if (!isDigits(bot.minNetProfitWei)) {
      problems.push("bot.minNetProfitWei is missing or not a whole number string (0 or more)");
    }
    if (!Number.isFinite(bot.cooldownMs) || bot.cooldownMs < 0) {
      problems.push("bot.cooldownMs is missing or not a number (0 or more)");
    }
    if (isPositiveDigits(bot.maxPerTxWei) && isPositiveDigits(bot.maxDailyVolumeWei)) {
      if (BigInt(bot.maxPerTxWei) > BigInt(bot.maxDailyVolumeWei)) {
        problems.push("bot.maxPerTxWei is bigger than bot.maxDailyVolumeWei");
      }
    }
  }

  const mock = owner.mock;
  if (!mock || typeof mock !== "object") {
    problems.push("mock section is missing (needed for the local test chain)");
  } else {
    for (const key of ["liquidationBonusBps", "closeFactorBps", "ltvBps", "liquidationThresholdBps", "swapFeeBps", "flashLoanFeeBps"]) {
      if (!Number.isFinite(mock[key])) problems.push(`mock.${key} is missing or not a number`);
    }
    for (const key of ["collateralPriceUsd", "debtPriceUsd"]) {
      if (typeof mock[key] !== "string" || !mock[key] || Number.isNaN(Number(mock[key]))) {
        problems.push(`mock.${key} is missing or not a number string`);
      }
    }
  }

  const networks = owner.networks;
  if (!networks || typeof networks !== "object") {
    problems.push("networks section is missing");
  } else {
    for (const [chainId, net] of Object.entries(networks)) {
      const at = `networks["${chainId}"]`;
      if (!net || typeof net !== "object") {
        problems.push(`${at} is not an object`);
        continue;
      }
      if (!net.name) problems.push(`${at}.name is missing`);
      if (!net.uniswapV3Router) problems.push(`${at}.uniswapV3Router is missing`);
      if (!net.uniswapV3Quoter) problems.push(`${at}.uniswapV3Quoter is missing`);
      for (const key of ["swapFeeTier", "maxSlippageBps", "closeFactorBps", "flashLoanFeeBps"]) {
        if (!Number.isFinite(net[key])) problems.push(`${at}.${key} is missing or not a number`);
      }
      if (typeof net.useATokenPath !== "boolean") problems.push(`${at}.useATokenPath is missing (true or false)`);
    }
  }
  return problems;
}

/** Returns a list of problems in one deployment file. Empty list = valid. */
export function validateDeploymentFile(deployment) {
  const problems = [];
  if (!deployment || typeof deployment !== "object") return ["deployment file has no object"];
  if (!Number.isFinite(Number(deployment.chainId))) problems.push("chainId is missing");
  const address = (value) => typeof value === "string" && isAddress(value);
  const local = Number(deployment.chainId) === 31337 || deployment.network === "localhost";

  if (!address(deployment.liquidator)) problems.push("liquidator address is missing or invalid");
  if (!address(deployment.flashLender)) problems.push("flashLender address is missing or invalid");

  if (local) {
    for (const key of ["market", "router", "collateralToken", "debtToken"]) {
      if (!address(deployment[key])) problems.push(`${key} address is missing or invalid`);
    }
    if (deployment.morpho !== undefined && !address(deployment.morpho)) problems.push("morpho address is invalid");
    if (deployment.morphoAdapter !== undefined && !address(deployment.morphoAdapter)) problems.push("morphoAdapter address is invalid");
  } else {
    if (!address(deployment.uniswapAdapter)) problems.push("uniswapAdapter address is missing or invalid");
    if (!address(deployment.aaveAdapter) && !address(deployment.morphoAdapter)) {
      problems.push("aaveAdapter or morphoAdapter address is required");
    }
    if (deployment.aaveAdapter !== undefined && !address(deployment.aaveAdapter)) problems.push("aaveAdapter address is invalid");
    if (deployment.morphoAdapter !== undefined && !address(deployment.morphoAdapter)) problems.push("morphoAdapter address is invalid");
    if (deployment.morpho !== undefined && !address(deployment.morpho)) problems.push("morpho address is invalid");
    if (deployment.aaveAdapter) {
      if (!address(deployment.market)) problems.push("market (Aave v3 Pool) address is missing or invalid");
      if (!address(deployment.router)) problems.push("router address is missing or invalid");
    }
  }
  return problems;
}

/**
 * Loads and validates every deployment file in deployments/. Throws ConfigError if
 * any file has a missing or invalid value. A missing file is not an error: chains
 * with no deployment file are monitored only.
 */
export function loadAndValidateDeployments() {
  const problems = [];
  const deployments = [];
  if (!fs.existsSync(DEPLOYMENTS_DIR)) return { deployments, problems };
  for (const name of fs.readdirSync(DEPLOYMENTS_DIR)) {
    if (!name.endsWith(".json")) continue;
    let data;
    try {
      data = readJson(path.join(DEPLOYMENTS_DIR, name));
    } catch (err) {
      problems.push(`deployments/${name} is not valid JSON (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    for (const problem of validateDeploymentFile(data)) problems.push(`deployments/${name}: ${problem}`);
    deployments.push({ name, data });
  }
  return { deployments, problems };
}

/** Throws ConfigError when the owner config or any deployment file has a missing value. */
export function assertRunnableConfig() {
  const { owner } = loadConfig();
  const problems = validateOwnerConfig(owner);
  const { problems: deploymentProblems } = loadAndValidateDeployments();
  problems.push(...deploymentProblems);
  if (problems.length) throw new ConfigError(problems);
  return owner;
}

export function envFlag(name) {
  const value = String(process.env[name] ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/**
 * Safety switches for one run.
 * - paused: no health checks and no transactions.
 * - dryRun: check and log what the bot would do, send no transaction.
 * - maxPerTxWei: largest debtToCover for a single liquidation, in debt asset units.
 * - maxDailyVolumeWei: largest total debt repaid per rolling 24 hours, per chain and
 *   debt asset, counted from the saved receipts.
 * Env flags KINDER_BOT_PAUSED and KINDER_BOT_DRY_RUN can only turn a safety switch on.
 */
export function resolveSafety(owner, overrides = {}) {
  const raw = { ...owner.bot, ...overrides };
  return {
    paused: Boolean(owner.bot.paused) || envFlag("KINDER_BOT_PAUSED") || Boolean(overrides.paused),
    dryRun: Boolean(owner.bot.dryRun) || envFlag("KINDER_BOT_DRY_RUN") || Boolean(overrides.dryRun),
    maxPerTx: BigInt(raw.maxPerTxWei),
    maxDailyVolume: BigInt(raw.maxDailyVolumeWei),
  };
}

// ---------------------------------------------------------------------------
// Liquidation planning
// ---------------------------------------------------------------------------

function morphoMarketIdFromParams(params) {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ["address", "address", "address", "address", "uint256"],
      [params.loanToken, params.collateralToken, params.oracle, params.irm, params.lltv],
    ),
  );
}

/**
 * Minimum profit guard for the real Aave path. Quotes the swap on Uniswap v3,
 * subtracts the flash loan fee and the estimated gas cost (in debt asset units),
 * and compares the net profit with bot.minNetProfitWei. Returns `{ skip }` when the
 * trade would make no money after gas, or when the check cannot run.
 */
async function checkAaveProfit(
  provider,
  { entry, network, deployment, ownerConfig, botKey, request, close, premium, debtDecimals, debtPrice },
) {
  const minNetProfit = BigInt(ownerConfig.bot?.minNetProfitWei ?? "0");
  try {
    const swapOut = await withRetry(`quote:${entry.wallet}`, () =>
      quoteUniswapV3(provider, network.uniswapV3Quoter, {
        tokenIn: entry.collateralAsset,
        tokenOut: entry.debtAsset,
        amountIn: close.expectedCollateralSeized,
        fee: network.swapFeeTier,
      }),
    );
    let gasUnits = 1_200_000n;
    try {
      const data = new Interface(LIQUIDATOR_ABI).encodeFunctionData("liquidate", [request]);
      const tx = { to: deployment.liquidator, data };
      if (botKey) tx.from = new Wallet(botKey).address;
      gasUnits = (BigInt(await provider.estimateGas(tx)) * 120n) / 100n; // 20% safety margin
    } catch {
      // Keep the conservative default estimate.
    }
    const feeData = await provider.getFeeData();
    const feePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
    const gasToken = network.weth || WETH_ADDRESS;
    const gasTokenPrice = await readAaveAssetPrice(provider, network.aaveOracle, gasToken);
    const gasCostDebt = gasCostInDebtUnits({
      gasUnits,
      feePerGasWei: feePerGas,
      gasTokenPrice,
      debtPrice,
      debtDecimals,
    });
    const result = evaluateProfit({
      swapOut,
      repaid: close.expectedRepaid,
      premium,
      gasCostDebt,
      minNetProfit,
    });
    if (!result.ok) {
      return {
        skip: "min-profit",
        detail: `reason=${result.reason} swapOut=${swapOut} repaid=${close.expectedRepaid} premium=${premium} gasCost=${gasCostDebt} netProfit=${result.netProfit} minNetProfit=${minNetProfit} gasUnits=${gasUnits}`,
      };
    }
    return {
      netProfit: result.netProfit,
      profitBeforeGas: result.profitBeforeGas,
      swapOut,
      gasCostDebt,
    };
  } catch (err) {
    return { skip: "profit-check-failed", detail: errorText(err).slice(0, 180) };
  }
}

/**
 * Builds the liquidation request for one entry.
 * - Local chain: mock market and mock router from deployments/local.json.
 * - Real networks: Aave adapter or Morpho adapter plus the Uniswap v3 swap adapter.
 *   Aave: close size from Aave v3.3 close-factor and dust rules; profit guard after gas.
 *   Morpho: debt to cover from the Morpho position (borrow shares -> assets).
 */
async function buildLiquidation(provider, entry, chain, deployment, ownerConfig, minProfit, healthFactor, botKey) {
  const network = ownerConfig.networks?.[String(entry.chainId)];
  const flashFeeBps = BigInt(chain.local ? ownerConfig.mock.flashLoanFeeBps : network?.flashLoanFeeBps ?? 5);
  const baseCloseFactorBps = BigInt(chain.local ? ownerConfig.mock.closeFactorBps : network?.closeFactorBps ?? 5000);

  if (chain.local) {
    let debt;
    let market;
    let closeFactorBps = baseCloseFactorBps;
    if (entry.protocol === "morpho") {
      if (!deployment.morpho || !deployment.morphoAdapter) {
        throw new Error("Local deployment has no Morpho stack. Run `npm run deploy:local` on a fresh chain.");
      }
      if (!entry.marketId) throw new Error("Morpho entry has no marketId");
      debt = await readMockMorphoDebt(provider, deployment.morpho, entry.marketId, entry.wallet);
      market = deployment.morphoAdapter;
    } else {
      debt = await readDebtAmount(provider, entry);
      if (debt === null) throw new Error("Mock market does not expose debt(borrower)");
      market = entry.market;
    }
    const debtToCover = (debt * closeFactorBps) / 10_000n;
    if (debtToCover === 0n) throw new Error("Borrower has no debt to cover");
    const premium = (debtToCover * flashFeeBps) / 10_000n;
    return {
      mode: entry.protocol === "morpho" ? "local-morpho-mock" : "local-mock",
      request: [
        entry.wallet,
        market,
        entry.collateralAsset,
        entry.debtAsset,
        debtToCover,
        minProfit,
        deployment.router,
        debtToCover + premium + minProfit,
      ],
    };
  }

  if (!network) throw new Error(`No network settings in config for chain ${entry.chainId}`);
  if (!deployment.uniswapAdapter) throw new Error(`Deployment for chain ${entry.chainId} has no uniswapAdapter`);

  if (entry.protocol === "aave-v3") {
    if (!network.aaveDataProvider) throw new Error(`No Aave settings in config for chain ${entry.chainId}`);
    if (!deployment.aaveAdapter) throw new Error(`Deployment for chain ${entry.chainId} has no aaveAdapter`);
    if (entry.market.toLowerCase() !== network.aaveV3Pool.toLowerCase()) {
      throw new Error("Registered market is not the configured Aave v3 Pool");
    }
    if (!network.aaveOracle) throw new Error(`No Aave oracle in config for chain ${entry.chainId}`);

    const [debtState, collateralState, debtConfig, collateralConfig, account, aaveLimits] = await Promise.all([
      readAaveReserveState(provider, network.aaveDataProvider, entry.debtAsset, entry.wallet),
      readAaveReserveState(provider, network.aaveDataProvider, entry.collateralAsset, entry.wallet),
      readAaveReserveConfig(provider, network.aaveDataProvider, entry.debtAsset),
      readAaveReserveConfig(provider, network.aaveDataProvider, entry.collateralAsset),
      readAaveAccountData(provider, network.aaveV3Pool, entry.wallet),
      readAaveCloseLimits(provider, network.aaveV3Pool),
    ]);
    const variableDebt = debtState.variableDebt;
    if (variableDebt === 0n) throw new Error("Borrower has no variable debt to cover");

    const [debtPrice, collateralPrice] = await Promise.all([
      readAaveAssetPrice(provider, network.aaveOracle, entry.debtAsset),
      readAaveAssetPrice(provider, network.aaveOracle, entry.collateralAsset),
    ]);
    // Close size Aave v3.3 will accept: 100% when the reserve debt or collateral is
    // under $2,000 or HF <= 0.95, else the default close factor capped to a dust-safe
    // amount. Values read from the Pool override the v3.3 defaults when available.
    const close = chooseAaveClose({
      variableDebt,
      debtPrice,
      debtDecimals: debtConfig.decimals,
      totalDebtBase: account.totalDebtBase,
      collateralBalance: collateralState.collateralBalance,
      collateralPrice,
      collateralDecimals: collateralConfig.decimals,
      liquidationBonusBps: collateralConfig.liquidationBonusBps,
      healthFactor,
      limits: {
        ...aaveLimits,
        defaultCloseFactorBps: aaveLimits.defaultCloseFactorBps ?? BigInt(network.closeFactorBps ?? 5000),
      },
    });
    if (close.skip) {
      return {
        skip: close.skip,
        detail: `closeFactorBps=${close.closeFactorBps ?? "-"} debtBase=${close.debtReserveBase ?? "-"} collateralBase=${close.collateralReserveBase ?? "-"}`,
      };
    }

    const debtToCover = close.debtToCover;
    // Aave v3 rounds the flash loan premium up. Match it so minSwapOutput covers the
    // exact amount the liquidator must repay (a floor below `owed` reverts).
    const premium = (debtToCover * flashFeeBps + 9999n) / 10_000n;
    const request = [
      entry.wallet,
      deployment.aaveAdapter,
      entry.collateralAsset,
      entry.debtAsset,
      debtToCover,
      minProfit,
      deployment.uniswapAdapter,
      debtToCover + premium + minProfit,
    ];

    const guard = await checkAaveProfit(provider, {
      entry,
      network,
      deployment,
      ownerConfig,
      botKey,
      request,
      close,
      premium,
      debtDecimals: debtConfig.decimals,
      debtPrice,
    });
    if (guard.skip) {
      return { skip: guard.skip, detail: guard.detail, closeFactorBps: close.closeFactorBps, fullClose: close.fullClose };
    }
    return {
      mode: "aave-v3",
      request,
      closeFactorBps: close.closeFactorBps,
      fullClose: close.fullClose,
      netProfit: guard.netProfit,
      expectedProfit: guard.profitBeforeGas,
    };
  }

  if (entry.protocol === "morpho") {
    if (!network.morpho || !deployment.morphoAdapter) {
      throw new Error(`Morpho is not configured for chain ${entry.chainId} (network.morpho and deployment.morphoAdapter are required)`);
    }
    if (!entry.marketId) throw new Error("Morpho entry has no marketId");
    const params = deployment.morphoMarket || network.morphoMarket || {};
    const morphoAddress = deployment.morpho || network.morpho;
    const marketId = deployment.morphoMarketId || morphoMarketIdFromParams(params);
    if (params.loanToken && entry.debtAsset.toLowerCase() !== params.loanToken.toLowerCase()) {
      throw new Error("Registered debt asset is not the Morpho market loan token");
    }
    if (params.collateralToken && entry.collateralAsset.toLowerCase() !== params.collateralToken.toLowerCase()) {
      throw new Error("Registered collateral asset is not the Morpho market collateral token");
    }
    const borrowAssets = await readMorphoBorrowAssets(provider, morphoAddress, marketId, entry.wallet);
    const closeFactorBps = BigInt(network.morphoMarket?.closeFactorBps ?? baseCloseFactorBps);
    const debtToCover = (borrowAssets * closeFactorBps) / 10_000n;
    if (debtToCover === 0n) throw new Error("Borrower has no Morpho debt to cover");
    // Round the premium up, as real flash lenders do, so minSwapOutput covers `owed`.
    const premium = (debtToCover * flashFeeBps + 9999n) / 10_000n;
    return {
      mode: "morpho",
      request: [
        entry.wallet,
        deployment.morphoAdapter,
        entry.collateralAsset,
        entry.debtAsset,
        debtToCover,
        minProfit,
        deployment.uniswapAdapter,
        debtToCover + premium + minProfit,
      ],
    };
  }

  throw new Error(`${entry.protocol} execution is not enabled for chain ${entry.chainId}`);
}

/** Total debt repaid in the last 24 hours for one chain and debt asset, from receipts. */
async function dailyVolume(registryUrl, receipts, entry, now) {
  let sum = 0n;
  for (const r of receipts) {
    if (Number(r.chainId) !== Number(entry.chainId)) continue;
    if (String(r.debtAsset).toLowerCase() !== String(entry.debtAsset).toLowerCase()) continue;
    const at = Date.parse(r.createdAt);
    if (!Number.isFinite(at) || now - at >= DAY_MS || at > now + 60_000) continue;
    try {
      sum += BigInt(r.debtRepaid);
    } catch {
      // Ignore a malformed row.
    }
  }
  return sum;
}

/**
 * Time of the last saved receipt for this position. Matches on chain, borrower and
 * asset pair: a receipt stores the adapter in `market` (from the event), while a
 * registry entry stores the lending pool there.
 */
async function lastLiquidationAt(receipts, entry) {
  let latest = 0;
  for (const r of receipts) {
    if (Number(r.chainId) !== Number(entry.chainId)) continue;
    if (String(r.borrower).toLowerCase() !== String(entry.wallet).toLowerCase()) continue;
    if (String(r.debtAsset).toLowerCase() !== String(entry.debtAsset).toLowerCase()) continue;
    if (String(r.collateralAsset).toLowerCase() !== String(entry.collateralAsset).toLowerCase()) continue;
    const at = Date.parse(r.createdAt);
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest || null;
}

/**
 * One pass of the bot.
 * Reads the registry, checks each registered position, applies the safety switches,
 * liquidates unhealthy ones on chains with a deployment, and posts a receipt for each
 * refund. Throws ConfigError when the config or a deployment file is missing a value.
 */
export async function runOnce(options = {}) {
  const registryUrl = (options.registryUrl || process.env.REGISTRY_URL || "http://localhost:3000").replace(/\/$/, "");
  const localRpcUrl = options.rpcUrl || process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545";
  const botKey = options.botKey || process.env.BOT_PRIVATE_KEY || "";
  const botSecret = options.botSecret ?? resolveBotSecret(registryUrl);
  const log = options.log || logLine;

  // Refuse to run when the owner config or a deployment file is missing a value.
  const { owner, chains } = loadConfig();
  const problems = validateOwnerConfig(owner);
  const { deployments, problems: deploymentProblems } = loadAndValidateDeployments();
  problems.push(...deploymentProblems);
  if (problems.length) throw new ConfigError(problems);

  const safety = resolveSafety(owner, options.botConfig || {});
  const cooldownMs = Number.isFinite(owner.bot?.cooldownMs) ? Number(owner.bot.cooldownMs) : DEFAULT_COOLDOWN_MS;
  const now = options.now ? Number(options.now) : Date.now();

  log(
    "INFO",
    `step=config ok=true paused=${safety.paused} dryRun=${safety.dryRun} maxPerTx=${safety.maxPerTx.toString()} maxDailyVolume=${safety.maxDailyVolume.toString()} cooldownMs=${cooldownMs} rpcRetries=${rpcTuning().attempts}`,
  );
  log("INFO", `step=registry url=${registryUrl}`);
  const entries = await withRetry("registry", () => fetchJson(`${registryUrl}/api/registry`));
  log("INFO", `step=registry entries=${entries.length}`);
  const seenInPass = new Set();

  if (safety.paused) {
    log("WARN", "step=paused bot.paused is true or KINDER_BOT_PAUSED is set. No health checks and no liquidations.");
    return entries.map((entry) => ({ entry, status: "paused" }));
  }

  const results = [];
  const providers = new Map();
  let receipts = null;

  function deploymentFor(chainId) {
    if (options.deployment && Number(options.deployment.chainId) === Number(chainId)) return options.deployment;
    const found = deployments.find((d) => Number(d.data.chainId) === Number(chainId));
    return found ? found.data : loadDeploymentForChain(chainId);
  }

  async function getReceipts() {
    if (receipts === null) {
      const data = await withRetry("receipts", () => fetchJson(`${registryUrl}/api/receipts`));
      receipts = Array.isArray(data.receipts) ? data.receipts : [];
    }
    return receipts;
  }

  function providerFor(chainId) {
    if (providers.has(chainId)) return providers.get(chainId);
    const chain = chains[String(chainId)];
    let url = localRpcUrl;
    if (chain && !chain.local) {
      const envUrl = process.env[chain.rpcEnv] || "";
      if (!envUrl) throw new Error(`${chain.rpcEnv} is not set`);
      url = envUrl;
    }
    const provider = new JsonRpcProvider(url, Number(chainId), { staticNetwork: true, cacheTimeout: -1 });
    providers.set(chainId, provider);
    return provider;
  }

  for (const entry of entries) {
    const chain = chains[String(entry.chainId)];
    const label = `wallet=${entry.wallet} chain=${entry.chainId} protocol=${entry.protocol}`;
    const positionKey = `${entry.chainId}:${String(entry.wallet).toLowerCase()}:${String(entry.market).toLowerCase()}`;
    if (!chain) {
      log("WARN", `step=skip wallet=${entry.wallet} reason=unsupported-chain chain=${entry.chainId}`);
      results.push({ entry, status: "unsupported-chain" });
      continue;
    }
    if (seenInPass.has(positionKey)) {
      log("WARN", `step=skip ${label} reason=duplicate-entry`);
      continue;
    }
    seenInPass.add(positionKey);

    let provider;
    let healthFactor;
    try {
      provider = providerFor(entry.chainId);
      healthFactor = await withRetry(`health:${entry.wallet}`, () => readHealthFactor(provider, entry));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log("ERROR", `step=health ${label} ok=false error=${error}`);
      results.push({ entry, status: "error", error });
      continue;
    }

    if (healthFactor >= 10n ** 18n) {
      log("INFO", `step=health ${label} ok=true healthFactor=${healthFactor.toString()} status=healthy`);
      results.push({ entry, status: "healthy", healthFactor: healthFactor.toString() });
      continue;
    }

    log("INFO", `step=health ${label} ok=true healthFactor=${healthFactor.toString()} status=liquidatable`);

    const deployment = deploymentFor(entry.chainId);

    // Networks without a deployment are monitored only.
    if (!deployment) {
      log("INFO", `step=liquidate ${label} skipped=monitor-only`);
      results.push({ entry, status: "monitor-only", healthFactor: healthFactor.toString() });
      continue;
    }

    // Plan the liquidation (debt to cover, minimum swap output) before any cap or send.
    const minProfit = BigInt(owner.bot?.minProfitWei || "0");
    let plan;
    try {
      plan = await withRetry(`plan:${entry.wallet}`, () =>
        buildLiquidation(provider, entry, chain, deployment, owner, minProfit, healthFactor, botKey),
      );
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log("ERROR", `step=plan ${label} ok=false error=${error}`);
      results.push({ entry, status: "error", healthFactor: healthFactor.toString(), error });
      continue;
    }
    if (plan.skip) {
      log("WARN", `step=liquidate ${label} skipped=${plan.skip} ${plan.detail ?? ""}`.trim());
      results.push({ entry, status: "skipped", reason: plan.skip, healthFactor: healthFactor.toString() });
      continue;
    }
    const { mode, request, closeFactorBps } = plan;
    const debtToCover = request[4];
    const minSwapOutput = request[7];

    // Safety: per-transaction cap on the debt covered.
    if (debtToCover > safety.maxPerTx) {
      log(
        "WARN",
        `step=liquidate ${label} skipped=per-tx-cap debtToCover=${debtToCover.toString()} maxPerTx=${safety.maxPerTx.toString()}`,
      );
      results.push({ entry, status: "skipped-cap", reason: "per-tx-cap", healthFactor: healthFactor.toString(), debtToCover: debtToCover.toString() });
      continue;
    }

    // Safety: rolling 24 hour volume cap, counted from the saved receipts.
    let usedToday = 0n;
    try {
      usedToday = await dailyVolume(registryUrl, await getReceipts(), entry, now);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log("ERROR", `step=safety ${label} ok=false error=could not read receipts: ${error}`);
      results.push({ entry, status: "error", healthFactor: healthFactor.toString(), error });
      continue;
    }
    if (usedToday + debtToCover > safety.maxDailyVolume) {
      log(
        "WARN",
        `step=liquidate ${label} skipped=daily-cap usedToday=${usedToday.toString()} debtToCover=${debtToCover.toString()} maxDailyVolume=${safety.maxDailyVolume.toString()}`,
      );
      results.push({ entry, status: "skipped-cap", reason: "daily-cap", healthFactor: healthFactor.toString(), debtToCover: debtToCover.toString(), usedToday: usedToday.toString() });
      continue;
    }

    // Safety: do not liquidate the same position again right away. A partial
    // liquidation (50% close factor) can leave the health factor below 1.00. The
    // cooldown is checked against the saved receipts and this process memory, so a
    // restart does not reset it.
    let lastLiquidatedAt = recentLiquidations.get(positionKey) || 0;
    try {
      const fromReceipts = await lastLiquidationAt(await getReceipts(), entry);
      if (fromReceipts && fromReceipts > lastLiquidatedAt) lastLiquidatedAt = fromReceipts;
    } catch {
      // The daily cap above already read the receipts; keep the in-memory value.
    }
    if (lastLiquidatedAt && now - lastLiquidatedAt < cooldownMs) {
      log(
        "WARN",
        `step=liquidate ${label} skipped=cooldown lastLiquidation=${new Date(lastLiquidatedAt).toISOString()} cooldownMs=${cooldownMs}`,
      );
      results.push({ entry, status: "skipped-cooldown", healthFactor: healthFactor.toString() });
      continue;
    }

    // Safety: dry run. Plan and log, send nothing.
    if (safety.dryRun) {
      log(
        "INFO",
        `step=liquidate ${label} skipped=dry-run mode=${mode} closeFactorBps=${closeFactorBps ?? "-"} would debtToCover=${debtToCover.toString()} minProfit=${minProfit.toString()} minSwapOutput=${minSwapOutput.toString()} liquidator=${deployment.liquidator}`,
      );
      results.push({ entry, status: "would-liquidate", healthFactor: healthFactor.toString(), would: { mode, debtToCover: debtToCover.toString(), minSwapOutput: minSwapOutput.toString(), closeFactorBps: closeFactorBps ?? null } });
      continue;
    }

    if (!botKey) {
      log("ERROR", `step=liquidate ${label} skipped=no-bot-key. Set BOT_PRIVATE_KEY.`);
      results.push({ entry, status: "no-bot-key", healthFactor: healthFactor.toString() });
      continue;
    }
    if (!botSecret) {
      log("ERROR", `step=receipt ${label} skipped=no-bot-secret. Set KINDER_BOT_SECRET.`);
      results.push({ entry, status: "no-bot-secret", healthFactor: healthFactor.toString() });
      continue;
    }

    // Safety: final, fresh health read right before sending. Never send when the
    // position is healthy now, even if the first read said otherwise.
    let freshHealthFactor;
    try {
      freshHealthFactor = await withRetry(`recheck:${entry.wallet}`, () => readHealthFactor(provider, entry));
    } catch (err) {
      const error = errorText(err);
      log("ERROR", `step=recheck ${label} ok=false error=${error}`);
      results.push({ entry, status: "error", healthFactor: healthFactor.toString(), error });
      continue;
    }
    if (freshHealthFactor >= 10n ** 18n) {
      log("WARN", `step=liquidate ${label} skipped=healthy-on-recheck healthFactor=${freshHealthFactor.toString()}`);
      results.push({ entry, status: "healthy", healthFactor: freshHealthFactor.toString() });
      continue;
    }

    try {
      log(
        "INFO",
        `step=liquidate ${label} mode=${mode} closeFactorBps=${closeFactorBps ?? "-"} debtToCover=${debtToCover.toString()} minProfit=${minProfit.toString()} minSwapOutput=${minSwapOutput.toString()} liquidator=${deployment.liquidator}`,
      );

      const signer = new NonceManager(new Wallet(botKey, provider));
      const liquidator = new Contract(deployment.liquidator, LIQUIDATOR_ABI, signer);
      const tx = await liquidator.liquidate(request);
      log("INFO", `step=liquidate ${label} tx=${tx.hash} sent=true`);
      const txReceipt = await tx.wait();
      log("INFO", `step=liquidate ${label} tx=${txReceipt.hash} block=${txReceipt.blockNumber} status=mined gasUsed=${txReceipt.gasUsed ?? "-"}`);

      let event = null;
      let logIndex = -1;
      for (const logItem of txReceipt.logs) {
        if (logItem.address.toLowerCase() !== deployment.liquidator.toLowerCase()) continue;
        try {
          const parsed = liquidatorInterface.parseLog({ topics: logItem.topics, data: logItem.data });
          if (parsed && parsed.name === "LiquidationExecuted") {
            event = parsed.args;
            logIndex = logItem.index;
            break;
          }
        } catch {
          // Not our event.
        }
      }
      if (!event) throw new Error("LiquidationExecuted event not found in the transaction");

      const debtToken = await readTokenInfo(provider, entry.debtAsset, deployment.debtSymbol);
      const collateralToken = await readTokenInfo(provider, entry.collateralAsset, deployment.collateralSymbol);

      const receipt = {
        txHash: txReceipt.hash,
        logIndex,
        chainId: entry.chainId,
        blockNumber: txReceipt.blockNumber,
        borrower: event.borrower,
        keeper: event.keeper,
        protocol: entry.protocol,
        market: event.market,
        debtAsset: entry.debtAsset,
        debtSymbol: debtToken.symbol,
        debtDecimals: debtToken.decimals,
        collateralAsset: entry.collateralAsset,
        collateralSymbol: collateralToken.symbol,
        debtRepaid: event.debtRepaid.toString(),
        collateralSeized: event.collateralSeized.toString(),
        profit: event.profit.toString(),
        refund: event.refund.toString(),
        ownerFee: event.ownerFee.toString(),
      };

      await withRetry("receipt-post", () =>
        fetchJson(`${registryUrl}/api/receipts`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-kinder-bot-secret": botSecret },
          body: JSON.stringify(receipt),
        }),
      );
      recentLiquidations.set(positionKey, Date.now());
      let healthAfter = null;
      try {
        healthAfter = await withRetry(`health-after:${entry.wallet}`, () => readHealthFactor(provider, entry), { attempts: 2 });
      } catch {
        // The liquidation is done; a failed follow-up read must not hide the receipt.
      }
      log("INFO", `step=receipt ${label} tx=${receipt.txHash} refund=${receipt.refund} ownerFee=${receipt.ownerFee} profit=${receipt.profit} saved=true`);
      log(
        "INFO",
        `step=liquidate ${label} done tx=${receipt.txHash} block=${receipt.blockNumber} healthAfter=${healthAfter !== null ? healthAfter.toString() : "unknown"}`,
      );

      results.push({
        entry,
        status: "liquidated",
        mode,
        healthFactor: healthFactor.toString(),
        txHash: txReceipt.hash,
        receipt,
        debtToCover: debtToCover.toString(),
        minSwapOutput: minSwapOutput.toString(),
      });
    } catch (err) {
      const error = err instanceof Error ? (err.shortMessage || err.message) : String(err);
      log("ERROR", `step=liquidate ${label} ok=false error=${error}`);
      results.push({ entry, status: "error", healthFactor: healthFactor.toString(), error });
    }
  }

  return results;
}
