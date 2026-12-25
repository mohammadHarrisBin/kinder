# Kinder - Architecture (Round 1)

## Parts

| Part | Path | Role |
| --- | --- | --- |
| Config | `config/owner.config.json`, `config/chains.json` | All owner settings and the supported networks |
| Contracts | `contracts/` | `KinderLiquidator` and local mock market, flash lender, router, token |
| Bot | `bot/` | Watches the registry, checks health factors, calls the liquidator, writes receipts |
| Site + API | `app/`, `components/`, `lib/` | Landing page, registry app, registry and receipts API |
| Demo | `scripts/demo.mjs` | Runs one full refund flow on the local dev chain |
| Docs | `docs/` | Spec and this file |

## Owner config

`config/owner.config.json` is the only file for owner settings:

- `projectName`: site name. Change it here to rename the project.
- `ownerAddress`: owner wallet. Empty means "use the deployer" on the local chain.
- `refundShareBps`: borrower share of liquidation profit in basis points (5000 = 50%).
- `maxRefundShareBps`: hard cap enforced by the contract (9000 = 90%).
- `minProfitWei`: minimum profit per liquidation, in debt token units.
- `bot.intervalMs`, `bot.minProfitWei`: bot loop timing and minimum profit.
- `mock.*`: parameters for the local mock market only.

The deploy script passes `refundShareBps` and `minProfitWei` to the contract. The bot
reads the config for its loop and minimum profit. The site reads the public parts
through `/api/config`. Later changes to `refundShareBps` on-chain use
`KinderLiquidator.setRefundShareBps(newBps)`, which only the owner can call.

## Contracts

`KinderLiquidator` (Solidity 0.8.24, no external dependencies):

- `liquidate(LiquidationRequest)` is called by the bot.
- It checks the market and swap router are allowed by the owner, and that the
  position is unhealthy (health factor below 1e18).
- It calls `flashLender.flashLoanSimple(...)` using the Aave v3 signature.
- In `executeOperation` it approves the market, liquidates the position, swaps the
  seized collateral to the debt asset, repays the flash loan plus premium, and
  splits the profit: `refundShareBps` to the borrower, the rest to the owner.
- It emits `LiquidationExecuted` with all amounts. This event is the on-chain proof
  of the refund.
- The owner can call `setRefundShareBps`, `setMarketAllowed`, `setRouterAllowed`,
  `setFlashLender`, `setOwner`.
- The borrower address and market come from the request. The refund always goes to
  the borrower. A third party can call `liquidate`, but the result is the same: the
  borrower gets the refund and the owner gets the fee. That is the "automatic"
  property.

Local mock contracts (test harness only, not for production):

- `MockERC20`: 18-decimal token with an open `mint`.
- `MockLendingPool`: one collateral asset and one debt asset, price per token,
  LTV limit, liquidation threshold, liquidation bonus, 50% close factor. Exposes
  `getUserAccountData` like Aave v3 and `liquidate(...)`.
- `MockFlashLender`: Aave v3 style `flashLoanSimple` with a 5 bps premium.
- `MockRouter`: swaps collateral to debt asset at the mock prices with a 30 bps fee.

Security choices in round 1:

- No external calls to unknown contracts except owner-allowed markets and routers.
- No delegate calls, no upgrade proxy, no self-destruct.
- State changes happen before external transfers where it matters.
- `refundShareBps` is capped at `maxRefundShareBps` and can never be 100%, so the
  owner always earns a fee and the bot has a reason to run.

## Registry (off-chain)

Store: `registry/data/registry.json` (override with `KINDER_DATA_DIR`).

Entry fields: `id`, `wallet`, `chainId`, `protocol` (`aave-v3` or `morpho`), `market`,
`collateralAsset`, `debtAsset`, `marketId` (Morpho only), `consentVersion`,
`consentText`, `signature`, `active`, `createdAt`, `updatedAt`.

- `POST /api/registry` checks every field, rebuilds the consent text, and verifies
  the wallet signature with `ethers.verifyMessage`. The entry is saved only if the
  signature matches the wallet.
- `GET /api/registry?wallet=0x...` returns the wallet's entries. With `health=1` it
  adds the health factor and, on the local chain, the estimated refund.
- `GET /api/registry` without a wallet returns all active entries for the bot.
- `DELETE /api/registry` needs a signed removal message.
- The id is a hash of wallet, chain, protocol, market, assets and market id, so a
  wallet cannot register the same position twice.

## Receipts

Store: `registry/data/receipts.json`.

- The bot writes one receipt after each successful liquidation, through
  `POST /api/receipts`. If `KINDER_BOT_SECRET` is set, the request needs the
  `x-kinder-bot-secret` header.
- One receipt is keyed by `txHash:logIndex`, so repeats are ignored.
- `GET /api/receipts` returns receipts and stats: total refunded per asset and the
  number of unique wallets protected.
- Explorer links come from `config/chains.json`. The local chain has no explorer.

## Bot

