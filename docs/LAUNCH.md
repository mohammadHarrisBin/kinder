# Launch readiness

Status: **testnet stage, deployed on Base Sepolia**. Round 5 proved the full money
path (real refund in the same transaction) on a local fork of Base Sepolia; see
section 1c. Round 6 fixed the small-loan close size and added a minimum profit guard
(both proved on the fork; see section 1d) and added the Docker setup, health endpoint,
uptime guide and runbook. Contracts are unaudited. No mainnet deployment. No real
money. Mainnet is not live. This page lists what is done, what is blocked, and what
the owner must do before a mainnet launch.

## Launch checklist (round 6)

Done in this repo (testnet only, no real money):

- [x] Contracts deployed on Base Sepolia (round 4); 26 Hardhat tests passing.
- [x] Full money path proved on a Base Sepolia fork with real contracts: 50% close
  (1,103.18 USDC debt repaid, 59.06 USDC cashback in the same tx) and in round 6 both
  close sizes (large 50% close, small 100% close, cashback in the same tx).
- [x] Bot close-size fix for small loans (under $2,000 closes 100%; dust-safe skip).
- [x] Minimum profit guard with config value `bot.minNetProfitWei`.
- [x] Bot unit tests (`npm run test:bot`, 11 passing).
- [x] One `Dockerfile` for site + bot, `docker-compose.yml` with a persistent database
  volume, `/api/health`, `.env.production.example`.
- [x] Uptime alert guide (`docs/UPTIME.md`) and plain-words runbook (`docs/RUNBOOK.md`).
- [x] Marketing drafts refreshed with the real proof, Base Sepolia addresses and the
  line that mainnet is not live yet.
- [x] Site on :3000, bot in dry run against Base Sepolia, typecheck/build/tests green.

Owner only (not done; blocks mainnet with real money):

- [ ] Name check (trademark, domain, handles).
- [ ] Domain and HTTPS.
- [ ] Legal read in Singapore (written opinion).
- [ ] Independent audit of the four contracts.
- [ ] Mainnet deploy (owner wallet / multisig) and BaseScan verification.
- [ ] Top up test ETH for the testnet bot wallet.
- [ ] Own RPC URL (Base Sepolia now; Base mainnet before launch).

## 1. What is done (and checked)

### Contracts (`contracts/`)

| Piece | State | Checked by |
| --- | --- | --- |
| `KinderLiquidator` | Flash loan liquidate, profit split (50/50 default), refund to borrower, owner fee, allowed markets/routers, owner limits | 26 Hardhat tests, local demo |
| `AaveV3Adapter` | Real `liquidationCall`, default path (underlying) and aToken path (`Pool.withdraw`), unused debt returned | tests with mock Aave pool, local demo (mock) |
| `MorphoAdapter` | Real Morpho Blue `liquidate` (shares, virtual shares, market health factor from `position`/`market`/oracle), unused debt returned, owner-settable market params | tests with `MockMorpho`, local Morpho demo |
| `UniswapV3SwapAdapter` | Real SwapRouter02 `exactInputSingle` + QuoterV2 live quote; two output floors (flash loan + premium, quote minus max slippage); revert rolls back the whole transaction | tests incl. slippage revert, local demo |
| Mocks | Mock Aave pool, Mock Morpho (+ oracle), Mock Uniswap router/quoter, MockRouter, MockFlashLender, MockERC20 | tests and local chain only |

`npm run test:contracts`: **26 passing** (Aave mock path, Aave real path, Morpho real path).

### Bot (`bot/src/`)

- Step logs (`step=registry`, `step=health`, `step=liquidate`, `step=receipt`, `step=heartbeat`, `step=config`, `step=paused`).
- Heartbeat to `POST /api/bot/heartbeat` (authenticated), stats at `GET /api/bot/stats`.
- Execution paths: local mock (Aave and Morpho), Base Sepolia Aave (`mode=aave-v3`), Base Sepolia Morpho (`mode=morpho`).
- **Safety switches** in `config/owner.config.json` under `bot`:
  - `paused` (bool): no health checks, no liquidations. Env `KINDER_BOT_PAUSED=1` also turns it on.
  - `dryRun` (bool): plans and logs what it would do, sends no transaction. Env `KINDER_BOT_DRY_RUN=1` also turns it on.
  - `maxPerTxWei` (string): cap on `debtToCover` for one liquidation, in the debt asset's smallest unit.
  - `maxDailyVolumeWei` (string): rolling 24 hour cap on total debt repaid per chain and debt asset, counted from saved receipts.
