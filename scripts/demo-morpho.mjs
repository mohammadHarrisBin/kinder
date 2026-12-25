#!/usr/bin/env node
// End-to-end local demo on the Hardhat dev chain (Morpho path):
// 1. Borrower registers a Morpho position in the off-chain registry (signed consent).
// 2. Bot checks the position: healthy, no action.
// 3. Collateral price drops: the position becomes liquidatable.
// 4. Dry run: the bot logs what it would do and sends nothing.
// 5. Bot liquidates through MorphoAdapter: flash loan, Morpho liquidation, swap,
//    flash loan repaid, borrower refunded, owner paid, in one transaction.
// 6. Receipt is saved to the site API; the run is recorded to data/demo-run-morpho.json.
//
// Requirements: `npm run node`, `npm run deploy:local`, and `npm run dev` are running.
import { Contract, JsonRpcProvider, NonceManager, Wallet, formatEther, parseEther } from "ethers";
import fs from "node:fs";
import path from "node:path";
import { runOnce } from "../bot/src/bot.js";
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
if (!deployment.morpho || !deployment.morphoAdapter || !deployment.morphoMarket) {
  console.error("deployments/local.json has no Morpho stack. Run `npm run deploy:local` on a fresh chain.");
  process.exit(1);
}

const MORPHO_ABI = [
  "function setPosition((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) p, address user, uint128 collateral, uint128 borrowAssets)",
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function debtOf(bytes32 id, address user) view returns (uint256)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function liquidationIncentiveFactor(uint256 lltv) view returns (uint256)",
];
const ORACLE_ABI = ["function setPrice(uint256 price)"];
const ROUTER_ABI = ["function setPrice(address token, uint256 priceUsd)"];
const ERC20_ABI = ["function balanceOf(address) view returns (uint256)"];
const ADAPTER_ABI = ["function getUserAccountData(address user) view returns (uint256, uint256, uint256)"];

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

const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true, cacheTimeout: -1 });
const borrower = new Wallet(LOCAL_KEYS.borrower, provider);
const owner = new NonceManager(new Wallet(LOCAL_KEYS.owner, provider));
const morpho = new Contract(deployment.morpho, MORPHO_ABI, owner);
const oracle = new Contract(deployment.morphoOracle, ORACLE_ABI, owner);
const router = new Contract(deployment.router, ROUTER_ABI, owner);
const adapter = new Contract(deployment.morphoAdapter, ADAPTER_ABI, provider);
const debtToken = new Contract(deployment.debtToken, ERC20_ABI, provider);
const collateralToken = new Contract(deployment.collateralToken, ERC20_ABI, provider);
const debtSymbol = deployment.debtSymbol;
const collateralSymbol = deployment.collateralSymbol;
const params = deployment.morphoMarket;
const marketId = deployment.morphoMarketId;
const lltv = BigInt(params.lltv);
const PRICE_SCALE = 10n ** 36n;

const configRes = await api("/api/config");
assert(configRes.ok, `site API not reachable at ${SITE}. Start it with \`npm run dev\`.`);

line();
console.log("Kinder local demo (Morpho path)");
console.log(`Site: ${SITE}`);
console.log(`Chain: ${deployment.chainId} (local Hardhat)`);
console.log(`Liquidator: ${deployment.liquidator}`);
console.log(`MorphoAdapter: ${deployment.morphoAdapter}`);
console.log(`Morpho market id: ${marketId}`);
line();

// 1. Register the Morpho position with a signed consent.
const healthyPrice = parseEther(ownerConfig.mock.collateralPriceUsd);
const healthyDebtPrice = parseEther(ownerConfig.mock.debtPriceUsd);
let [, , healthBefore] = await adapter.getUserAccountData(borrower.address);
if (healthBefore < parseEther("1")) {
  // A previous run lowered the price. Reset to the healthy start price.
  await (await oracle.setPrice((healthyPrice * PRICE_SCALE) / 10n ** 18n)).wait();
  await (await router.setPrice(deployment.collateralToken, healthyPrice)).wait();
  await (await router.setPrice(deployment.debtToken, healthyDebtPrice)).wait();
  [, , healthBefore] = await adapter.getUserAccountData(borrower.address);
}
assert(healthBefore >= parseEther("1"), `Morpho demo borrower is unhealthy at the start price (health ${formatEther(healthBefore)}). Run \`npm run deploy:local\` on a fresh chain.`);

