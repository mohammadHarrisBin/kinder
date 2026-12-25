import { getDb } from "./db";
import { pgAddWaitlistEntry, pgWaitlistCount, waitlistStore } from "./waitlist";
import type { Receipt, RegistryEntry, Stats } from "./types";

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

interface RegistryRow {
  id: string;
  wallet: string;
  chain_id: number;
  protocol: string;
  market: string;
  collateral_asset: string;
  debt_asset: string;
  market_id: string;
  consent_version: string;
  consent_text: string;
  signature: string;
  active: number;
  created_at: string;
  updated_at: string;
}

interface ReceiptRow {
  tx_hash: string;
  log_index: number;
  chain_id: number;
  block_number: number;
  borrower: string;
  keeper: string;
  protocol: string;
  market: string;
  debt_asset: string;
  debt_symbol: string;
  debt_decimals: number;
  collateral_asset: string;
  collateral_symbol: string;
  debt_repaid: string;
  collateral_seized: string;
  profit: string;
  refund: string;
  owner_fee: string;
  explorer_url: string | null;
  created_at: string;
}

interface WaitlistRow {
  id: number;
  contact: string;
  contact_type: string;
  consent_version: string;
  consent_text: string;
  created_at: string;
}

interface HeartbeatRow {
  id: number;
  bot_name: string;
  chain_id: number | null;
  status: string;
  detail: string;
  created_at: string;
}

