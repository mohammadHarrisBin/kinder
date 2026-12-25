#!/usr/bin/env node
// Seeds the public (non-personal) rows the deployed site shows on a fresh database:
// the real Base Sepolia test registry entry, the three fork-test receipts and the
// last bot heartbeat. No waitlist entries are ever loaded from this file.
//
// Safe to run on every start: existing rows are kept (INSERT OR IGNORE), so waitlist
// signups and new receipts on the persistent disk are never touched.
//
// The app calls seedPublic() from scripts/start-all.mjs on every start.
// Run by hand: npm run db:seed:public
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DB_PATH, ROOT, migrate, openDb } from "./db-lib.mjs";

const SEED_FILE = path.join(ROOT, "db", "seed", "public-seed.json");

export function seedPublic() {
  if (!fs.existsSync(SEED_FILE)) {
    return { skipped: true, registry: 0, receipts: 0, heartbeats: 0 };
  }
  const data = JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
  const db = openDb();
  try {
    migrate(db);
    let registry = 0;
    const insertRegistry = db.prepare(
      `INSERT OR IGNORE INTO registry_entries (
         id, wallet, chain_id, protocol, market, collateral_asset, debt_asset, market_id,
         consent_version, consent_text, signature, active, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of data.registry_entries ?? []) {
      registry += Number(
        insertRegistry.run(
          e.id,
          e.wallet,
          Number(e.chain_id),
          e.protocol,
          e.market,
          e.collateral_asset ?? "",
          e.debt_asset ?? "",
          e.market_id ?? "",
          e.consent_version ?? "kinder-registry-v1",
          e.consent_text ?? "",
          e.signature ?? "",
          e.active === 0 ? 0 : 1,
          e.created_at ?? new Date().toISOString(),
          e.updated_at ?? e.created_at ?? new Date().toISOString(),
        ).changes,
      );
    }
    let receipts = 0;
    const insertReceipt = db.prepare(
      `INSERT OR IGNORE INTO receipts (
         tx_hash, log_index, chain_id, block_number, borrower, keeper, protocol, market,
         debt_asset, debt_symbol, debt_decimals, collateral_asset, collateral_symbol,
         debt_repaid, collateral_seized, profit, refund, owner_fee, explorer_url, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of data.receipts ?? []) {
      receipts += Number(
        insertReceipt.run(
          r.tx_hash,
          Number(r.log_index ?? 0),
          Number(r.chain_id),
          Number(r.block_number ?? 0),
          r.borrower,
          r.keeper ?? "",
          r.protocol ?? "aave-v3",
          r.market ?? "",
          r.debt_asset ?? "",
          r.debt_symbol ?? "TOKEN",
          Number(r.debt_decimals ?? 18),
          r.collateral_asset ?? "",
          r.collateral_symbol ?? "TOKEN",
          String(r.debt_repaid ?? "0"),
          String(r.collateral_seized ?? "0"),
          String(r.profit ?? "0"),
          String(r.refund ?? "0"),
          String(r.owner_fee ?? "0"),
          r.explorer_url ?? null,
          r.created_at ?? new Date().toISOString(),
        ).changes,
      );
    }
    let heartbeats = 0;
    const insertHeartbeat = db.prepare(
      `INSERT OR IGNORE INTO bot_heartbeats (id, bot_name, chain_id, status, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const h of data.bot_heartbeats ?? []) {
      heartbeats += Number(
        insertHeartbeat.run(
          Number(h.id),
          h.bot_name ?? "kinder-bot",
          h.chain_id ?? null,
          h.status ?? "unknown",
          h.detail ?? "",
          h.created_at ?? new Date().toISOString(),
        ).changes,
      );
    }
    return { skipped: false, registry, receipts, heartbeats };
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = seedPublic();
  console.log(`Database: ${DB_PATH}`);
  if (result.skipped) {
    console.log("No public seed file found; nothing to do.");
  } else {
    console.log(
      `Public seed: registry +${result.registry}, receipts +${result.receipts}, heartbeats +${result.heartbeats} (existing rows kept).`,
    );
  }
}
