<p align="center">
  <img src="docs/banner.png" alt="Kinder — get liquidated, get half your penalty back" width="100%">
</p>

# Kinder

**Kinder is a friendly crypto liquidator: register your lending position, and if it gets liquidated, half of the liquidation profit comes back to your wallet in the same transaction.**

Kinder is built for Base. It works with Aave v3 and Morpho lending positions, swaps the seized collateral on Uniswap v3, and pays the cashback automatically. There is no token to claim and no custody of your funds.

> **Status: testnet only. Not audited. No real funds yet.**
> The contracts are live on Base Sepolia (testnet). The full money path is proven on a local fork of Base Sepolia with real contracts and test funds. There is no mainnet deployment, so nothing is live with real money.

## Live site

**https://kinder-pfk3.onrender.com** - landing page, `/early` waitlist, `/registry`, `/demo`. Hosted on Render's free web service (testnet only, bot off, first visit after a quiet spell can take about a minute to wake). Waitlist signups are stored in a free Neon Postgres database, so they survive restarts and redeploys.

## Deploy the site online (free)

The website runs online for free on Render's free web service with the `render.yaml` blueprint in this repo (Docker build, `/api/health` health check). The bot stays off; only the site runs.

Render's free disk is ephemeral (lost on restart or sleep), so the live site stores the waitlist in a free Neon Postgres database (project `kinder-waitlist`, Singapore, Free plan, no card) through `WAITLIST_DATABASE_URL` set in Render. The rest of the site stays on SQLite. Without `WAITLIST_DATABASE_URL`, the code falls back to SQLite as before, and waitlist signups do not survive a restart. `GET /api/health` shows `waitlistStore` (`postgres` or `sqlite`; the live site reports `postgres`).

Steps, free-plan limits and backup notes: [docs/DEPLOY_RENDER.md](docs/DEPLOY_RENDER.md).

## How it works

1. **Register your position.** Connect a wallet on the registry page and sign a short consent message. No deposit, no gas, no token approval. Only positions you register are watched.
2. **Kinder watches it.** A bot checks the health factor of each registered position and posts a heartbeat so you can see it is alive.
3. **Unhealthy? Kinder steps in.** When the health factor falls below 1.00, the bot calls `KinderLiquidator.liquidate`. The contract takes a flash loan of the debt asset from the Aave v3 Pool, liquidates the position through `AaveV3Adapter` (or `MorphoAdapter`), and sells the seized collateral on Uniswap v3 through `UniswapV3SwapAdapter`.
4. **You get cashback in the same transaction.** The swap repays the flash loan and its fee, then splits the profit: **50% to the borrower's wallet** and 50% to the project owner. One transaction, one receipt, one public record.

A 50% refund is half of the liquidation **profit** on the liquidated part. It is not half of your whole loss. Liquidation still happens, and it is final.

## Live on Base Sepolia (testnet, chain 84532)

