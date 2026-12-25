#!/usr/bin/env node
// End-to-end local demo on the Hardhat dev chain (Aave v3 mock path):
// 1. Borrower registers the position in the off-chain registry (signed consent).
// 2. Bot checks the position: healthy, no action.
// 3. Collateral price drops: the position becomes liquidatable.
// 4. Safety switches: dry run, pause, per-transaction cap, daily cap. No transaction.
// 5. Bot liquidates with a flash loan. Borrower gets the refund, owner gets the fee.
// 6. Receipt is saved to the site API; bot auth is checked.
// 7. The run is recorded to data/demo-run.json for the public /demo page.
//
// Requirements: `npm run node`, `npm run deploy:local`, and `npm run dev` are running.
import { Contract, JsonRpcProvider, NonceManager, Wallet, formatEther, parseEther } from "ethers";
import fs from "node:fs";
import path from "node:path";
import { resolveBotSecret, runOnce, sendHeartbeat } from "../bot/src/bot.js";
import { consentMessage } from "../bot/src/consent.js";
import { LOCAL_KEYS } from "./local-keys.mjs";

const ROOT = process.cwd();
const SITE = (process.env.REGISTRY_URL || "http://localhost:3000").replace(/\/$/, "");
const RPC = process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545";

const ownerConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "owner.config.json"), "utf8"));
const chains = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "chains.json"), "utf8"));
const deploymentFile = path.join(ROOT, "deployments", "local.json");
if (!fs.existsSync(deploymentFile)) {
  console.error("deployments/local.json not found. Run `npm run deploy:local` first.");
  process.exit(1);
}
const deployment = JSON.parse(fs.readFileSync(deploymentFile, "utf8"));

const POOL_ABI = [
  "function setPrices(uint256 collateralPriceUsd, uint256 debtPriceUsd)",
  "function getUserAccountData(address user) view returns (uint256, uint256, uint256)",
  "function debt(address) view returns (uint256)",
  "function collateral(address) view returns (uint256)",
];
const ROUTER_ABI = ["function setPrice(address token, uint256 priceUsd)"];
const ERC20_ABI = ["function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)"];

function fail(message) {
  console.error(`\nDEMO CHECK FAILED: ${message}`);
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

async function api(pathname, options) {
  const res = await fetch(`${SITE}${pathname}`, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

function line() {
  console.log("-".repeat(64));
}

function fixed(value, digits) {
  return Number(formatEther(value)).toFixed(digits);
}

function formatUsd(value) {
  return `$${Number(formatEther(value)).toFixed(2)}`;
}

// cacheTimeout -1: always read fresh state, never a cached RPC reply.
const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true, cacheTimeout: -1 });
const borrower = new Wallet(LOCAL_KEYS.borrower, provider);
const owner = new NonceManager(new Wallet(LOCAL_KEYS.owner, provider));
const pool = new Contract(deployment.market, POOL_ABI, owner);
const router = new Contract(deployment.router, ROUTER_ABI, owner);
const debtToken = new Contract(deployment.debtToken, ERC20_ABI, provider);
const debtSymbol = await debtToken.symbol();
const collateralSymbol = deployment.collateralSymbol;

// 0. Site API up?
const configRes = await api("/api/config");
assert(configRes.ok, `site API not reachable at ${SITE}. Start it with \`npm run dev\`.`);

line();
console.log("Kinder local demo (Aave v3 path)");
console.log(`Site: ${SITE}`);
console.log(`Chain: ${deployment.chainId} (local Hardhat)`);
console.log(`Liquidator: ${deployment.liquidator}`);
line();

// 1. Register the borrower position with a signed consent.
const healthyPrice = parseEther(ownerConfig.mock.collateralPriceUsd);
const healthyDebtPrice = parseEther(ownerConfig.mock.debtPriceUsd);
let [, debtBefore, healthBefore] = await pool.getUserAccountData(borrower.address);
assert(debtBefore > 0n, "Demo borrower has no debt. Run `npm run deploy:local` on a fresh chain.");
if (healthBefore < parseEther("1")) {
  await (await pool.setPrices(healthyPrice, healthyDebtPrice)).wait();
  await (await router.setPrice(deployment.collateralToken, healthyPrice)).wait();
  [, , healthBefore] = await pool.getUserAccountData(borrower.address);
}
assert(healthBefore >= parseEther("1"), `Demo borrower is unhealthy at the start price (health ${formatEther(healthBefore)}). Run \`npm run deploy:local\` on a fresh chain.`);

const consentText = consentMessage(ownerConfig.projectName, {
  wallet: borrower.address,
  chainId: deployment.chainId,
  chainName: chains[String(deployment.chainId)].name,
  protocol: "aave-v3",
  market: deployment.market,
  collateralAsset: deployment.collateralToken,
  debtAsset: deployment.debtToken,
  marketId: "",
  refundShareBps: ownerConfig.refundShareBps,
});
const signature = await borrower.signMessage(consentText);
const registerRes = await api("/api/registry", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    wallet: borrower.address,
    chainId: deployment.chainId,
    protocol: "aave-v3",
    market: deployment.market,
    collateralAsset: deployment.collateralToken,
    debtAsset: deployment.debtToken,
    signature,
  }),
});
assert(registerRes.ok, `register failed: ${JSON.stringify(registerRes.data)}`);
const entryId = registerRes.data.entry.id;
console.log(`1. Registered position ${entryId} for ${borrower.address}`);
console.log(`   Health factor now: ${fixed(healthBefore, 3)} (healthy)`);

