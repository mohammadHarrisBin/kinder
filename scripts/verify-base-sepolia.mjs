#!/usr/bin/env node
// Read-only check of the Base Sepolia deployment against a public or private RPC.
// Checks: chain id, bytecode of every deployed contract, owner and allowed
// markets/routers on the liquidator, refund share, and the deploy transactions
// from the deployer wallet (scanned from the deployedAt time).
//
// Usage: BASE_SEPOLIA_RPC_URL="https://sepolia.base.org" node scripts/verify-base-sepolia.mjs
import fs from "node:fs";
import path from "node:path";
import { Contract, JsonRpcProvider, formatEther } from "ethers";

const ROOT = path.resolve(import.meta.dirname, "..");
const deployment = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "base-sepolia.json"), "utf8"));
const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
const provider = new JsonRpcProvider(rpcUrl, deployment.chainId, { staticNetwork: true });

const LIQUIDATOR_ABI = [
  "function owner() view returns (address)",
  "function refundShareBps() view returns (uint16)",
  "function allowedMarkets(address) view returns (bool)",
  "function allowedRouters(address) view returns (bool)",
  "function flashLender() view returns (address)",
];

const codeSize = (code) => (code && code !== "0x" ? (code.length - 2) / 2 : 0);

/** First block at or after a timestamp, searched inside the recent block range
 * (public RPCs prune old history, so the search starts near the latest block). */
async function findBlockAtOrAfter(timestampSec) {
  const latest = await provider.getBlockNumber();
  let lo = Math.max(0, latest - 5000);
  let hi = latest;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const block = await provider.getBlock(mid);
    if (block.timestamp >= timestampSec) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Fetches blocks in small batches to stay friendly to a rate-limited public RPC. */
async function blocksInRange(from, to) {
  const blocks = [];
  for (let n = from; n <= to; n += 25) {
    const batch = [];
    for (let i = n; i <= Math.min(to, n + 24); i++) batch.push(provider.getBlock(i, true));
    blocks.push(...(await Promise.all(batch)));
  }
  return blocks;
}

async function main() {
  const chainId = Number((await provider.getNetwork()).chainId);
  console.log(`RPC: ${rpcUrl}`);
  console.log(`chainId: ${chainId} (expected ${deployment.chainId})`);
  if (chainId !== deployment.chainId) throw new Error("Wrong chain for this deployment file");

  const contracts = [
    ["KinderLiquidator", deployment.liquidator],
    ["AaveV3Adapter", deployment.aaveAdapter],
    ["UniswapV3SwapAdapter", deployment.uniswapAdapter],
  ];
  if (deployment.morphoAdapter) contracts.push(["MorphoAdapter", deployment.morphoAdapter]);
  for (const [name, address] of contracts) {
    const code = await provider.getCode(address);
    console.log(`${name}: ${address} codeBytes=${codeSize(code)} ${codeSize(code) > 0 ? "OK" : "MISSING"}`);
    if (codeSize(code) === 0) throw new Error(`${name} has no bytecode at ${address}`);
  }

  const liquidator = new Contract(deployment.liquidator, LIQUIDATOR_ABI, provider);
  console.log(`owner: ${await liquidator.owner()}`);
  console.log(`flashLender: ${await liquidator.flashLender()}`);
  console.log(`refundShareBps: ${await liquidator.refundShareBps()}`);
  const markets = [deployment.aaveAdapter, deployment.morphoAdapter].filter(Boolean);
  for (const adapter of markets) {
    console.log(`allowedMarkets[${adapter}] = ${await liquidator.allowedMarkets(adapter)}`);
  }
  console.log(`allowedRouters[${deployment.uniswapAdapter}] = ${await liquidator.allowedRouters(deployment.uniswapAdapter)}`);

  // Deploy transactions from the owner wallet since the deployment time.
  const startedAt = Math.floor(Date.parse(deployment.deployedAt) / 1000) - 120;
  const fromBlock = await findBlockAtOrAfter(startedAt);
  const latest = await provider.getBlockNumber();
  const owner = (await liquidator.owner()).toLowerCase();
  const txs = [];
  for (const block of await blocksInRange(fromBlock, latest)) {
    if (!block) continue;
    for (const tx of block.prefetchedTransactions || []) {
      if (String(tx.from).toLowerCase() !== owner) continue;
      const receipt = await provider.getTransactionReceipt(tx.hash);
      txs.push({ nonce: tx.nonce, hash: tx.hash, block: block.number, to: tx.to, status: receipt?.status, contract: receipt?.contractAddress || null });
    }
  }
  console.log(`Deployer transactions since block ${fromBlock}: ${txs.length}`);
  for (const tx of txs.sort((a, b) => a.nonce - b.nonce)) {
    console.log(`  nonce=${tx.nonce} block=${tx.block} status=${tx.status} to=${tx.to || "-"} contract=${tx.contract || "-"} tx=${tx.hash}`);
  }

  const balance = await provider.getBalance(owner);
  console.log(`owner balance: ${formatEther(balance)} ETH (${balance.toString()} wei)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
