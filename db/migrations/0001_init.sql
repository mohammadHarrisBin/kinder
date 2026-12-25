-- Kinder round 2 schema: registry, receipts, waitlist, bot heartbeats.

CREATE TABLE IF NOT EXISTS registry_entries (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('aave-v3', 'morpho')),
  market TEXT NOT NULL,
  collateral_asset TEXT NOT NULL DEFAULT '',
  debt_asset TEXT NOT NULL DEFAULT '',
  market_id TEXT NOT NULL DEFAULT '',
  consent_version TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  signature TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_registry_wallet ON registry_entries (wallet, active);
CREATE INDEX IF NOT EXISTS idx_registry_chain ON registry_entries (chain_id, active);

CREATE TABLE IF NOT EXISTS receipts (
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  borrower TEXT NOT NULL,
  keeper TEXT NOT NULL,
  protocol TEXT NOT NULL,
  market TEXT NOT NULL,
  debt_asset TEXT NOT NULL,
  debt_symbol TEXT NOT NULL,
  debt_decimals INTEGER NOT NULL,
  collateral_asset TEXT NOT NULL,
  collateral_symbol TEXT NOT NULL,
  debt_repaid TEXT NOT NULL,
  collateral_seized TEXT NOT NULL,
  profit TEXT NOT NULL,
  refund TEXT NOT NULL,
  owner_fee TEXT NOT NULL,
  explorer_url TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);

CREATE INDEX IF NOT EXISTS idx_receipts_borrower ON receipts (borrower, created_at);
CREATE INDEX IF NOT EXISTS idx_receipts_created ON receipts (created_at);

CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact TEXT NOT NULL UNIQUE,
  contact_type TEXT NOT NULL CHECK (contact_type IN ('email', 'wallet')),
  consent_version TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_heartbeats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_name TEXT NOT NULL,
  chain_id INTEGER,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_heartbeats_created ON bot_heartbeats (created_at);