// 2. Bot pass while healthy.
const healthyPass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment });
const mine = (results) => results.find((r) => r.entry.id === entryId);
assert(mine(healthyPass)?.status === "healthy", `expected status healthy, got ${JSON.stringify(mine(healthyPass))}`);
console.log("2. Bot checked the position: healthy, no action.");

// 3. Drop the collateral price so the health factor goes just below 1.00.
const collateralAmount = await pool.collateral(borrower.address);
const debtAmount = await pool.debt(borrower.address);
const thresholdBps = BigInt(ownerConfig.mock.liquidationThresholdBps);
const debtPrice = parseEther(ownerConfig.mock.debtPriceUsd);
const targetPrice =
  (parseEther("0.985") * 10000n * debtAmount * debtPrice) / (collateralAmount * thresholdBps * 10n ** 18n);
await (await pool.setPrices(targetPrice, debtPrice)).wait();
await (await router.setPrice(deployment.collateralToken, targetPrice)).wait();
const [, , healthAfterDrop] = await pool.getUserAccountData(borrower.address);
assert(healthAfterDrop < parseEther("1"), "position is not liquidatable after the price drop");
console.log(`3. Collateral price fell to ${formatUsd(targetPrice)}. Health factor: ${fixed(healthAfterDrop, 3)} (liquidatable)`);

// 4. Safety switches: each one must block the transaction and change nothing.
const closeFactorBps = BigInt(ownerConfig.mock.closeFactorBps);
const debtToCover = (debtAmount * closeFactorBps) / 10000n;
const blockBefore = await provider.getBlockNumber();
const borrowerBefore = await debtToken.balanceOf(borrower.address);

const dryPass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment, botConfig: { dryRun: true } });
assert(mine(dryPass)?.status === "would-liquidate", `expected would-liquidate, got ${JSON.stringify(mine(dryPass))}`);
const pausePass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment, botConfig: { paused: true } });
assert(mine(pausePass)?.status === "paused", `expected paused, got ${JSON.stringify(mine(pausePass))}`);
const perTxPass = await runOnce({
  registryUrl: SITE,
  rpcUrl: RPC,
  botKey: LOCAL_KEYS.owner,
  deployment,
  botConfig: { maxPerTxWei: (debtToCover - 1n).toString() },
});
const perTxResult = mine(perTxPass);
assert(perTxResult?.status === "skipped-cap" && perTxResult.reason === "per-tx-cap", `expected per-tx-cap skip, got ${JSON.stringify(perTxResult)}`);