function toRegistryEntry(row: RegistryRow): RegistryEntry {
  return {
    id: row.id,
    wallet: row.wallet,
    chainId: row.chain_id,
    protocol: row.protocol as RegistryEntry["protocol"],
    market: row.market,
    collateralAsset: row.collateral_asset,
    debtAsset: row.debt_asset,
    marketId: row.market_id,
    consentVersion: row.consent_version,
    consentText: row.consent_text,
    signature: row.signature,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toReceipt(row: ReceiptRow): Receipt {
  return {
    txHash: row.tx_hash,
    logIndex: row.log_index,
    chainId: row.chain_id,
    blockNumber: row.block_number,
    borrower: row.borrower,
    keeper: row.keeper,
    protocol: row.protocol,
    market: row.market,
    debtAsset: row.debt_asset,
    debtSymbol: row.debt_symbol,
    debtDecimals: row.debt_decimals,
    collateralAsset: row.collateral_asset,
    collateralSymbol: row.collateral_symbol,
    debtRepaid: row.debt_repaid,
    collateralSeized: row.collateral_seized,
    profit: row.profit,
    refund: row.refund,
    ownerFee: row.owner_fee,
    explorerUrl: row.explorer_url,
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export function listRegistry(): RegistryEntry[] {
  const rows = getDb().prepare("SELECT * FROM registry_entries ORDER BY created_at").all() as unknown as RegistryRow[];
  return rows.map(toRegistryEntry);
}

export function listActiveRegistry(): RegistryEntry[] {
  const rows = getDb()
    .prepare("SELECT * FROM registry_entries WHERE active = 1 ORDER BY created_at")
    .all() as unknown as RegistryRow[];
  return rows.map(toRegistryEntry);
}

export function listRegistryForWallet(wallet: string): RegistryEntry[] {
  const rows = getDb()
    .prepare("SELECT * FROM registry_entries WHERE lower(wallet) = lower(?) ORDER BY created_at")
    .all(wallet) as unknown as RegistryRow[];
  return rows.map(toRegistryEntry);
}

export function saveRegistryEntry(entry: RegistryEntry): RegistryEntry {
  const now = new Date().toISOString();
  const db = getDb();
  const existing = db.prepare("SELECT created_at FROM registry_entries WHERE id = ?").get(entry.id) as
    | { created_at: string }
    | undefined;
  db.prepare(
    `INSERT INTO registry_entries (
       id, wallet, chain_id, protocol, market, collateral_asset, debt_asset, market_id,
       consent_version, consent_text, signature, active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       active = 1,
       consent_version = excluded.consent_version,
       consent_text = excluded.consent_text,
       signature = excluded.signature,
       updated_at = excluded.updated_at`,
  ).run(
    entry.id,
    entry.wallet,
    entry.chainId,
    entry.protocol,
    entry.market,
    entry.collateralAsset,
    entry.debtAsset,
    entry.marketId,
    entry.consentVersion,
    entry.consentText,
    entry.signature,
    existing?.created_at ?? entry.createdAt ?? now,
    now,
  );
  return { ...entry, createdAt: existing?.created_at ?? entry.createdAt ?? now, updatedAt: now };
}

export function removeRegistryEntry(id: string, wallet: string): boolean {
  const result = getDb()
    .prepare("DELETE FROM registry_entries WHERE id = ? AND lower(wallet) = lower(?)")
    .run(id, wallet);
  return Number(result.changes) > 0;
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

export function listReceipts(): Receipt[] {
  const rows = getDb()
    .prepare("SELECT * FROM receipts ORDER BY created_at DESC, log_index DESC")
    .all() as unknown as ReceiptRow[];
  return rows.map(toReceipt);
}

export function listReceiptsForWallet(wallet: string): Receipt[] {
  const rows = getDb()
    .prepare("SELECT * FROM receipts WHERE lower(borrower) = lower(?) ORDER BY created_at DESC, log_index DESC")
    .all(wallet) as unknown as ReceiptRow[];
  return rows.map(toReceipt);
}

export function addReceipt(receipt: Receipt): { receipt: Receipt; added: boolean } {
  const db = getDb();
  const existing = db
    .prepare("SELECT 1 AS found FROM receipts WHERE lower(tx_hash) = lower(?) AND log_index = ?")
    .get(receipt.txHash, receipt.logIndex);
  if (existing) return { receipt, added: false };
  db.prepare(
    `INSERT INTO receipts (
       tx_hash, log_index, chain_id, block_number, borrower, keeper, protocol, market,
       debt_asset, debt_symbol, debt_decimals, collateral_asset, collateral_symbol,
       debt_repaid, collateral_seized, profit, refund, owner_fee, explorer_url, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    receipt.txHash,
    receipt.logIndex,
    receipt.chainId,
    receipt.blockNumber,
    receipt.borrower,
    receipt.keeper,
    receipt.protocol,
    receipt.market,
    receipt.debtAsset,
    receipt.debtSymbol,
    receipt.debtDecimals,
    receipt.collateralAsset,
    receipt.collateralSymbol,
    receipt.debtRepaid,
    receipt.collateralSeized,
    receipt.profit,
    receipt.refund,
    receipt.ownerFee,
    receipt.explorerUrl,
    receipt.createdAt,
  );
  return { receipt, added: true };
}

export function computeStats(receipts: Receipt[]): Stats {
  const totals = new Map<string, { symbol: string; decimals: number; amount: bigint }>();
  const wallets = new Set<string>();

  for (const r of receipts) {
    wallets.add(r.borrower.toLowerCase());
    const key = `${r.debtSymbol}:${r.debtDecimals}`;
    const current = totals.get(key) ?? { symbol: r.debtSymbol, decimals: r.debtDecimals, amount: 0n };
    try {
      current.amount += BigInt(r.refund);
    } catch {
      // Ignore malformed records; they were validated on write.
    }
    totals.set(key, current);
  }

  return {
    walletsProtected: wallets.size,
    receiptCount: receipts.length,
    totalRefunded: [...totals.values()].map((t) => ({
      symbol: t.symbol,
      decimals: t.decimals,
      amount: t.amount.toString(),
    })),
  };
}

// ---------------------------------------------------------------------------
// Waitlist
// ---------------------------------------------------------------------------

export interface WaitlistEntry {
  id: number;
  contact: string;
  contactType: "email" | "wallet";
  consentVersion: string;
  consentText: string;
  createdAt: string;
}

// The waitlist lives in Postgres when WAITLIST_DATABASE_URL is set (durable on a
// host with an ephemeral disk), and in the SQLite file otherwise.
export async function waitlistCount(): Promise<number> {
  if (waitlistStore() === "postgres") return pgWaitlistCount();
  const row = getDb().prepare("SELECT COUNT(*) AS count FROM waitlist").get() as { count: number };
  return Number(row.count);
}

export async function addWaitlistEntry(input: {
  contact: string;
  contactType: "email" | "wallet";
  consentVersion: string;
  consentText: string;
}): Promise<{ added: boolean; count: number }> {
  if (waitlistStore() === "postgres") return pgAddWaitlistEntry(input);
  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO waitlist (contact, contact_type, consent_version, consent_text, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(contact) DO NOTHING`,
    )
    .run(input.contact, input.contactType, input.consentVersion, input.consentText, new Date().toISOString());
  const row = db.prepare("SELECT COUNT(*) AS count FROM waitlist").get() as { count: number };
  return { added: Number(result.changes) > 0, count: Number(row.count) };
}

export function listWaitlist(): WaitlistEntry[] {
  const rows = getDb().prepare("SELECT * FROM waitlist ORDER BY id").all() as unknown as WaitlistRow[];
  return rows.map((r) => ({
    id: r.id,
    contact: r.contact,
    contactType: r.contact_type as "email" | "wallet",
    consentVersion: r.consent_version,
    consentText: r.consent_text,
    createdAt: r.created_at,
  }));
}

// ---------------------------------------------------------------------------
// Bot heartbeats
// ---------------------------------------------------------------------------

export interface Heartbeat {
  id: number;
  botName: string;
  chainId: number | null;
  status: string;
  detail: string;
  createdAt: string;
}

export function recordHeartbeat(input: {
  botName: string;
  chainId?: number | null;
  status: string;
  detail?: string;
}): Heartbeat {
  const createdAt = new Date().toISOString();
  const db = getDb();
  const result = db
    .prepare("INSERT INTO bot_heartbeats (bot_name, chain_id, status, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(input.botName.slice(0, 64), input.chainId ?? null, input.status.slice(0, 64), (input.detail ?? "").slice(0, 500), createdAt);
  // Keep the table small: only the last 500 heartbeats.
  db.prepare("DELETE FROM bot_heartbeats WHERE id < (SELECT MAX(id) FROM bot_heartbeats) - 500").run();
  return {
    id: Number(result.lastInsertRowid),
    botName: input.botName,
    chainId: input.chainId ?? null,
    status: input.status,
    detail: input.detail ?? "",
    createdAt,
  };
}

export function latestHeartbeat(): Heartbeat | null {
  const row = getDb().prepare("SELECT * FROM bot_heartbeats ORDER BY id DESC LIMIT 1").get() as
    | HeartbeatRow
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    botName: row.bot_name,
    chainId: row.chain_id,
    status: row.status,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

export async function botStats() {
  const db = getDb();
  const receipts = listReceipts();
  const registryActive = (db.prepare("SELECT COUNT(*) AS count FROM registry_entries WHERE active = 1").get() as { count: number }).count;
  return {
    stats: computeStats(receipts),
    registryActive: Number(registryActive),
    waitlistCount: await waitlistCount(),
    latestHeartbeat: latestHeartbeat(),
  };
}