| Contract | Address | Explorer |
| --- | --- | --- |
| `KinderLiquidator` | `0xA2F62DE90A95719448ac74F5bAf9710caaA96664` | [BaseScan Sepolia](https://sepolia.basescan.org/address/0xA2F62DE90A95719448ac74F5bAf9710caaA96664) |
| `AaveV3Adapter` | `0x972959822720005299Fb393CBa14756eE299dD38` | [BaseScan Sepolia](https://sepolia.basescan.org/address/0x972959822720005299Fb393CBa14756eE299dD38) |
| `UniswapV3SwapAdapter` | `0xCD21419bCCDcC0B82F87Cc838e0849095ae19139` | [BaseScan Sepolia](https://sepolia.basescan.org/address/0xCD21419bCCDcC0B82F87Cc838e0849095ae19139) |

- Chain: Base Sepolia, chain id 84532. Test funds only.
- Deployed with `scripts/deploy-base-sepolia.js`; source matches exactly on Sourcify and is verified on Base Sepolia Blockscout.
- Setup transactions: `setMarketAllowed(AaveV3Adapter)` and `setRouterAllowed(UniswapV3SwapAdapter)`.
- One small real test position is registered and watched by the bot in dry run.
- `MorphoAdapter` is in the repo and tested on a local mock, but it is not deployed on Base Sepolia yet (no testnet Morpho market set).

### Proof from the fork test (test funds)

The public Base Sepolia testnet cannot be pushed below a health factor of 1.00 honestly: its price feeds are Chainlink oracles that only Chainlink can update. So the full path was run on a local fork of Base Sepolia with the real contracts and real Aave v3 + Uniswap v3 state.

| Test | Close size | Debt repaid | Borrower cashback (same tx) |
| --- | --- | --- | --- |
| Round 5 fork | 50% | 1,103.18 USDC | **59.06 USDC** |
| Round 6 fork, large loan | 50% | 1,106.61 USDC | **57.35 USDC** |
| Round 6 fork, small loan | 100% (all debt closed) | 737.74 USDC | **35.65 USDC** |

These are test runs with test tokens, not public testnet transactions and not real money. Details and transaction hashes are in [docs/LAUNCH.md](docs/LAUNCH.md) and `data/fork-proof.json`.

## Screenshots

All screenshots are real captures of the Kinder site running against the Base Sepolia test registry. No mock-ups and no fake numbers.

**Landing page.** The receipt card shows the latest refund from the fork test.

![Kinder landing page](docs/screenshots/01-landing.png)

**How it works: three steps.**

![How it works](docs/screenshots/02-how-it-works.png)

**Worked example.** Where the borrower's money comes from, using the fork test numbers.

![Worked example](docs/screenshots/03-worked-example.png)

**Cashback receipts.** Every refund is listed in public. The rows shown are fork test receipts.

![Cashback receipts](docs/screenshots/04-cashback-receipts.png)

**Borrow flow: the registry.** Registering a position needs a wallet in the browser. This capture shows the real page without a wallet: the four steps, the exact consent text, and what you sign. With a wallet connected, the same card asks for your position and the signature.

![Registry without a wallet](docs/screenshots/06-borrow-registry.png)

**Early access page.** Testnet only, real fork proof, testnet addresses, and a working waitlist form.

![Early access page](docs/screenshots/07-early-access.png)

![Fork proof on the early access page](docs/screenshots/08-early-proof.png)

![Testnet contracts](docs/screenshots/09-early-contracts.png)

![Waitlist form](docs/screenshots/10-early-waitlist.png)

**Walkthrough page.** `/demo` walks through a recorded local run of the contracts and bot, step by step, with no wallet needed.

![Demo walkthrough page](docs/screenshots/11-demo-flow.png)

More screenshots are in [screenshots/](screenshots/) and a 62-second walkthrough video is in [docs/demo/walkthrough.mp4](docs/demo/walkthrough.mp4).

## Run the app locally

Requirements: Node 22.5 or newer (tested on Node 24, uses the built-in `node:sqlite`) and npm.

```bash
npm install
npm --prefix contracts install

npm run db:seed          # create the SQLite database and load local data

# terminal 1: local test chain on :8545
npm run node

# terminal 2: deploy the local mock stack, then start the site on :3000
npm run deploy:local
npm run dev

# terminal 3: full flow on the local chain:
# register, watch, liquidate, refund, receipt, heartbeat, auth checks
npm run demo
npm run demo:morpho
```

Then open:

- <http://localhost:3000> - landing page and waitlist
- <http://localhost:3000/early> - early access page and waitlist
- <http://localhost:3000/registry> - register a position (needs a browser wallet)
- <http://localhost:3000/demo> - recorded walkthrough with real numbers, no wallet needed

The local demo shows a health factor of 1.375 (healthy, the bot does nothing), then 0.985 (liquidatable). The bot liquidates, the borrower gets a 288.60 mUSDC refund, the owner gets a 288.60 mUSDC fee, the flash loan is repaid, and the receipt is saved.

## Contracts and tests

The contracts live in [contracts/](contracts/) and use Hardhat (Solidity 0.8.20, OpenZeppelin).

- `KinderLiquidator.sol`: flash loan liquidation, profit split (50/50 by default, borrower share capped at 90%), refund to the borrower, owner fee, allowed markets and routers, owner limits.
- `AaveV3Adapter.sol`: real Aave v3 `liquidationCall`, underlying path and aToken path, unused debt returned.
- `MorphoAdapter.sol`: real Morpho Blue `liquidate`, unused debt returned, owner-set market parameters.
- `UniswapV3SwapAdapter.sol`: SwapRouter02 `exactInputSingle` with a live QuoterV2 quote and a slippage limit. If the swap output is too low, the whole transaction reverts and nothing changes.

```bash
npm run typecheck            # TypeScript, site and libraries
npm run build                # Next.js production build
npm run test:contracts       # 26 Hardhat tests
npm run test:bot             # 11 bot unit tests
```

- Contract tests cover the mock path, the real Aave v3 path, the real Morpho path, slippage reverts, unused debt, and owner-only limits.
- Bot tests cover close size (small loan 100%, large loan 50%), the dust rule, and the minimum profit guard.
- The bot checks health factors, follows Aave v3.3 close rules, quotes the swap before sending, skips trades below `bot.minNetProfitWei`, and has pause, dry run, per-transaction and daily volume caps.

## Run against Base Sepolia

- Deploy guide: [docs/DEPLOY_BASE_SEPOLIA.md](docs/DEPLOY_BASE_SEPOLIA.md)
- Owner configuration: [config/owner.config.json](config/owner.config.json)
- Environment variables: [.env.example](.env.example)
- Server runbook: [docs/RUNBOOK.md](docs/RUNBOOK.md)
- Uptime checks: [docs/UPTIME.md](docs/UPTIME.md)

```bash
cp .env.production.example .env.production
# edit .env.production: KINDER_BOT_SECRET, BOT_PRIVATE_KEY, BASE_SEPOLIA_RPC_URL
# start with KINDER_BOT_DRY_RUN=1 to watch the first loops; never commit secrets

npm run build
npm run start        # site and registry API on :3000
npm run bot          # bot in dry run against Base Sepolia
npm run deploy:base-sepolia
npm run verify:base-sepolia
```

There is also a `Dockerfile` and `docker-compose.yml` that run the site and the bot as one service with a persistent database volume. When `KINDER_BOT_SECRET` is not set, the same image starts the website only and loads the public test rows into an empty database (`scripts/db-seed-public.mjs`).

## Repo layout

| Path | What it is |
| --- | --- |
| `contracts/` | Solidity contracts, mocks, Hardhat tests, deploy scripts |
| `bot/` | Liquidation bot: health checks, close-size logic, profit guard, adapters |
| `app/`, `components/`, `lib/` | Next.js site, registry, early access page, API routes, SQLite layer |
| `db/` | SQL migrations |
| `scripts/` | Local demo, fork proof, Base Sepolia setup, start-all |
| `docs/` | Spec, architecture, launch checklist, runbook, explainer, metrics, name shortlist, demo |
| `marketing/` | Launch pack: X thread, posts, LinkedIn, cold DMs, waitlist email |
| `data/` | Saved demo and fork proof outputs |
| `screenshots/` | Screenshots from earlier rounds |

## Launch pack

[marketing/](marketing/) holds ready-to-edit drafts for the owner's own accounts: a 6-post X thread, a short X post and a Farcaster post for the early access page, a LinkedIn post, 5 short cold DMs, and a waitlist welcome email. Every draft says plainly that this is testnet only, unaudited, and not live on mainnet.

Other useful docs:

- [docs/EXPLAINER.md](docs/EXPLAINER.md): Kinder in plain words
- [docs/METRICS.md](docs/METRICS.md): the four numbers that matter and the SQL for them
- [docs/NAME.md](docs/NAME.md): name and domain shortlist (working name: Kinder)
- [docs/LAUNCH.md](docs/LAUNCH.md): what is done, what is blocked, what the owner must do
- [docs/demo/README.md](docs/demo/README.md): demo walkthrough video

## Roadmap

Done:

- Contracts for Aave v3 and Morpho with a Uniswap v3 swap adapter, 26 tests passing.
- Bot with safety switches, close-size rules, profit guard, and 11 unit tests passing.
- Customer site: landing page, registry, early access page with waitlist, receipts, `/demo`.
- Base Sepolia deployment and one real test position watched by the bot in dry run.
- Full money path proved on a Base Sepolia fork: Aave liquidation, Uniswap swap, flash loan repaid, 50% cashback paid in the same transaction.
- Launch pack, explainer, metrics, name shortlist, and demo video.
- Live website on Render free with waitlist stored in free Neon Postgres (signups survive restarts and redeploys); SQLite remains the fallback when `WAITLIST_DATABASE_URL` is unset.

Next:

- Own Base Sepolia RPC URL instead of the rate-limited public one.
- More test ETH for the bot wallet.
- Fill in the Base Sepolia Morpho market to deploy `MorphoAdapter`.
- BaseScan source verification (needs an Etherscan API key; Sourcify and Blockscout are done).
- Legal read and an independent audit before any real money.
- Mainnet deployment only after the audit.

## Honesty line

Kinder is testnet only. The contracts are not audited. No real money is at risk because nothing is live with real money. The fork proof is a local test with test funds, not a public testnet transaction. Do not send real funds to any address in this repo.

## License

MIT. See [LICENSE](LICENSE).