const receiptsNow = await api("/api/receipts");
assert(receiptsNow.ok, "receipts API failed");
const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
let usedToday = 0n;
for (const r of receiptsNow.data.receipts) {
  if (Number(r.chainId) !== Number(deployment.chainId)) continue;
  if (String(r.debtAsset).toLowerCase() !== deployment.debtToken.toLowerCase()) continue;
  const at = Date.parse(r.createdAt);
  if (Number.isFinite(at) && at >= dayAgo) usedToday += BigInt(r.debtRepaid);
}
const dailyCap = usedToday + debtToCover - 1n;
const dailyPass = await runOnce({
  registryUrl: SITE,
  rpcUrl: RPC,
  botKey: LOCAL_KEYS.owner,
  deployment,
  botConfig: { maxDailyVolumeWei: dailyCap.toString() },
});
const dailyResult = mine(dailyPass);
assert(dailyResult?.status === "skipped-cap" && dailyResult.reason === "daily-cap", `expected daily-cap skip, got ${JSON.stringify(dailyResult)}`);

const blockAfter = await provider.getBlockNumber();
const borrowerAfterSafety = await debtToken.balanceOf(borrower.address);
assert(blockAfter === blockBefore, "a safety pass sent a transaction");
assert(borrowerAfterSafety === borrowerBefore, "a safety pass changed the borrower balance");
assert(mine(dryPass).would && BigInt(mine(dryPass).would.debtToCover) === debtToCover, "dry run did not plan the expected debt to cover");
console.log("4. Safety switches held with no transaction sent:");
console.log(`   - dry run: planned debtToCover=${formatEther(mine(dryPass).would.debtToCover)} ${debtSymbol}, minSwapOutput=${formatEther(mine(dryPass).would.minSwapOutput)} ${debtSymbol}, sent nothing`);
console.log(`   - paused: no health checks and no liquidations`);
console.log(`   - per-transaction cap: skipped (debtToCover ${formatEther(debtToCover)} > cap ${formatEther(debtToCover - 1n)})`);
console.log(`   - daily volume cap: skipped (used today ${formatEther(usedToday)} + ${formatEther(debtToCover)} > cap ${formatEther(dailyCap)})`);

// 5. Bot pass: liquidate and refund.
const ownerBefore = await debtToken.balanceOf(deployment.owner);
const liquidatorBefore = await debtToken.balanceOf(deployment.liquidator);
const lenderBefore = await debtToken.balanceOf(deployment.flashLender);

const pass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment });
const result = mine(pass);
assert(result?.status === "liquidated", `expected liquidated, got ${JSON.stringify(result)}`);
const receipt = result.receipt;

const borrowerAfter = await debtToken.balanceOf(borrower.address);
const ownerAfter = await debtToken.balanceOf(deployment.owner);
const liquidatorAfter = await debtToken.balanceOf(deployment.liquidator);
const lenderAfter = await debtToken.balanceOf(deployment.flashLender);
const premium = lenderAfter - lenderBefore;

line();
console.log("5. Bot liquidated the position in one transaction.");
console.log(`   Tx hash:        ${receipt.txHash}`);
console.log(`   Block:          ${receipt.blockNumber}`);
console.log(`   Debt repaid:    ${formatEther(receipt.debtRepaid)} ${debtSymbol}`);
console.log(`   Collateral seized: ${formatEther(receipt.collateralSeized)} ${collateralSymbol}`);
console.log(`   Gross profit:   ${formatEther(receipt.profit)} ${debtSymbol}`);
console.log(`   Borrower refund: ${formatEther(receipt.refund)} ${debtSymbol} (${ownerConfig.refundShareBps / 100}%)`);
console.log(`   Owner fee:      ${formatEther(receipt.ownerFee)} ${debtSymbol}`);
line();

