#!/usr/bin/env node
// Seeds the database:
// 1. Applies migrations.
// 2. Imports round 1 JSON data (registry/data/registry.json, registry/data/receipts.json)
//    when those files exist. Existing rows are kept (INSERT OR IGNORE).
// 3. With --demo, adds one demo waitlist entry (demo@kinder.test).
//
// Usage: npm run db:seed [-- --demo]
import fs from "node:fs";
import path from "node:path";
import { DB_PATH, ROOT, migrate, openDb } from "./db-lib.mjs";

const demo = process.argv.includes("--demo");
const db = openDb();
const applied = migrate(db);
console.log(`Database: ${DB_PATH}`);
console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Migrations already up to date.");

function readJsonArray(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// --- Legacy registry entries ---
const legacyRegistry = readJsonArray(path.join(ROOT, "registry", "data", "registry.json"));
let registryImported = 0;
const insertRegistry = db.prepare(
  `INSERT OR IGNORE INTO registry_entries (
     id, wallet, chain_id, protocol, market, collateral_asset, debt_asset, market_id,
     consent_version, consent_text, signature, active, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
for (const e of legacyRegistry) {
  if (!e || !e.id || !e.wallet) continue;
  const result = insertRegistry.run(
    e.id,
    e.wallet,
    Number(e.chainId),
    e.protocol,
    e.market,
    e.collateralAsset ?? "",
    e.debtAsset ?? "",
    e.marketId ?? "",
    e.consentVersion ?? "kinder-registry-v1",
    e.consentText ?? "",
    e.signature ?? "",
    e.active === false ? 0 : 1,
    e.createdAt ?? new Date().toISOString(),
    e.updatedAt ?? e.createdAt ?? new Date().toISOString(),
  );
  registryImported += Number(result.changes);
}
console.log(`Legacy registry file: ${legacyRegistry.length} rows, ${registryImported} imported.`);

// --- Legacy receipts ---
const legacyReceipts = readJsonArray(path.join(ROOT, "registry", "data", "receipts.json"));
let receiptsImported = 0;
const insertReceipt = db.prepare(
  `INSERT OR IGNORE INTO receipts (
     tx_hash, log_index, chain_id, block_number, borrower, keeper, protocol, market,
     debt_asset, debt_symbol, debt_decimals, collateral_asset, collateral_symbol,
     debt_repaid, collateral_seized, profit, refund, owner_fee, explorer_url, created_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
for (const r of legacyReceipts) {
  if (!r || !r.txHash || !r.borrower) continue;
  const result = insertReceipt.run(
    r.txHash,
    Number(r.logIndex ?? 0),
    Number(r.chainId ?? 31337),
    Number(r.blockNumber ?? 0),
    r.borrower,
    r.keeper ?? "",
    r.protocol ?? "aave-v3",
    r.market ?? "",
    r.debtAsset ?? "",
    r.debtSymbol ?? "TOKEN",
    Number(r.debtDecimals ?? 18),
    r.collateralAsset ?? "",
    r.collateralSymbol ?? "TOKEN",
    String(r.debtRepaid ?? "0"),
    String(r.collateralSeized ?? "0"),
    String(r.profit ?? "0"),
    String(r.refund ?? "0"),
    String(r.ownerFee ?? "0"),
    r.explorerUrl ?? null,
    r.createdAt ?? new Date().toISOString(),
  );
  receiptsImported += Number(result.changes);
}
console.log(`Legacy receipts file: ${legacyReceipts.length} rows, ${receiptsImported} imported.`);

// --- Optional demo waitlist row ---
if (demo) {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO waitlist (contact, contact_type, consent_version, consent_text, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      "demo@kinder.test",
      "email",
      "kinder-waitlist-v1",
      "Demo entry added by `npm run db:seed -- --demo`.",
      new Date().toISOString(),
    );
  console.log(`Demo waitlist entry: ${Number(result.changes) ? "added" : "already present"}.`);
}

const counts = {
  registry: db.prepare("SELECT COUNT(*) AS c FROM registry_entries").get().c,
  receipts: db.prepare("SELECT COUNT(*) AS c FROM receipts").get().c,
  waitlist: db.prepare("SELECT COUNT(*) AS c FROM waitlist").get().c,
};
console.log(`Totals: registry=${counts.registry} receipts=${counts.receipts} waitlist=${counts.waitlist}`);
db.close();