const consentText = consentMessage(ownerConfig.projectName, {
  wallet: borrower.address,
  chainId: deployment.chainId,
  chainName: chains[String(deployment.chainId)].name,
  protocol: "morpho",
  market: deployment.morpho,
  collateralAsset: deployment.collateralToken,
  debtAsset: deployment.debtToken,
  marketId,
  refundShareBps: ownerConfig.refundShareBps,
});
const signature = await borrower.signMessage(consentText);
const registerRes = await api("/api/registry", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    wallet: borrower.address,
    chainId: deployment.chainId,
    protocol: "morpho",
    market: deployment.morpho,
    collateralAsset: deployment.collateralToken,
    debtAsset: deployment.debtToken,
    marketId,
    signature,
  }),
});
assert(registerRes.ok, `register failed: ${JSON.stringify(registerRes.data)}`);
const entryId = registerRes.data.entry.id;
console.log(`1. Registered Morpho position ${entryId} for ${borrower.address}`);
console.log(`   Health factor now: ${fixed(healthBefore, 3)} (healthy)`);

// 2. Bot pass while healthy.
const mine = (results) => results.find((r) => r.entry.id === entryId);
const healthyPass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment });
assert(mine(healthyPass)?.status === "healthy", `expected status healthy, got ${JSON.stringify(mine(healthyPass))}`);
console.log("2. Bot checked the position: healthy, no action.");

// 3. Drop the collateral price so the health factor goes just below 1.00.
//    HF = C * P * lltv / (D * 1e18) with P in USD (18 decimals). For HF = 0.98:
//    P = 0.98 * D * 1e18 / (C * lltv).
const pos = await morpho.position(marketId, borrower.address);
const collateralAmount = BigInt(pos[2]);
const debtAmount = await morpho.debtOf(marketId, borrower.address);
assert(collateralAmount > 0n && debtAmount > 0n, "Morpho demo borrower has no position. Run `npm run deploy:local` on a fresh chain.");
const targetPrice = (parseEther("0.98") * debtAmount * 10n ** 18n) / (collateralAmount * lltv);
const oracleTarget = (targetPrice * PRICE_SCALE) / 10n ** 18n;
await (await oracle.setPrice(oracleTarget)).wait();
await (await router.setPrice(deployment.collateralToken, targetPrice)).wait();
const [, , healthAfterDrop] = await adapter.getUserAccountData(borrower.address);
assert(healthAfterDrop < parseEther("1"), "Morpho position is not liquidatable after the price drop");
console.log(`3. Collateral price fell to ${formatUsd(targetPrice)}. Health factor: ${fixed(healthAfterDrop, 3)} (liquidatable)`);

// 4. Dry run: plans the liquidation, sends nothing.
const blockBefore = await provider.getBlockNumber();
const borrowerBefore = await debtToken.balanceOf(borrower.address);
const dryPass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment, botConfig: { dryRun: true } });
const dryResult = mine(dryPass);
assert(dryResult?.status === "would-liquidate", `expected would-liquidate, got ${JSON.stringify(dryResult)}`);
assert(dryResult.would.mode === "local-morpho-mock", `expected local-morpho-mock, got ${dryResult.would.mode}`);
assert((await provider.getBlockNumber()) === blockBefore, "dry run sent a transaction");
console.log(
  `4. Dry run: would liquidate debtToCover=${formatEther(dryResult.would.debtToCover)} ${debtSymbol}, minSwapOutput=${formatEther(dryResult.would.minSwapOutput)} ${debtSymbol}. No transaction sent.`,
);

// 5. Bot pass: liquidate on Morpho and refund.
const ownerBefore = await debtToken.balanceOf(deployment.owner);
const liquidatorBefore = await debtToken.balanceOf(deployment.liquidator);
const lenderBefore = await debtToken.balanceOf(deployment.flashLender);

const pass = await runOnce({ registryUrl: SITE, rpcUrl: RPC, botKey: LOCAL_KEYS.owner, deployment });
const result = mine(pass);
assert(result?.status === "liquidated", `expected liquidated, got ${JSON.stringify(result)}`);
assert(result.mode === "local-morpho-mock", `expected local-morpho-mock execution, got ${result.mode}`);
const receipt = result.receipt;