- `bot/src/adapters.js`: reads health factors. Aave v3 uses `getUserAccountData`
  (with a fallback to the 3-value shape of the local mock market). Morpho Blue reads
  `position`, `idToMarketParams`, `expectedMarketBalances` and the oracle price and
  computes an approximate health factor. The read is read-only and is not used for
  execution in round 1.
- `bot/src/bot.js`: `runOnce(options)` reads the registry, picks entries on chains
  with a local deployment, checks health, liquidates unhealthy ones, parses the
  `LiquidationExecuted` event, and posts the receipt.
- `bot/src/index.js`: loop with `setInterval` for a long-running service. Chains
  without a local deployment are logged as "monitor only".
- Bot signing key: `BOT_PRIVATE_KEY` from the environment. The local demo passes
  the public Hardhat test key for account #0 to the script process only. No real
  key is stored in the repo.

## Site

- Next.js (App Router) + React + TypeScript, plain CSS.
- Wallet: EIP-1193 injected provider (`window.ethereum`) through ethers v6
  `BrowserProvider`. No WalletConnect in round 1.
- Pages: `/` landing, `/registry` app.
- Wrong network: the app shows the current chain and offers to switch or add the
  chain (Base, Ethereum, Local test chain).
- Server-side reads for health factors keep RPC URLs and keys off the browser.

## Local demo

1. `npm run node` starts the Hardhat dev chain on `127.0.0.1:8545`.
2. `npm run deploy:local` deploys mocks and `KinderLiquidator` from config, funds
   them, opens a borrower position (10 mWETH collateral, 12,000 mUSDC debt), and
   writes `deployments/local.json`.
3. `npm run dev` starts the site and registry API on port 3000.
4. `npm run demo` registers the borrower through the API with a signed consent,
   the bot checks health, the demo drops the collateral price, the bot liquidates
   through the flash loan path, the receipt is saved, and the script checks the
   balances and the receipt.

## Known limits before a real launch

- Contracts are not audited. Mock contracts are for local tests only.
- Real Aave v3 / Morpho liquidation calldata and swap routing are not built yet.
- The registry is a local JSON file, not a shared database. It trusts the API
  server to compute health factors; the signature only proves consent.
- No USD price feed for multi-asset totals.
- Bot key management, RPC providers, monitoring and alerting are not built.

## Round 2 architecture changes

### Contracts

- `KinderLiquidator.LiquidationRequest` gains `minSwapOutput`. In the callback, the
  liquidator requires `minSwapOutput >= amount + premium` before it calls the swap
  adapter, so the swap output alone always covers the flash loan. The swap adapter
  receives `minSwapOutput` and enforces its own slippage floor.
- `AaveV3Adapter` implements `ILiquidationMarket` against a real Aave v3 Pool
  (`liquidationCall`, `getUserAccountData`, `withdraw`). `receiveAToken = false` is
  the default path; `receiveAToken = true` is the aToken path (redeem through
  `Pool.withdraw`). Unused debt goes back to the liquidator.
- `UniswapV3SwapAdapter` implements `ISwapRouter` against SwapRouter02
  `exactInputSingle`. It queries QuoterV2, uses `max(minSwapOutput, quote * (1 -
  maxSlippageBps))` as `amountOutMinimum`, and reverts if the quote is below the
  floor. Owner sets: fee tier (100/500/3000/10000), max slippage (cap 50%), owner.
- Mocks for tests: `MockAaveV3Pool` (Aave v3 shape, both collateral paths),
  `MockAToken`, `MockUniswapV3Router`, `MockQuoterV2` (own price map so a stale
  quote models slippage between quote and execution). `MockRouter` gains
  `minAmountOut` and a `SlippageTooHigh` revert.

### Data layer

- SQLite through the built-in `node:sqlite` (`DatabaseSync`), file `registry/kinder.db`
  or `KINDER_DB_PATH`. `lib/db.ts` applies `db/migrations/*.sql` in order and records
  them in `schema_migrations`. `scripts/db-migrate.mjs` and `scripts/db-seed.mjs` use
  the same logic from the CLI.
- Tables: `registry_entries` (unique id, signed consent stored), `receipts` (unique
  tx hash + log index), `waitlist` (unique contact, consent text and version),
  `bot_heartbeats` (last 500 kept).
- `lib/botauth.ts` checks `x-kinder-bot-secret` or `Authorization: Bearer` against
  `KINDER_BOT_SECRET` with a constant-time compare. Missing env: 503. Wrong or
  missing header: 401. Applied to `POST /api/receipts`, `GET /api/bot/stats`,
  `POST /api/bot/heartbeat`.

### Bot

- `runOnce` logs one structured line per step: `step=registry`, `step=health`,
  `step=liquidate` (sent / mined), `step=receipt`, `step=skip`.
- `sendHeartbeat` posts to `/api/bot/heartbeat` at the start and end of every loop
  pass in `bot/src/index.js`.