// 6. Checks.
const expectedRefund = (BigInt(receipt.profit) * BigInt(ownerConfig.refundShareBps)) / 10000n;
assert(BigInt(receipt.refund) === expectedRefund, "refund is not the configured share of profit");
assert(BigInt(receipt.refund) + BigInt(receipt.ownerFee) === BigInt(receipt.profit), "refund + fee != profit");
assert(borrowerAfter - borrowerBefore === BigInt(receipt.refund), "borrower balance did not increase by the refund");
assert(ownerAfter - ownerBefore === BigInt(receipt.ownerFee), "owner balance did not increase by the fee");
assert(liquidatorAfter === liquidatorBefore, "liquidator kept funds");
assert(premium > 0n, "flash lender did not earn a premium");

const receiptsRes = await api("/api/receipts");
assert(receiptsRes.ok, "receipts API failed");
const saved = receiptsRes.data.receipts.find((r) => r.txHash === receipt.txHash);
assert(saved, "receipt was not saved to the site API");

const botSecret = resolveBotSecret(SITE);
assert(botSecret, "bot secret is not set. Set KINDER_BOT_SECRET or use the local dev default.");
assert(await sendHeartbeat({ registryUrl: SITE, botSecret, status: "alive", detail: "demo heartbeat" }), "heartbeat was not accepted");
const statsRes = await fetch(`${SITE}/api/bot/stats`, { headers: { "x-kinder-bot-secret": botSecret } });
assert(statsRes.ok, "bot stats endpoint failed with the bot secret");
const botStats = await statsRes.json();
assert(botStats.latestHeartbeat && botStats.latestHeartbeat.status === "alive", "bot stats has no heartbeat");
const statsNoAuth = await fetch(`${SITE}/api/bot/stats`);
assert(statsNoAuth.status === 401, `bot stats must reject a missing secret (got ${statsNoAuth.status})`);
const fakeReceipt = await fetch(`${SITE}/api/receipts`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ...receipt, txHash: "0x" + "ab".repeat(32), refund: "999999999999999999999999" }),
});
assert(fakeReceipt.status === 401, `receipts POST must reject a fake refund without the secret (got ${fakeReceipt.status})`);
const badSecretReceipt = await fetch(`${SITE}/api/receipts`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-kinder-bot-secret": "wrong-secret" },
  body: JSON.stringify({ ...receipt, txHash: "0x" + "cd".repeat(32), refund: "999999999999999999999999" }),
});
assert(badSecretReceipt.status === 401, `receipts POST must reject a wrong secret (got ${badSecretReceipt.status})`);
const fakeCheck = await api("/api/receipts");
assert(!fakeCheck.data.receipts.some((r) => r.txHash === "0x" + "ab".repeat(32)), "a fake refund was stored");
const historyRes = await api(`/api/receipts?wallet=${borrower.address}`);
assert(historyRes.ok && historyRes.data.receipts.some((r) => r.txHash === receipt.txHash), "wallet refund history missing the receipt");

const healthRes = await api(`/api/registry?wallet=${borrower.address}&health=1`);
assert(healthRes.ok, "registry health API failed");
const healthView = healthRes.data.find((e) => e.id === entryId);
assert(healthView && healthView.healthFactor, "registry did not return a health factor");