- **Refuses to run** when `config/owner.config.json`, `config/chains.json` or any `deployments/*.json` file is missing a required value (`ConfigError`, exit code 1 at startup). Checked with a deliberately broken config and a deliberately broken deployment file.
- Verified on the local chain: dry run, pause, per-transaction cap and daily cap each blocked the liquidation and sent no transaction; the real pass then liquidated and refunded.
- **Round 5 hardening:**
  - Read-only RPC and API calls retry with exponential backoff (`withRetry`; env `RPC_RETRIES` default 4, `RPC_RETRY_BASE_MS` default 800, `RPC_CALL_DELAY_MS` default 120). Writes (the liquidation transaction) are never retried.
  - In-pass duplicate entries for the same position are skipped.
  - Per-position cooldown (`bot.cooldownMs`, default 600000 ms = 10 min) from saved receipts and process memory; logs `skipped=cooldown`.
  - Fresh health read right before sending: logs `skipped=healthy-on-recheck` and sends nothing.
  - Clearer logs: `mode=`, `tx=`, `block=`, `status=mined`, `gasUsed=`, `healthAfter=`, heartbeat includes `dryRun=`.
  - `BOT_INTERVAL_MS` is validated; the poll interval comes from `bot.intervalMs` (15000) unless the env var is set.
  - Flash loan premium is rounded up for the real Aave path so `minSwapOutput` always covers `owed` (a floor below `owed` reverts `MinOutputTooLow`).
  - **Round 6 close size and profit guard** (fixed the round 5 known limit):
    - The bot reads the Aave reserve state (collateral aToken balance, variable debt), reserve config (decimals, liquidation bonus), asset prices, account totals, and the close-factor constants when the Pool exposes them. `bot/src/risk.js` mirrors Aave v3.3 `LiquidationLogic`: 100% close when HF <= 0.95 or the reserve collateral or debt is under about $2,000 (base 2000e8), else the default close factor (50% of total debt), clamped so a partial close never trips `MustNotLeaveDust`. If the close would leave dust it logs `skipped=dust` and sends nothing. Full closes add a 0.10% buffer so slight interest accrual still yields full repayment (unused debt is returned by the adapter).
    - Minimum profit guard: before sending, the bot quotes the swap output on Uniswap QuoterV2 (read with `eth_call`), subtracts the repaid amount, the ceil flash loan premium and the gas cost (gas estimate with 20% margin, `maxFeePerGas`, WETH price from the Aave oracle converted to debt units), and compares with `bot.minNetProfitWei` (plan default `"500000"` = 0.5 USDC for 6-decimal markets). Below that: `skipped=min-profit`. A failed quote: `skipped=profit-check-failed`. The borrower still gets 50% of the profit after these costs.
    - Unit tests: `bot/test/risk.test.mjs` (11 passing): small loan 100%, large loan 50%, HF <= 0.95 full close, reserve debt < $2,000 full close, dust clamp and dust skip, Aave limits override defaults, profit guard positive / zero / negative after gas / below minimum profit.
    - Proven on the fork (section 1d): large loan closed 50%, small loan closed 100% with full repayment and cashback in the same transaction.
    - Note: the local mock path and the Morpho path keep their existing plan; the profit guard applies to the real Aave path.

### Data and site

- SQLite (`node:sqlite`), `db/migrations/0001_init.sql`, tables `registry_entries`, `receipts`, `waitlist`, `bot_heartbeats`, `schema_migrations`. `npm run db:migrate`, `npm run db:seed`.
- Bot auth on `POST /api/receipts`, `GET /api/bot/stats`, `POST /api/bot/heartbeat` (401 without or with wrong secret; 503 if server secret unset). Signed consent and signed removal still checked.
- Landing page: how it works, waitlist (email or wallet, consent checkbox, thank-you state, count), live receipts, trust and risks.
- Registry page: Aave v3 + Morpho, required assets, Base Sepolia pool helper, signed consent, refund history.
- Public **`/demo` page**: walks through the real recorded local runs (Aave v3 and Morpho) with the real numbers: health factor falling, the four safety checks, each step of the transaction, refund paid. No wallet needed. Data comes from `data/demo-run.json` and `data/demo-run-morpho.json`, written by `npm run demo` and `npm run demo:morpho`.
- Marketing drafts in `marketing/` (X thread of 8 posts, 3 Farcaster casts, waitlist email, LinkedIn post, 5 cold DMs), each with a note at the top that they are drafts for the owner's own accounts.

### Checks run in this repo

- `npm run typecheck`, `npm run build`, `npm run test:contracts` (26 passing).
- `npm run demo` and `npm run demo:morpho` on a fresh local chain.
- Bot config refusal test (broken owner config and broken deployment file).

## 1b. Round 4: live Base Sepolia run (real testnet, no real money)

Deployed from the throwaway test wallet `0x75501dE95EdA8bbf352Df9B1b0f92eF65B54E91c`
with the free public RPC `https://sepolia.base.org` (chain 84532). No Alchemy key was
needed. Addresses and tx hashes are recorded in `deployments/base-sepolia.json`.

