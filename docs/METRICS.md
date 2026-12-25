# Metrics to watch after launch

Four numbers. All of them come from the registry SQLite database (`KINDER_DB_PATH`,
in Docker at `/data/kinder.db`). No extra analytics tool is needed.

Current values below are from the test database on 2026-12-22. All receipts are test
receipts; none are real money.

| # | Number | Where it comes from | Public API | Current value |
| --- | --- | --- | --- | --- |
| 1 | **Sign ups** | `waitlist` table (one row per email or wallet) | `GET /api/waitlist` -> `count` | 0 |
| 2 | **Opted-in positions** | `registry_entries` where `active = 1` | `GET /api/status` -> `positionsWatched` | 1 (Base Sepolia, Aave v3) |
| 3 | **Liquidations with cashback** | rows in `receipts` (one row per liquidation event) | `GET /api/status` -> `liquidationsDone` | 3 (all fork test, chain 31338; 0 on public testnet) |
| 4 | **Total cashback paid** | sum of `refund` in `receipts`, grouped by token; raw units divided by 10^`debt_decimals` | `GET /api/receipts` -> `stats.totalRefunded` | 152.061827 USDC (all fork test; 0 on public testnet) |

## SQL for each number

Open the database with `sqlite3 /data/kinder.db` (or `node` with `node:sqlite`).

### 1. Sign ups

```sql
SELECT COUNT(*) AS sign_ups FROM waitlist;

-- email vs wallet
SELECT contact_type, COUNT(*) AS n FROM waitlist GROUP BY contact_type;

-- newest first
SELECT contact_type, created_at FROM waitlist ORDER BY created_at DESC LIMIT 20;
```

Watch: sign ups with no opt-in position. The useful next step is a follow-up email
with the testnet steps.

### 2. Opted-in positions

```sql
SELECT chain_id, protocol, COUNT(*) AS positions
FROM registry_entries
WHERE active = 1
GROUP BY chain_id, protocol;

-- removed positions (opt-out)
SELECT COUNT(*) AS removed FROM registry_entries WHERE active = 0;
```

Watch: active positions per chain and protocol, and how many people remove a position.
Base Sepolia is chain `84532`; the local fork is `31338` (test only, not a user).

### 3. Liquidations with cashback

```sql
SELECT chain_id, COUNT(*) AS liquidations, COUNT(DISTINCT tx_hash) AS transactions
FROM receipts
GROUP BY chain_id;

-- newest
SELECT tx_hash, borrower, refund, owner_fee, debt_symbol, created_at
FROM receipts ORDER BY created_at DESC LIMIT 20;
```

Watch: liquidations on the real testnet (`chain_id = 84532`) separately from fork
receipts (`chain_id = 31338`). Both are test funds until mainnet is live. A receipt is
written only after the bot sees `LiquidationExecuted` in the mined transaction.

### 4. Total cashback paid

`refund` is stored as a raw token-unit string (USDC has 6 decimals, so `59063487` =
59.063487 USDC).

```sql
SELECT
  chain_id,
  debt_symbol,
  debt_decimals,
  COUNT(*) AS n,
  SUM(CAST(refund AS INTEGER)) AS raw_units
FROM receipts
GROUP BY chain_id, debt_symbol, debt_decimals;
```

Divide `raw_units` by `10 ^ debt_decimals` for the token amount. Use the same split
for `profit` and `owner_fee` if you want the full economics:

```sql
SELECT
  chain_id,
  debt_symbol,
  SUM(CAST(refund AS INTEGER)) AS refund_raw,
  SUM(CAST(owner_fee AS INTEGER)) AS fee_raw,
  SUM(CAST(profit AS INTEGER)) AS profit_raw
FROM receipts
GROUP BY chain_id, debt_symbol;
```

## Notes

- The database is the reporting store. The chain is the source of truth: each receipt
  row matches one `LiquidationExecuted` event (`tx_hash`, `log_index`).
- Fork receipts (chain `31338`) are proof-of-flow tests. Do not count them as user
  traction. Filter by `chain_id = 84532` for Base Sepolia testnet, or by the mainnet
  chain id once it exists.
- Back up `/data/kinder.db` before reading long-term numbers, and take a weekly copy
  off the host (see `docs/RUNBOOK.md`).