console.log("Checks passed:");
console.log(`  - borrower ${debtSymbol} balance +${formatEther(borrowerAfter - borrowerBefore)} (refund received)`);
console.log(`  - owner ${debtSymbol} balance +${formatEther(ownerAfter - ownerBefore)} (fee received)`);
console.log(`  - liquidator balance unchanged (flash loan repaid, nothing kept)`);
console.log(`  - flash lender premium +${formatEther(premium)} ${debtSymbol}`);
console.log(`  - safety switches blocked dry run, pause and both caps; no transaction sent`);
console.log(`  - receipt saved and shown in the wallet refund history`);
console.log(`  - bot heartbeat accepted; /api/bot/stats needs the secret (401 without it)`);
console.log(`  - fake refunds refused with 401 (no secret, wrong secret); nothing stored`);
console.log(`  - new health factor ${Number(formatEther(BigInt(healthView.healthFactor))).toFixed(3)}, estimated refund ${healthView.estimatedRefund ? formatEther(healthView.estimatedRefund) : "-"} ${debtSymbol}`);

// 7. Record the run for the public /demo page. All numbers come from this run.
const owed = BigInt(receipt.debtRepaid) + premium;
const swappedOut = BigInt(receipt.profit) + owed;
const recording = {
  kind: "aave-v3",
  title: "Aave v3",
  subtitle: "Mock Aave v3 Pool, mock flash lender and mock router on the local test chain.",
  recordedAt: new Date().toISOString(),
  network: { chainId: deployment.chainId, name: "Local test chain (Hardhat)" },
  honest:
    "Recorded on the local test chain with mock tokens. No real money. The same contracts, adapters and bot steps run on Base Sepolia with real Aave v3 and Uniswap v3.",
  borrower: borrower.address,
  liquidator: deployment.liquidator,
  market: deployment.market,
  swapRouter: deployment.router,
  tokens: {
    collateral: { symbol: collateralSymbol, decimals: 18 },
    debt: { symbol: debtSymbol, decimals: 18 },
  },
  shareBps: ownerConfig.refundShareBps,
  start: {
    collateralAmount: formatEther(collateralAmount),
    debtAmount: formatEther(debtAmount),
    collateralPriceUsd: Number(ownerConfig.mock.collateralPriceUsd).toFixed(2),
    healthFactor: fixed(healthBefore, 3),
  },
  drop: {
    collateralPriceUsd: fixed(targetPrice, 2),
    healthFactor: fixed(healthAfterDrop, 3),
  },
  safety: {
    dryRun: { debtToCover: formatEther(mine(dryPass).would.debtToCover), minSwapOutput: formatEther(mine(dryPass).would.minSwapOutput), sent: false },
    paused: { healthChecks: 0, sent: false },
    perTxCap: { debtToCover: formatEther(debtToCover), cap: formatEther(debtToCover - 1n), skipped: true },
    dailyCap: { usedToday: formatEther(usedToday), debtToCover: formatEther(debtToCover), cap: formatEther(dailyCap), skipped: true },
  },
  transaction: {
    txHash: receipt.txHash,
    blockNumber: receipt.blockNumber,
    debtToCover: formatEther(result.debtToCover ?? receipt.debtRepaid),
    debtRepaid: formatEther(receipt.debtRepaid),
    collateralSeized: formatEther(receipt.collateralSeized),
    minSwapOutput: formatEther(result.minSwapOutput),
    swappedOut: formatEther(swappedOut),
    flashLoan: formatEther(BigInt(receipt.debtRepaid)),
    flashLoanPremium: formatEther(premium),
    owed: formatEther(owed),
    profit: formatEther(receipt.profit),
    refund: formatEther(receipt.refund),
    ownerFee: formatEther(receipt.ownerFee),
  },
  after: {
    healthFactor: Number(formatEther(BigInt(healthView.healthFactor))).toFixed(3),
    estimatedRefund: healthView.estimatedRefund ? formatEther(healthView.estimatedRefund) : null,
  },
};
const dataDir = path.join(ROOT, "data");
fs.mkdirSync(dataDir, { recursive: true });
const outFile = path.join(dataDir, "demo-run.json");
fs.writeFileSync(outFile, JSON.stringify(recording, null, 2) + "\n");
console.log("");
console.log("Recorded the run for the public demo page: data/demo-run.json");
console.log("Demo complete.");