| Contract | Address | Deploy tx | Block |
| --- | --- | --- | --- |
| `KinderLiquidator` | `0xA2F62DE90A95719448ac74F5bAf9710caaA96664` | `0x8a266242e0300d05769c0d23202417c8007104c82b3c2af3a5c73ba9c0fcc5ac` | 75035902 |
| `AaveV3Adapter` | `0x972959822720005299Fb393CBa14756eE299dD38` | `0xc4b070b608c606cd931f7c7bfd0656d85af00b1cfde231dd28d0989c710cef59` | 75035889 |
| `UniswapV3SwapAdapter` | `0xCD21419bCCDcC0B82F87Cc838e0849095ae19139` | `0xb9265db1dee650aa430a3b5b4c5718de16b9acb5307a448a2ec4550f769c0c8a` | 75035898 |

Setup transactions after deploy:

- `setMarketAllowed(AaveV3Adapter)` tx `0xfcb83ac49bea9ffc05e4b0770b7756be153900856f0fe5bdb0f70f4dfb0ae6f4`, block 75035906.
- `setRouterAllowed(UniswapV3SwapAdapter)` tx `0xf33ed715be27bc4152da94801c668794eb6104fa0030f09037a565f5d74c2c32`, block 75035909.

All 5 deploy transactions have status 1. On-chain checks (`npm run verify:base-sepolia`):
chain 84532, bytecode at all three addresses (5043 / 3026 / 2979 bytes), owner
`0x75501dE9...E91c`, `flashLender` = Aave v3 Pool
`0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27`, `refundShareBps` = 5000, adapter
allowed as market = true, Uniswap adapter allowed as router = true.

External checks:

- Aave v3 Pool, data provider, oracle and the Uniswap v3 router/quoter in
  `config/owner.config.json` match the official Aave address book and Uniswap
deployments page for Base Sepolia. No address needed a fix.
- BaseScan Sepolia shows each address as a contract created by `0x75501dE9...E91c`
  (the liquidator page lists both setup transactions).
- Source verification: `exact_match` on Sourcify for all three contracts and verified
  on Base Sepolia Blockscout (`scripts/verify-sourcify.mjs`). BaseScan source
  verification needs an Etherscan API key; the keyless shared submission limit was
  reached during this run. The bytecode is confirmed from the RPC either way.
- Morpho adapter was skipped: `networks["84532"].morphoMarket` is empty.

Real position and bot dry run:

- `npm run e2e:base-sepolia` minted 500 test USDC and 100 test USDT from the open Aave
  Base Sepolia faucet (`0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc`), approved the
  Pool, supplied 100 USDC, and borrowed 25 USDT (variable). All 5 transactions status 1.
  Aave account data: collateral 99.978 USD, debt 24.975 USD, health factor 3.4427.
- The position was registered through `POST /api/registry` with the wallet's signed
  consent: entry `d68785f17078ea10ce85380f`, chain 84532, Aave v3, collateral USDC
  `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`, debt USDT
  `0x0a215D8ba66387DCA84B284D18c3B4ec3de6E54a`.
- Bot in dry run (`KINDER_BOT_DRY_RUN=1 node bot/src/index.js`) against the public RPC:
  `step=registry entries=1`, `step=health wallet=0x7550... chain=84532 protocol=aave-v3 ok=true healthFactor=3442697120339923434 status=healthy`.
  It did not send a transaction (dry run, and the position is healthy).
- Heartbeat accepted: `GET /api/bot/stats` with the secret shows `latestHeartbeat`
  `status=alive`, detail `positions=1 liquidated=0 would=0 skipped=0 errors=0`.
  Without the secret it returns 401.
- Test wallet after deploy and the position: **0.00197938932249977 ETH** (0.002 ETH
  start, 20,610,677,500,230 wei spent on 10 transactions).

**Known limits:** the public RPC `https://sepolia.base.org` is rate limited and not
for production. Replace it with your own provider for regular use.

### Not verified (honest limits)

- No live liquidation on Base Sepolia yet: the test position is healthy (3.44), and
  the bot ran in dry run only. The liquidation, swap and refund path is verified on
  the local chain with mocks and in the Hardhat tests, not on real Aave funds.
- The real Morpho path needs one real Morpho market's parameters filled by the owner
  (see below). Until then `npm run deploy:base-sepolia` skips the Morpho adapter.
- BaseScan source verification is not done (needs an Etherscan API key). Sourcify and
  Blockscout both verified the three contracts.
- The /demo recordings are from the local test chain with mock tokens. They are
  labelled as such on the page.

## 1c. Round 5: full money path on a Base Sepolia fork (real refund)

### Why the public testnet cannot be pushed unhealthy (honest blocker)

- Aave Base Sepolia price feeds are Chainlink `EACAggregatorProxy` contracts backed by
  `AccessControlledOffchainAggregator` feeds owned by Chainlink
  (`0xbb7600Cbbe8D7923eb83dbD3A5926eE4cb20AC43`). There is no public way to post a
  new price. The feeds update on their own schedule only.
- Borrowing at the max LTV always leaves a health factor above 1.00: at the LTV limit
  the buffer is `liquidationThreshold / LTV`. The smallest buffer on the testnet
  reserves is about 1.8% (WETH 85% / 83.5%; WBTC 83% / 81.5%).
