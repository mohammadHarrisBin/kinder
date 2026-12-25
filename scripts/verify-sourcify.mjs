#!/usr/bin/env node
// Publishes the Base Sepolia contract source to Sourcify (free, no API key) using the
// standard JSON build input from the Hardhat artifacts. Sourcify is the public
// contract verification registry; BaseScan source verification has its own API key.
//
// Usage: node scripts/verify-sourcify.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CONTRACTS = path.join(ROOT, "contracts");
const deployment = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "base-sepolia.json"), "utf8"));
const CHAIN_ID = deployment.chainId;
const SOURCIFY = "https://sourcify.dev/server";

const targets = [
  { name: "KinderLiquidator", address: deployment.liquidator },
  { name: "AaveV3Adapter", address: deployment.aaveAdapter },
  { name: "UniswapV3SwapAdapter", address: deployment.uniswapAdapter },
];
if (deployment.morphoAdapter) targets.push({ name: "MorphoAdapter", address: deployment.morphoAdapter });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifyContract({ name, address }) {
  const dbgFile = path.join(CONTRACTS, "artifacts", "contracts", `${name}.sol`, `${name}.dbg.json`);
  const dbg = JSON.parse(fs.readFileSync(dbgFile, "utf8"));
  const buildInfoFile = path.resolve(path.dirname(dbgFile), dbg.buildInfo);
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoFile, "utf8"));
  const input = buildInfo.input;
  const stdJsonInput = { language: input.language, sources: input.sources, settings: input.settings };
  const body = {
    stdJsonInput,
    compilerVersion: buildInfo.solcLongVersion,
    contractIdentifier: `contracts/${name}.sol:${name}`,
  };
  const creation = (deployment.transactions || []).find((tx) => tx.name === name && tx.contractAddress?.toLowerCase() === address.toLowerCase());
  if (creation) body.creationTransactionHash = creation.txHash;

  const res = await fetch(`${SOURCIFY}/v2/verify/${CHAIN_ID}/${address}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 300) };
  }
  let job = data;
  if (data.verificationId) {
    for (let i = 0; i < 60; i++) {
      await sleep(3000);
      const poll = await fetch(`${SOURCIFY}/v2/verify/${data.verificationId}`);
      job = await poll.json();
      if (job.isJobCompleted || job.status === "completed" || job.error) break;
    }
  }
  console.log(`${name} ${address}: ${JSON.stringify(job).slice(0, 500)}`);
  return job;
}

async function main() {
  for (const target of targets) {
    await verifyContract(target);
  }
  for (const { name, address } of targets) {
    const res = await fetch(`${SOURCIFY}/v2/contract/${CHAIN_ID}/${address}?fields=compilation`);
    console.log(`${name} lookup: HTTP ${res.status}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
