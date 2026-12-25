#!/usr/bin/env node
// Starts the Next.js site and the bot together in one container (or on one host).
// Site first; the bot starts after the site answers /api/health.
// If either process exits, the other one is stopped and this script exits non-zero
// so Docker (restart: unless-stopped) starts a clean container again.
//
// Website-only mode: when KINDER_BOT_SECRET is not set, the bot is not started and
// only the site runs (used on a free host such as Railway, where the bot stays off).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { seedPublic } from "./db-seed-public.mjs";

const ROOT = process.cwd();
const PORT = process.env.PORT || "3000";
const HEALTH_URL = `http://127.0.0.1:${PORT}/api/health`;
const children = new Set();
let stopping = false;
const botEnabled = Boolean(process.env.KINDER_BOT_SECRET);

function log(message) {
  console.log(`[start-all] ${message}`);
}

if (!botEnabled) {
  log("KINDER_BOT_SECRET is not set: starting the website only (bot stays off).");
}

// Make sure the folder for the SQLite file exists (Docker volume /data).
const dbPath = process.env.KINDER_DB_PATH || path.join(ROOT, "registry", "kinder.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

function pipe(name, stream, level = "log") {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trimEnd();
      buffer = buffer.slice(idx + 1);
      if (line) console[level](`[${name}] ${line}`);
    }
  });
  stream.on("end", () => {
    if (buffer.trim()) console[level](`[${name}] ${buffer.trimEnd()}`);
  });
}

function start(name, args, extraEnv = {}) {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  pipe(name, child.stdout, "log");
  pipe(name, child.stderr, "error");
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (stopping) return;
    log(`${name} exited (code=${code ?? "null"} signal=${signal ?? "none"}). Stopping the container.`);
    shutdown(code === 0 ? 1 : (code ?? 1));
  });
  return child;
}

function shutdown(exitCode) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  const timer = setTimeout(() => {
    for (const child of children) {
      if (!child.killed) child.kill("SIGKILL");
    }
    process.exit(exitCode);
  }, 8000);
  timer.unref();
  const done = () => {
    if (children.size === 0) process.exit(exitCode);
  };
  for (const child of children) child.once("exit", done);
}

process.on("SIGTERM", () => {
  log("SIGTERM received, stopping site and bot.");
  shutdown(0);
});
process.on("SIGINT", () => {
  log("SIGINT received, stopping site and bot.");
  shutdown(0);
});

async function waitForSite(timeoutMs = 90_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (stopping) return false;
    try {
      const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      // Site not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function main() {
  // On a fresh disk (new volume, new host) the database has no rows yet. Load the
  // public test rows so the landing receipts, status and health look right. Existing
  // rows (waitlist signups, receipts, registry entries) are kept.
  try {
    const seeded = seedPublic();
    if (!seeded.skipped) {
      log(
        `public seed: registry +${seeded.registry}, receipts +${seeded.receipts}, heartbeats +${seeded.heartbeats}`,
      );
    }
  } catch (err) {
    log(`WARNING: public seed failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  log(`starting site on :${PORT} (db=${dbPath})`);
  start("site", [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", PORT, "-H", "0.0.0.0"]);

  const siteUp = await waitForSite();
  if (!siteUp) {
    log(`ERROR: site did not answer ${HEALTH_URL} in time.`);
    shutdown(1);
    return;
  }
  if (!botEnabled) {
    log("site is healthy; bot is off (no KINDER_BOT_SECRET)");
    return;
  }
  log("site is healthy; starting bot");
  start("bot", [path.join(ROOT, "bot", "src", "index.js")], {
    REGISTRY_URL: process.env.REGISTRY_URL || `http://127.0.0.1:${PORT}`,
  });
}

main().catch((err) => {
  log(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  shutdown(1);
});