- Interest accrual at the max utilization adds less than 1% per day. That is far too
  slow to move a health factor from about 1.02 to below 1.00.
- Moving collateral out fails the Aave health check. The faucet only mints test
  tokens; it does not change prices or LTVs.
- The WBTC supply cap on Base Sepolia is also full (174.99993 of 175 WBTC), so a new
  WBTC collateral supply reverts with `SupplyCapExceeded()`.

So the full money path was run on a local fork of Base Sepolia with the real Kinder
contracts and the real Aave v3 + Uniswap v3 state, instead of faking a testnet result.

### Fork setup (chain 31338, RPC `http://127.0.0.1:8546`)

- Fork source: `https://sepolia.base.org` at block 75062263; started with
  `npm run node:fork` (Hardhat node, chain id 31338).
- Borrower: Hardhat account #1 (`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`), fork
  only. It already held 1 WBTC on the fork, so no faucet mint was needed.
- Fork-only admin changes (impersonating the Aave pool admin
  `0x956DE559DFc27678FD69d4f49f485196b50BDD0F`; not possible on public testnet):
  - `PoolConfigurator.setSupplyCap(WBTC, 200)` tx
    `0x30a70b03e5ecd64735a9f526ffb29d3570f646539675b8ccf56924b7c22009bc` (block 75062265).
  - `MockAggregator` deployed at `0x0303C59914148aD1a304a574722F06F937DC3ADD` with
    WBTC at 43,296.38 USD (Chainlink price 45,336.52 USD, -4.5%).
  - `AaveOracle.setAssetSources([WBTC], MockAggregator)` tx
    `0xc77b3eb30c102f76302b0812668a420bcf3d3de4df1c2dbc7f28d29d62ec432a` (block 75062269).
- Borrower position on the fork: 0.06 WBTC collateral (tx
  `0x01dbb40d1a72eaf5460ccaae2700bb14a0c8041f8f82e7ac0f3a6aa6bbf5901b`), borrowed
  2,205.871049 USDC variable debt at the LTV limit (tx
  `0xbd372d823c90682fd598b2d5a1f6ecfc4884fbc8c41f0a16bb0aff84e101c2b6`). Health
  factor 1.0235 before the price drop, 0.9775 after.
- Registered through `POST /api/registry` with the borrower's signed consent (entry
  id `e9fd19fdbbead1af9408521f`, chain 31338).

### Liquidation (real bot, no dry run)

- Bot log: `step=liquidate ... chain=31338 ... mode=aave-v3 debtToCover=1103178224
  minProfit=0 minSwapOutput=1103729814`, tx sent, mined, receipt saved.
- Liquidation tx: `0x68cbf1f394a1ea4382503be5600b53f018c830368279cf2f91ec0d4087494500`
  (block 75062270, status 1, gas used 746,715, gas cost 0.000748004868770565 fork ETH).

| Item | Before | After | Change |
| --- | --- | --- | --- |
| Borrower USDC | 2,206.356446 | 2,265.419933 | +59.063487 |
| Owner USDC | 400.000000 | 459.063488 | +59.063488 |
| Liquidator USDC | 0 | 0 | 0 |

- Event: debt repaid 1,103.178224 USDC; collateral seized 0.02662041 WBTC; profit
  118.126975 USDC; refund 59.063487 USDC (50%); owner fee 59.063488 USDC.
- Health factor after: 1.0834.
- Checks in `scripts/fork-verify.mjs`: tx status 1, refund = half of profit, refund +
  owner fee = profit, borrower delta = refund, owner delta = fee, liquidator delta 0,
  receipt matches event. All true. Output saved in `data/fork-proof.json`.
- Receipt is in `registry/kinder-base-sepolia.db` and shown on the landing page
  receipts table (tagged "Fork test", no explorer link) and `/api/receipts`.

### Double-liquidation guard

After the first liquidation, the mock WBTC price was lowered again on the fork and
the fork entry was re-registered. The bot logged `skipped=cooldown
lastLiquidation=2026-12-22T10:13:22.619Z cooldownMs=600000` and sent no transaction.
The fork registry entry was then removed with a signed DELETE. The registry now holds
only the real Base Sepolia entry `d68785f17078ea10ce85380f`; the fork receipt stays.

### Site ready for first users (round 5)

- `GET /api/status` (public): bot alive, last heartbeat age, dry run flag, positions
  watched, liquidations done. The landing page shows a status panel with these values.
- Landing hero uses the latest receipt or dashes; the fake fallback numbers are gone.
- Worked example section uses the fork receipt numbers (collateral, debt, price drop,
  debt repaid, collateral seized, swap output, flash loan fee, profit, refund split).
- Receipts table tags each row with its network; only Base Sepolia rows have explorer
  links.
- Trust section starts with "Testnet only. No mainnet. No audit yet." and states what
  is proven and what is not.