- Execution target per entry:
  - local chain: mock market + mock router (`mode=local-mock`)
  - Base Sepolia (or any chain with `networks[chainId]` and a deployment):
    `market = deployment.aaveAdapter`, `swapRouter = deployment.uniswapAdapter`,
    `debtToCover = variableDebt * closeFactorBps / 10000` read from
    `AaveProtocolDataProvider.getUserReserveData`, `minSwapOutput = debtToCover +
    premium + minProfit` (`mode=aave-v3`).
  - no deployment: monitor only (health check and log, no execution).
- `minSwapOutput` is computed by the bot; the contract and the swap adapter enforce it.

### Site

- Landing: waitlist section (`POST /api/waitlist`), count in the stats band and the
  waitlist card (polled every 8 s), thank-you state after sign-up, and the
  "How it works and why you can trust it" section with flow, trust points and risks.
- Registry: collateral and debt asset are required for every protocol; Aave entries
  on Base Sepolia can fill the Pool address from config; chain labels show testnet
  and monitor-only states.

## Round 3 architecture changes

### Morpho

- `contracts/contracts/MorphoAdapter.sol` implements `ILiquidationMarket` for one
  Morpho Blue market (`loanToken`, `collateralToken`, `oracle`, `irm`, `lltv`;
  `marketId = keccak256(abi.encode(marketParams))`).
  - `getUserAccountData`: reads `position(id, user)` and `market(id)`, converts
    borrow shares to assets with Morpho's virtual shares (1e6), reads the oracle price
    (1e36 scale) and returns `healthFactor = collateral * price / 1e36 * lltv / borrowAssets`,
    matching Morpho's own `_isHealthy`.
  - `liquidate`: pulls `debtToCover`, approves Morpho, converts assets to borrow
    shares rounded down (capped at the borrower's shares), calls
    `Morpho.liquidate(params, borrower, 0, repaidShares, "")`, and forwards unused
    debt plus seized collateral back to the liquidator.
  - Owner-only `setMarketParams`, `setOwner`.
- `contracts/contracts/interfaces/IMorpho.sol`: Morpho Blue v1.0.0 shapes
  `MarketParams`, `Position`, `Market`, `IOracle`, `IMorpho`.
- `contracts/contracts/mocks/MockMorpho.sol`: `MockMorphoOracle` + `MockMorpho` with
  Morpho's storage shape, virtual shares, health check and liquidation incentive
  factor `min(1.15, 1/(1 - 0.3*(1-lltv)))`. Test helper `debtOf(id, user)`.
- Base and Base Sepolia Morpho singleton: `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`.
  Base and Base Sepolia Adaptive Curve IRM: `0x46415998764C29aB2a25CbeA6254146D50D22687`.
- Registry Morpho entry: `market` = Morpho Blue address, `marketId` = market id.
  The bot maps it to `deployment.morphoAdapter` for the liquidator request and reads
  debt from Morpho (`position`/`market`, or `MockMorpho.debtOf` on the local chain).
- Health reads (bot and site) use `market(id)` totals (no interest accrued in a view)
  and the 1e36 oracle price scale.

### Safety switches and config validation

- `bot/src/bot.js`: `validateOwnerConfig`, `validateDeploymentFile`,
  `loadAndValidateDeployments`, `assertRunnableConfig`, `resolveSafety`, `ConfigError`.
- `bot/src/index.js`: validates at startup and exits 1 with the problem list on
  `ConfigError`. Heartbeat status `paused` when paused.
- `runOnce`: validates config and every deployment file; order per entry: health ->
  monitor-only (no deployment) -> plan -> per-transaction cap -> daily cap -> dry run
  -> send. Paused returns `status: "paused"` for each entry without health checks.
- Daily volume: sum of `debtRepaid` from `GET /api/receipts` in the last 24 h for the
  same chain and debt asset.
- Demo overrides via `runOnce({ botConfig: {...} })` for local tests of each switch.

### Demo page and recordings

- `scripts/demo.mjs` writes `data/demo-run.json`; `scripts/demo-morpho.mjs` (new,
  `npm run demo:morpho`) writes `data/demo-run-morpho.json`. Both read real values
  from the local run (contract events, balances, API health) and are rendered by
  `app/demo/page.tsx` (server component, `force-dynamic`).
- `/demo` shows, per recording: registration, healthy check, price drop, safety
  switches, the single transaction's steps (flash loan, liquidate, swap, repay,
  refund, owner fee), the transaction hash, and the after state. No wallet.

### Site

- Nav links to `/demo` on the landing page, registry and demo page. Landing hero
  second button is "See the flow" (waitlist stays in the nav, waitlist section and
  trust section).

### Deploy scripts

- Local `deploy.js`: appends the Morpho mock stack (oracle, MockMorpho, MorphoAdapter,
  borrower position, liquidator market allowed) after the existing contracts, so the
  round 1/2 local addresses stay the same on a fresh chain.
- `deploy-base-sepolia.js`: deploys `MorphoAdapter` only when
  `networks["84532"].morphoMarket` is filled; otherwise skips it and says so.