const borrowerAfter = await debtToken.balanceOf(borrower.address);
const ownerAfter = await debtToken.balanceOf(deployment.owner);
const liquidatorAfter = await debtToken.balanceOf(deployment.liquidator);
const lenderAfter = await debtToken.balanceOf(deployment.flashLender);
const premium = lenderAfter - lenderBefore;

line();
console.log("5. Bot liquidated the Morpho position in one transaction.");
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
assert((await debtToken.balanceOf(deployment.morphoAdapter)) === 0n, "MorphoAdapter kept debt tokens");
assert((await collateralToken.balanceOf(deployment.morphoAdapter)) === 0n, "MorphoAdapter kept collateral");
assert((await debtToken.balanceOf(deployment.liquidator)) === 0n, "liquidator kept funds");

const receiptsRes = await api("/api/receipts");
assert(receiptsRes.ok, "receipts API failed");
assert(receiptsRes.data.receipts.some((r) => r.txHash === receipt.txHash && r.protocol === "morpho"), "Morpho receipt was not saved");
const historyRes = await api(`/api/receipts?wallet=${borrower.address}`);
assert(historyRes.ok && historyRes.data.receipts.some((r) => r.txHash === receipt.txHash), "wallet refund history missing the Morpho receipt");

const healthRes = await api(`/api/registry?wallet=${borrower.address}&health=1`);
assert(healthRes.ok, "registry health API failed");
const healthView = healthRes.data.find((e) => e.id === entryId);
assert(healthView && healthView.healthFactor, "registry did not return a Morpho health factor");
const remaining = await morpho.debtOf(marketId, borrower.address);
assert(remaining < debtAmount, "Morpho debt did not fall");

console.log("Checks passed:");
console.log(`  - borrower ${debtSymbol} balance +${formatEther(borrowerAfter - borrowerBefore)} (refund received)`);
console.log(`  - owner ${debtSymbol} balance +${formatEther(ownerAfter - ownerBefore)} (fee received)`);
console.log(`  - flash lender premium +${formatEther(premium)} ${debtSymbol}`);
console.log(`  - Morpho debt ${formatEther(debtAmount)} -> ${formatEther(remaining)} ${debtSymbol}`);
console.log(`  - MorphoAdapter and liquidator keep nothing`);
console.log(`  - dry run blocked execution and sent no transaction`);
console.log(`  - receipt saved and shown in the wallet refund history (protocol=morpho)`);
console.log(`  - new health factor ${Number(formatEther(BigInt(healthView.healthFactor))).toFixed(3)}`);

// 7. Record the run for the public /demo page.
const owed = BigInt(receipt.debtRepaid) + premium;
const swappedOut = BigInt(receipt.profit) + owed;
const recording = {
  kind: "morpho",
  title: "Morpho Blue",
  subtitle: "Mock Morpho Blue (same market params, shares, health and liquidation incentive math), mock flash lender and mock router on the local test chain.",
  recordedAt: new Date().toISOString(),
  network: { chainId: deployment.chainId, name: "Local test chain (Hardhat)" },
  honest:
    "Recorded on the local test chain with mock tokens. No real money. On Base and Base Sepolia the same MorphoAdapter calls the real Morpho Blue contract at 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb.",
  borrower: borrower.address,
  liquidator: deployment.liquidator,
  market: deployment.morpho,
  morphoAdapter: deployment.morphoAdapter,
  marketId,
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
    collateralPriceUsd: formatEther(targetPrice).slice(0, 9).replace(/\.$/, ""),
    healthFactor: fixed(healthAfterDrop, 3),
  },
  safety: {
    dryRun: { debtToCover: formatEther(dryResult.would.debtToCover), minSwapOutput: formatEther(dryResult.would.minSwapOutput), sent: false },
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
    remainingDebt: formatEther(remaining),
  },
};
const dataDir = path.join(ROOT, "data");
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, "demo-run-morpho.json"), JSON.stringify(recording, null, 2) + "\n");
console.log("");
console.log("Recorded the run for the public demo page: data/demo-run-morpho.json");
console.log("Demo complete.");
