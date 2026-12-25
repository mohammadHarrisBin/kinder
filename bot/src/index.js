#!/usr/bin/env node
// Kinder bot service. Long-running loop: watches registered positions, liquidates
// unhealthy ones with a refund to the borrower, saves receipts, and posts heartbeats.
//
// Safety switches live in config/owner.config.json (bot.paused, bot.dryRun,
// bot.maxPerTxWei, bot.maxDailyVolumeWei). KINDER_BOT_PAUSED=1 and
// KINDER_BOT_DRY_RUN=1 can also turn them on from the environment.
//
// Environment:
//   REGISTRY_URL         default http://localhost:3000
//   LOCAL_RPC_URL        default http://127.0.0.1:8545
//   BASE_SEPOLIA_RPC_URL RPC for Base Sepolia (required for real Aave/Morpho paths)
//   BOT_PRIVATE_KEY      signing key for the bot wallet. Local Hardhat test key only in dev.
//   KINDER_BOT_SECRET    shared secret for receipts, stats and heartbeat endpoints.
//                        Required for any non-local registry.
//   BOT_INTERVAL_MS      poll interval in ms. Default: config/owner.config.json bot.intervalMs
//   RPC_RETRIES          retries for a failed RPC or API read (default 4)
//   RPC_RETRY_BASE_MS    first backoff wait in ms (default 800, doubles each retry)
//   RPC_CALL_DELAY_MS    small gap between RPC reads to be gentle on public RPCs (default 120)
import { ConfigError, assertRunnableConfig, loadConfig, logLine, resolveBotSecret, resolveSafety, runOnce, sendHeartbeat } from "./bot.js";

// Refuse to start when config/owner.config.json or a deployment file is missing a value.
let owner;
try {
  owner = assertRunnableConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    logLine("ERROR", "step=startup refused: missing or invalid config value");
    for (const problem of err.problems) logLine("ERROR", `  - ${problem}`);
    process.exit(1);
  }
  throw err;
}
loadConfig();

const envInterval = Number(process.env.BOT_INTERVAL_MS);
const intervalMs = Number.isFinite(envInterval) && envInterval > 0 ? envInterval : Number(owner.bot.intervalMs);
const registryUrl = (process.env.REGISTRY_URL || "http://localhost:3000").replace(/\/$/, "");

if (!process.env.BOT_PRIVATE_KEY) {
  logLine("WARN", "BOT_PRIVATE_KEY is not set. The bot will check health and heartbeat, but it cannot liquidate.");
}
if (!resolveBotSecret(registryUrl)) {
  logLine("ERROR", "KINDER_BOT_SECRET is not set. Receipt and heartbeat writes will be refused.");
}

let running = false;

async function tick() {
  if (running) {
    logLine("WARN", "step=loop skipped=previous-pass-still-running");
    return;
  }
  running = true;
  logLine("INFO", `step=loop start intervalMs=${intervalMs}`);
  try {
    const safety = resolveSafety(owner);
    if (safety.paused) {
      logLine("WARN", "step=loop paused=true");
      await sendHeartbeat({ registryUrl, status: "paused", detail: "bot.paused or KINDER_BOT_PAUSED" });
      return;
    }
    await sendHeartbeat({
      registryUrl,
      status: "alive",
      detail: `dryRun=${safety.dryRun} pass started`,
    });
    const results = await runOnce({ registryUrl });
    const liquidated = results.filter((r) => r.status === "liquidated").length;
    const would = results.filter((r) => r.status === "would-liquidate").length;
    const skipped = results.filter((r) => String(r.status).startsWith("skipped")).length;
    const errors = results.filter((r) => r.status === "error").length;
    logLine(
      "INFO",
      `step=loop done dryRun=${safety.dryRun} positions=${results.length} liquidated=${liquidated} would=${would} skipped=${skipped} errors=${errors}`,
    );
    await sendHeartbeat({
      registryUrl,
      status: errors > 0 ? "degraded" : "alive",
      detail: `dryRun=${safety.dryRun} positions=${results.length} liquidated=${liquidated} would=${would} skipped=${skipped} errors=${errors}`,
    });
  } catch (err) {
    if (err instanceof ConfigError) {
      logLine("ERROR", "step=loop refused: missing or invalid config value");
      for (const problem of err.problems) logLine("ERROR", `  - ${problem}`);
      process.exitCode = 1;
      return;
    }
    logLine("ERROR", `step=loop failed error=${err instanceof Error ? err.message : String(err)}`);
    const dry = resolveSafety(owner).dryRun;
    await sendHeartbeat({
      registryUrl,
      status: "error",
      detail: `dryRun=${dry} error=${err instanceof Error ? err.message.slice(0, 180) : "unknown"}`,
    });
  } finally {
    running = false;
  }
}

const startupSafety = resolveSafety(owner);
logLine(
  "INFO",
  `bot startup intervalMs=${intervalMs} registry=${registryUrl} paused=${startupSafety.paused} dryRun=${startupSafety.dryRun} maxPerTx=${startupSafety.maxPerTx.toString()} maxDailyVolume=${startupSafety.maxDailyVolume.toString()}`,
);
await tick();
setInterval(tick, intervalMs);