- Registry page shows only chains that are live and not local/fork; the fork and
  local chains are hidden. Default network is Base Sepolia. The "Fill the ... Aave v3
  Pool address" button fills the real pool; "Fill the local test market" only appears
  on the local chain. A not-connected visitor sees the 4 opt-in steps and the exact
  consent text (with a wallet placeholder).
- Tests after round 5: typecheck, build, 26 contract tests; bot live on the fork and
  in dry run against the real chain; site screenshots in `screenshots/15-*` and
  `screenshots/16-*`.

### What is proven now / what is not

Proven: the real contracts liquidated a real Aave v3 position on forked Base Sepolia
state, swapped the collateral on Uniswap v3, repaid the Aave flash loan, and paid the
borrower 50% of the profit in the same transaction.

Not proven: a live liquidation on the public Base Sepolia testnet (blocked as above),
a live Morpho liquidation, and anything on mainnet (not deployed). The fork proof is a
local test, not a public testnet transaction.

Wallet: the test wallet `0x75501dE95EdA8bbf352Df9B1b0f92eF65B54E91c` spent nothing in
round 5 (all fork transactions used fork ETH). Balance: **0.00197938932249977 ETH**.

## 1d. Round 6: both close sizes on a Base Sepolia fork, plus run-for-real files

### Why a second fork proof

Round 5 liquidated only a large loan (0.06 WBTC / ~$2,200 debt, 50% close). Aave v3.3
reverts partial closes with `MustNotLeaveDust` when the reserve debt or collateral is
under $2,000 (a partial close must leave at least $1,000 of each). Round 6 set up both
sizes on a fresh fork of Base Sepolia (chain 31338, RPC `http://127.0.0.1:8546`, fork
block 75084153, real Kinder contracts and real Aave v3 + Uniswap v3 state):

- **Large loan** (Hardhat #1 `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`): 0.06 WBTC
  collateral (2,605.87 USD), 2,212.74 USDC debt. HF 1.0235 before the price drop,
  0.9775 after. Both reserve sides over $2,000 and HF > 0.95, so Aave allows only
  the default 50% close.
- **Small loan** (Hardhat #2 `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC`): 0.02 WBTC
  collateral (868.62 USD), 737.58 USDC debt. HF 1.0235 -> 0.9775. Reserve debt and
  collateral under $2,000, so Aave allows a 100% close (a 50% close would revert).
- Fork-only admin steps (impersonating the Aave pool admin; not possible on public
testnet): `setSupplyCap(WBTC, 200)` tx
  `0x67b9539b861968d7430743d470a5eebf57f26192aefc3c7f81327418485b643a`, and
  `AaveOracle.setAssetSources([WBTC], MockAggregator)` tx
  `0xddf6caa1ccaf00a0c8f8fd6afaa4b59333af83139e6364b3878f7d7a305ece68` with
  `MockAggregator` at `0x755dEa229D942584B144F7A7645600aa9EFc2d30` (WBTC -4.5%).
- Setup script: `scripts/fork-setup.mjs` (two positions, writes
  `data/fork-proof-before.json`); verifier: `scripts/fork-verify.mjs` (writes
  `data/fork-proof.json`).

### Liquidation results (real bot, no dry run)

| Item | Large loan (50% close) | Small loan (100% close) |
| --- | --- | --- |
| Bot plan | `closeFactorBps=5000` | `closeFactorBps=10000` |
| Liquidation tx (fork) | `0xbfac390532509841f0f661457677c4e6199b47e6813d91791d533d2907c078eb` | `0x8e890de1cd0bc2e5f805d63ede8aea1af2aefbad5ed25de61e6a6c5bd5b2f685` |
| Block / gas used | 75084164 / 746,715 | 75084165 / 737,596 |
| Debt repaid | 1,106.611245 USDC | **737.740840 USDC (all of it)** |
| Debt after | 1,106.611276 USDC (still open) | **0** (closed) |
| Collateral seized | 0.02662041 WBTC | 0.01774695 WBTC |
| Profit | 114.692238 USDC | 71.304442 USDC |
| Borrower cashback (50%, same tx) | **57.346119 USDC** | **35.652221 USDC** |
| Owner fee | 57.346119 USDC | 35.652221 USDC |
| Health factor after | 1.0834 | closed (max value) |

Checks in `fork:verify` (all true): tx status 1; refund = half of profit; refund +
owner fee = profit; borrower balance delta = refund in the same tx; receipt matches
event; small loan debt after = 0 and repaid >= debt before; large loan still has debt
and repaid ≈ half; owner USDC delta (400 -> 492.998340) = sum of fees; liquidator
USDC delta 0. Both fork receipts are saved in the test DB and shown on the landing
page (tagged "Fork test"); both fork registry entries were then removed with signed
DELETEs. The registry again holds only the real Base Sepolia entry
`d68785f17078ea10ce85380f`.

### Run-for-real files added in round 6

- `Dockerfile` (multi-stage, `node:22-bookworm-slim`): builds the site, installs
  production deps, runs `scripts/start-all.mjs` (site first, waits for `/api/health`,
  then the bot). `KINDER_DB_PATH=/data/kinder.db`; named volume `kinder-data:/data`.
- `docker-compose.yml`: one service `kinder`, `env_file: .env.production`, port 3000,
  persistent volume, health check on `/api/health`, `restart: unless-stopped`.
- `.dockerignore`, `.env.production.example` (env list, no secrets), `deployments/.gitkeep`.
- `app/api/health/route.ts`: HTTP 200 with `{"ok":true,"database":"ok",...}` when the
  site and SQLite work, HTTP 503 when the database fails; includes `bot.alive`,
  `positionsWatched`, `liquidationsDone`.
- `docs/UPTIME.md`: free uptime checker guide (`/api/health` and `/api/status` keyword
  `"alive":true`).
- `docs/RUNBOOK.md`: deploy on a small host, backup/restore the volume, rotate
  `KINDER_BOT_SECRET`, emergency pause, alert response, failed-liquidation steps.
- `scripts/start-all.mjs`, `bot/src/risk.js`, `bot/test/risk.test.mjs`,
  `package.json` scripts `test:bot` and `start:all`; `config/owner.config.json` gets
  `bot.minNetProfitWei: "500000"` and `networks[*].weth`.
- Honest limit: **Docker is not installed in this VM**, so the image was not built or
  run here. The Dockerfile and compose file are written and syntax-checked only;
  build them on the target host (`docker compose build && docker compose up -d`).

## 1e. Round 7: customer side and launch pack

- **Early access page** `/early`: what Kinder does in 3 short steps, real fork proof
  numbers (1,103.18 USDC repaid / 59.06 USDC cashback; round 6 large and small close
  tests), Base Sepolia testnet contract addresses, and a working waitlist form.
  The waitlist form stores the email in the registry database (`waitlist` table;
  tested in a browser and cleaned up after the test). The page says plainly: testnet
  only, no mainnet, no audit yet, nothing is live so no funds are at risk. Linked from
  the landing page menu, waitlist section and footer.
- **Name and domain shortlist** `docs/NAME.md`: 8 names checked for .com/.xyz (RDAP),
  GitHub and Farcaster handles on 2026-12-22 (X could not be checked automatically).
  Top pick: **RefundFi** (.com, .xyz, GitHub and Farcaster all free at check time),
  fallback **Giveback**. No purchase made; working name stays Kinder.
- **Demo walkthrough** `docs/demo/walkthrough.mp4` (62 s, 1280x720 H.264): animated
  walkthrough built from real screenshots of the live site (landing, `/early` steps /
  proof / contracts / waitlist, registry connect + consent, receipts with the fork
  receipt) plus one labelled local-demo registry screenshot. No live screen recording
  was possible in this workspace, and the README in `docs/demo/` says so.
- **Launch pack** in `marketing/`: 6-post X thread, one short X post and one
  Farcaster post for `/early`, LinkedIn post in the owner's voice, 5 cold DMs under 60
  words each, and a waitlist welcome email under 120 words. All honest about testnet
  only, no mainnet, unaudited.
- **Plain explainer** `docs/EXPLAINER.md` (liquidation, what Kinder gives back, what
  could go wrong, what is not built yet) and **metrics** `docs/METRICS.md` (sign ups,
  opted-in positions, liquidations with cashback, total cashback paid, with the exact
  database tables and SQL).
- Checks: typecheck, build, 26 contract tests, 11 bot tests; site on :3000, bot in dry
  run against Base Sepolia, `/early` returns 200 and the waitlist form saves rows.

## 2. What is blocked, and why

| Blocker | Why it blocks |
| --- | --- |
| Public RPC only | `https://sepolia.base.org` is rate limited and not for production. Fine for a test run; get a dedicated RPC URL before more traffic. |
| Live liquidation on public Base Sepolia | Chainlink testnet feeds cannot be updated publicly; a max-LTV Aave position keeps health factor above 1.00; interest is too slow. Proven on a local fork instead (section 1c). |
| Funded testnet wallet(s) | Deploy and the test position are done (0.001979 ETH left). The bot has gas for a few small test transactions; top up from a faucet for more. |
| `KINDER_BOT_SECRET` | Site and bot refuse receipt/stats/heartbeat writes without the same secret. A 64-character secret was generated for the round 4 run; the owner must set and store their own for a real deployment. |
| Morpho market parameters (optional, for Morpho on Base Sepolia) | `MorphoAdapter` is tied to one market: loan token, collateral token, oracle, IRM, LLTV. Pick the market you want to cover and copy its parameters (or answer "Aave only first"). |
| Audit | No real money before an independent audit of the four contracts. |
| Real database host | SQLite is a local file. One server process, needs a persistent disk and backups. Not multi-instance. |
| Domain and hosting | Site and API need a public HTTPS address for users and for the waitlist email. |
| Name check | "Kinder" is a working name. Check trademark, domain and handles before printing it anywhere. |
| Legal read (Singapore) | Promising cash back may count as a financial product or regulated activity. Get a written read before taking real users or real money. |

## 3. Owner actions before mainnet (exact list)

Do these in order. Testnet items first; audit and legal block mainnet.

### 3.1 RPC keys

- **Testnet:** `https://sepolia.base.org` (free public Base Sepolia RPC) works for the
  deploy, health checks and the bot. Put it in the site server and bot environment as
  `BASE_SEPOLIA_RPC_URL`. It is rate limited and not for production: switch to your own
  Base Sepolia RPC (Alchemy, Infura, QuickNode or another provider) for regular use.
  Never put a key in the repo or in chat.
- **Mainnet (later):** a Base mainnet RPC URL as `BASE_RPC_URL`. The site uses it for
  health checks; keep it server-only. An Ethereum RPC URL (`ETHEREUM_RPC_URL`) only if
  Ethereum is enabled. Confirm the provider's rate limits cover one health read per
  registered position per loop.

### 3.2 Funded bot wallet (and deploy wallet)

- **Testnet:** make a fresh Base Sepolia wallet. Fund it with test ETH from a faucet.
  `DEPLOYER_PRIVATE_KEY` (deploy) and `BOT_PRIVATE_KEY` (bot) can be the same test
  wallet, or separate. Set both in your own shell only.
- **Mainnet (later):** a separate bot wallet with only the gas it needs (e.g. a small
  weekly top-up). Keep the owner wallet and the bot wallet separate, so the bot key
  cannot change owner settings. The owner wallet should be a hardware wallet or
  multisig (controls adapters, allowed markets/routers, refund share, flash lender).
- Set `ownerAddress` in `config/owner.config.json` before deploying for real. Empty
  means "deployer".
- Set `bot.maxPerTxWei` and `bot.maxDailyVolumeWei` for the real debt asset decimals
  (Base USDC has 6 decimals: 250,000 USDC = `250000000000`, 1,000,000 USDC =
  `1000000000000`). The defaults are 18-decimal values meant for the local chain.
- Start with `bot.dryRun: true` on any new network, read the logs, then set it to
  `false`. `bot.paused: true` is the emergency stop.

### 3.3 Audit

- Commission an independent audit of `KinderLiquidator`, `AaveV3Adapter`,
  `MorphoAdapter`, `UniswapV3SwapAdapter` (and the deploy scripts). Give the auditor
  this repo, the test suite and the risk notes.
- Fix and retest findings before mainnet. Publish the report (or a link) on the site
  before any real-money launch. Until then the site must keep saying "unaudited".
- Run real testnet liquidations (Aave and Morpho) with real test positions before and
  after the audit. Record one as a `/demo` recording from Base Sepolia.

### 3.4 Real database host

- SQLite is one file (`registry/kinder.db` or `KINDER_DB_PATH`). For a public launch,
  run the site on a host with a persistent disk and a backup (daily copy off the
  machine), or move to a hosted database (e.g. Postgres) with a server layer and keep
  the schema and migrations.
- Decide who can read the waitlist and registry exports. Backups hold consent text and
  waitlist contacts.
- Add a simple uptime check: `docs/UPTIME.md` uses the public `/api/health` and
  `/api/status` (`"alive":true`), no secret in the checker URL. A bot that is down
  gives no cashback and loses liquidations to others.

### 3.5 Domain and email

- Buy the domain, enable HTTPS, point it at the site.
- Put the domain in `marketing/` placeholders and in the waitlist email (SPF/DKIM for
  deliverability). Add a privacy page and a terms page (see 3.7).
- Update `projectName` in `config/owner.config.json` if the name changes.

### 3.6 Name check

- "Kinder" is a working name. Before printing it on the site or marketing:
  - trademark search in Singapore (IPOS) and in your main markets, classes 9 (software),
    36 (financial services), 42 (technology services);
  - domain name, X handle, Farcaster handle, LinkedIn page;
  - a quick web search for existing crypto/finance products with the same name.
- Renaming is one field: `projectName` in `config/owner.config.json`. Then rebuild the
  site and update the marketing drafts.

### 3.7 Legal read in Singapore (do this before real users or real money)

Ask a Singapore lawyer for a written opinion on these points. Do not rely on this
document as legal advice.

1. **Is promising cash back a financial product or regulated activity?** Kinder takes
   no deposits and holds no user funds, but it promises a payment (cash back) tied to
   a lending liquidation, operates a bot that executes on users' positions after
   consent, and runs a registry of wallets. Ask whether this is a regulated activity
   under the Securities and Futures Act, Payment Services Act, Financial Advisers Act
   (advice?), or consumer credit rules; whether any exemption applies; and whether the
   cashback is a "financial product", a rebate, or something else.
2. **Marketing wording.** Is "get half your penalty back" a promise or advice? What
   disclaimers are needed (unaudited, no guarantee, not advice, terms can change)?
   Should the site and posts say "may get a refund" instead of "get"?
3. **Terms of service.** Refund share (now 50%, owner can change up to 90%), when a
   refund is due (only if Kinder's transaction executes), no refund if another
   liquidator wins, revert cases, owner rights to pause/change, governing law
   (Singapore), limitation of liability.
4. **Privacy (PDPA) and consent.** The waitlist stores email or wallet address plus
   consent text and time. Registry stores wallet, position and signed consent. Get
   consent notices right, offer deletion (waitlist removal, registry removal already
   exists), and state where data is hosted.
5. **Tax.** How the owner fee is taxed; whether the borrower refund is taxable.
6. **Morpho/Aave/Uniswap terms.** Any restrictions on using their contracts in this
   way; do not use their logos or imply endorsement.

Decide before mainnet and before any paid or public promotion. Until the read is
done, keep the product in testnet with no real money and keep every channel honest
about being unaudited.

### 3.8 Mainnet configuration checklist (after audit + legal)

- `config/owner.config.json`: `ownerAddress`, `networks["8453"]` (Aave data provider
  and oracle if Aave on Base mainnet is enabled; Uniswap router/quoter; `morpho` and
  `morphoMarket` params), real asset-decimal caps, `refundShareBps`.
- Deploy with a hardware wallet or multisig: `npm run deploy:base-sepolia` is the
  testnet script; for mainnet you would add a `base` network to `contracts/hardhat.config.js`
  and use the same deployment steps with `BASE_RPC_URL`. **No mainnet deploy has been
  done or tested here.**
- Verify contract source on BaseScan. Test `setRouterAllowed`, `setMarketAllowed`,
  `setMarketParams`, `setRefundShareBps` from the owner wallet. Test pause, dry run
  and caps on the live bot with small caps first.

## 4. Shortest path: one real user on testnet

Goal: one person (not the owner) registers a real Base Sepolia position and sees the
bot check it. A full refund only happens if their position goes below 1.00 and the
bot wins the liquidation.

```bash
# 0. Config: optional Morpho market; otherwise Aave only
#    edit config/owner.config.json -> networks["84532"].morphoMarket if needed

# 1. Install and checks
npm install
npm --prefix contracts install
npm run test:contracts
npm run db:seed

# 2. Secrets (your shell only)
export BASE_SEPOLIA_RPC_URL="https://sepolia.base.org"   # public RPC: rate limited, not for production
export DEPLOYER_PRIVATE_KEY="0x..."        # testnet wallet key, test ETH only
export BOT_PRIVATE_KEY="$DEPLOYER_PRIVATE_KEY"
export KINDER_BOT_SECRET="$(openssl rand -hex 32)"

# 3. Deploy on Base Sepolia (already done in round 4; see section 1b for addresses)
npm run deploy:base-sepolia                # writes deployments/base-sepolia.json
npm run verify:base-sepolia                # checks bytecode, owner and deploy txs

# 4. Site + API
npm run build
npm run start                              # :3000, same env

# 5. Register a real test position (new wallet or the same test wallet)
npm run e2e:base-sepolia                   # faucet USDC/USDT, Aave supply + borrow, API registry entry

# 6. Bot dry run (second shell with the same exports + REGISTRY_URL)
export REGISTRY_URL="http://localhost:3000"
KINDER_BOT_DRY_RUN=1 node bot/src/index.js
```

Then:

1. Prepare one test user on Base Sepolia: a wallet with a small Aave v3 position
   (test collateral and a small variable debt) from the Aave testnet app. Getting a
   real position close to 1.00 is hard on a quiet testnet; a mock position is not
   possible on real Aave. For a Morpho position, a Morpho market must exist on Base
   Sepolia (address `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`).
2. Send the user the site URL. They open `/registry`, connect on Base Sepolia, pick
   Aave v3, click "Fill the Base Sepolia Aave v3 Pool address", enter the collateral
   and debt asset addresses, tick consent, sign. No gas.
3. The bot's next loop (15 s) checks the health factor, logs it and posts a heartbeat.
   `/api/bot/stats` with the secret shows the heartbeat; the landing status panel and
   `/api/status` show the bot as alive, and the registry card shows the health factor.
   The landing page must show only real data: receipts, status, and the worked example.
4. Have the user join the waitlist on the landing page (email or wallet) and reply to
   the waitlist email. That is the first real user.
5. If you have a liquidatable position: set `bot.dryRun: true` first, confirm the bot
   logs `would-liquidate` with the planned debt and minimum output, then set
   `bot.dryRun: false`. Watch for `step=liquidate ... tx=...` and `step=receipt`.
   The refund lands in the user's wallet in the same transaction.

## 5. Files to read next

- `README.md` - overview and commands
- `docs/DEPLOY_BASE_SEPOLIA.md` - detailed deploy guide
- `docs/ARCHITECTURE.md` - how the pieces fit
- `marketing/` - drafts for the owner's own accounts
