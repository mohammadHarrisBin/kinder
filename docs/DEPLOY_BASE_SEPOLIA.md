# Deploy guide: Base Sepolia (testnet only)

This guide deploys the real-path Kinder contracts on **Base Sepolia (chain 84532)** and
runs the site and the bot against them. It uses test ETH only. Do not use mainnet.

## What you deploy

| Contract | Job |
| --- | --- |
| `KinderLiquidator` | Flash loan from the Aave v3 Pool, split profit, refund the borrower |
| `AaveV3Adapter` | Calls `Pool.liquidationCall` (default path or aToken path), forwards collateral |
| `UniswapV3SwapAdapter` | Swaps seized collateral to the debt asset on Uniswap v3 with a minimum output and slippage limit |

The Aave v3 Pool is also the flash loan lender. No mock contract is used.

## Live deployment (round 4, real Base Sepolia)

Deployed from the throwaway test wallet `0x75501dE95EdA8bbf352Df9B1b0f92eF65B54E91c`
with `BASE_SEPOLIA_RPC_URL="https://sepolia.base.org"`. All 5 deploy transactions
succeeded; the addresses and tx hashes are in `deployments/base-sepolia.json`.

| Contract | Address | Deploy tx |
| --- | --- | --- |
| `KinderLiquidator` | `0xA2F62DE90A95719448ac74F5bAf9710caaA96664` | `0x8a266242e0300d05769c0d23202417c8007104c82b3c2af3a5c73ba9c0fcc5ac` |
| `AaveV3Adapter` | `0x972959822720005299Fb393CBa14756eE299dD38` | `0xc4b070b608c606cd931f7c7bfd0656d85af00b1cfde231dd28d0989c710cef59` |
| `UniswapV3SwapAdapter` | `0xCD21419bCCDcC0B82F87Cc838e0849095ae19139` | `0xb9265db1dee650aa430a3b5b4c5718de16b9acb5307a448a2ec4550f769c0c8a` |

Setup after deploy: `setMarketAllowed` tx
`0xfcb83ac49bea9ffc05e4b0770b7756be153900856f0fe5bdb0f70f4dfb0ae6f4` and
`setRouterAllowed` tx
`0xf33ed715be27bc4152da94801c668794eb6104fa0030f09037a565f5d74c2c32`.
BaseScan pages: https://sepolia.basescan.org/address/0xA2F62DE90A95719448ac74F5bAf9710caaA96664
(also `/address/0x972959822720005299Fb393CBa14756eE299dD38` and
`/address/0xCD21419bCCDcC0B82F87Cc838e0849095ae19139`). Source is an exact match on
Sourcify and verified on Blockscout; BaseScan source verification needs an Etherscan
API key. `MorphoAdapter` was skipped because `morphoMarket` is empty.

**Known limits:** the public RPC `https://sepolia.base.org` is rate limited and not
for production. Use your own Base Sepolia RPC for regular use.

## Addresses (already in `config/owner.config.json` under `networks["84532"]`)

| Item | Address |
| --- | --- |
| Aave v3 Pool | `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27` |
| Aave v3 Protocol Data Provider | `0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b` |
| Uniswap v3 SwapRouter02 | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` |
| Uniswap v3 QuoterV2 | `0xC5290058841028F1614F3A6F0F5816cAd0df5E27` |
| Explorer | https://sepolia.basescan.org |

Source: Aave address book (Base Sepolia) and the Uniswap v3 deployments page.
The deploy script checks that each address has code before it deploys.

## What you must provide (owner)

1. **Base Sepolia RPC URL** (`BASE_SEPOLIA_RPC_URL`). The free public RPC
   `https://sepolia.base.org` works for a test run (it is rate limited and not for
   production). For regular use take your own from Alchemy, Infura, QuickNode or
   another provider.
2. **A funded Base Sepolia deployer wallet** (`DEPLOYER_PRIVATE_KEY`). Test ETH only,
   from a Base Sepolia faucet. Put the key in your own shell. Do not paste it into chat
   or commit it.
3. **A funded bot wallet** (`BOT_PRIVATE_KEY`). Test ETH for gas. For a testnet you can
   reuse the deployer wallet.
4. **A bot secret** (`KINDER_BOT_SECRET`). Any long random string, for example from
   `openssl rand -hex 32`. The site and the bot must use the same value.

## Step 1: install and test

```bash
npm install
npm --prefix contracts install
npm run test:contracts     # 19 passing, includes the real-path adapters with mocks
```

## Step 2: set environment variables (your shell only)

```bash
export BASE_SEPOLIA_RPC_URL="https://sepolia.base.org"   # public RPC: rate limited, not for production
export DEPLOYER_PRIVATE_KEY="0x..."          # testnet wallet key, test ETH only
export BOT_PRIVATE_KEY="$DEPLOYER_PRIVATE_KEY"
export KINDER_BOT_SECRET="$(openssl rand -hex 32)"
```

Optional: set `ownerAddress` in `config/owner.config.json` to the wallet that should
receive the owner fee and control the adapters. Empty = the deployer wallet.

## Step 3: deploy

```bash
npm run deploy:base-sepolia
```

This runs `contracts/scripts/deploy-base-sepolia.js` and:

- checks the chain id is 84532 and the external addresses have code;
- deploys `AaveV3Adapter(pool, owner, useATokenPath)`;
- deploys `UniswapV3SwapAdapter(router, quoter, feeTier, maxSlippageBps, owner)`;
- deploys `KinderLiquidator(owner, aavePool, refundShareBps)`;
- allows the Aave adapter as a market and the Uniswap adapter as a swap router;
- writes `deployments/base-sepolia.json`.

Check the output on https://sepolia.basescan.org. The script wrote every tx hash and
block number into `deployments/base-sepolia.json`. Run the read-only check:

```bash
npm run verify:base-sepolia      # uses BASE_SEPOLIA_RPC_URL; checks bytecode, owner, allowed adapters, deploy txs, balance
node scripts/verify-sourcify.mjs # publishes the source to Sourcify (no API key)
```

To switch to the aToken collateral path later, the owner calls
`AaveV3Adapter.setReceiveAToken(true)`.

## Step 4: run the site and registry API

```bash
npm run build
npm run start        # port 3000; needs BASE_SEPOLIA_RPC_URL and KINDER_BOT_SECRET
```

`npm run start` uses `KINDER_BOT_SECRET` from your shell when it is set. The server
needs `BASE_SEPOLIA_RPC_URL` to read health factors for Base Sepolia positions.

## Step 5: register a position

1. Open `/registry` with a wallet on Base Sepolia.
2. Protocol: Aave v3. Network: Base Sepolia.
3. Click **Fill the Base Sepolia Aave v3 Pool address**.
4. Enter the collateral asset and the debt asset of the position (for example test
   WETH `0x4200000000000000000000000000000000000006` and the Base Sepolia USDC test
   token `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`).
5. Tick the consent box, sign, and register.

Only positions that exist in Aave v3 (the wallet has collateral and variable debt)
can be liquidated. A registered wallet with no debt shows "No health data" or a very
large health factor and is skipped.

## Step 6: run the bot

```bash
export BASE_SEPOLIA_RPC_URL="..."
export BOT_PRIVATE_KEY="0x..."
export KINDER_BOT_SECRET="..."
export REGISTRY_URL="http://localhost:3000"
node bot/src/index.js
```

Each pass logs one line per step:

```
[INFO] step=loop start intervalMs=15000
[INFO] step=heartbeat status=alive chain=- detail=pass started
[INFO] step=registry entries=1
[INFO] step=health wallet=0x... chain=84532 protocol=aave-v3 ok=true healthFactor=... status=healthy
[INFO] step=loop done positions=1 liquidated=0 errors=0
```

When a position is unhealthy the bot logs `step=liquidate ... mode=aave-v3` with the
debt to cover and the minimum swap output, then the transaction hash, then
`step=receipt` with the refund and owner fee. If the swap slips past the limit, the
liquidation transaction reverts, the flash loan is not taken, and the bot logs the
error. Nothing is lost.

### Real test position and dry run (round 4)

To get a real Aave v3 position on Base Sepolia without a browser faucet, use the open
Aave testnet faucet (`0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc`, `mint(token, to, amount)`):

```bash
export REGISTRY_URL="http://localhost:3000"     # site + API running with BASE_SEPOLIA_RPC_URL and KINDER_BOT_SECRET
npm run e2e:base-sepolia    # mints test USDC/USDT, supplies 100 USDC, borrows 25 USDT, registers through the API
```

Then run the bot in dry run and check the heartbeat:

```bash
KINDER_BOT_DRY_RUN=1 node bot/src/index.js   # logs step=health ... chain=84532 ... healthFactor=... status=healthy
curl -s -H "x-kinder-bot-secret: $KINDER_BOT_SECRET" http://localhost:3000/api/bot/stats
```

Round 4 result: health factor 3442697120339923434 (3.44) read from the real Aave v3
Pool on Base Sepolia, and the heartbeat was accepted (`status=alive`). The position is
not liquidatable, so no live liquidation happened.

## Step 7: check that it works

```bash
# Bot stats and latest heartbeat need the secret
curl -s -H "x-kinder-bot-secret: $KINDER_BOT_SECRET" http://localhost:3000/api/bot/stats

# Without the secret: 401
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/bot/stats
```

- Landing page: receipts feed should show the new refund with a BaseScan link.
- Registry page: health factor and refund history update for the borrower wallet.

## Limits

- Testnet only. No mainnet deploy. Contracts are unaudited.
- **Known limits:** the public RPC `https://sepolia.base.org` is rate limited and not
  for production. Switch to your own Base Sepolia RPC for regular use.
- To create an unhealthy position on testnet, borrow near the limit on Aave v3 Base
  Sepolia and let the collateral price fall, or use the Aave faucet and test tokens.
- Aave v3 flash loan premium is 5 bps. The bot adds it to the minimum swap output so
  the swap always covers the loan plus the configured minimum profit.
- Default swap fee tier is 500 (0.05%). Default slippage limit is 300 bps (3%). Both
  are owner settings in `config/owner.config.json`.
- The registry, receipts, waitlist and heartbeats live in SQLite (`registry/kinder.db`
  or `KINDER_DB_PATH`). Back up the file or point it at a persistent disk.

## Round 3: Morpho and safety switches

### Morpho on Base Sepolia

`config/owner.config.json` already has `networks["84532"].morpho`
(`0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`) and `morphoIrm`
(`0x46415998764C29aB2a25CbeA6254146D50D22687`). `MorphoAdapter` covers one Morpho
market. Fill that market's parameters before you deploy, from the market page on
Morpho or the Morpho API:

```json
"morphoMarket": {
  "loanToken": "0x...",
  "collateralToken": "0x...",
  "oracle": "0x...",
  "lltv": "860000000000000000",
  "closeFactorBps": 5000
}
```

- All four values must be set (loan token, collateral token, oracle, LLTV as a WAD
  integer string). `npm run deploy:base-sepolia` then deploys `MorphoAdapter`,
  allows it as a market on the liquidator, and writes `morphoAdapter`,
  `morphoMarket` and `morphoMarketId` into `deployments/base-sepolia.json`.
- Leave `morphoMarket` empty to skip the Morpho adapter and run Aave only.
- A user registers a Morpho position on `/registry`: protocol Morpho, market = Morpho
  Blue address, market id = the 32-byte market id, collateral asset, debt asset.
  The bot maps that entry to the deployed `morphoAdapter`.
- Each adapter covers one market. For a second market, deploy another
  `MorphoAdapter` and allow it with `setMarketAllowed`.
- The bot's Morpho execution path (`mode=morpho`) has not run on live Base Sepolia
  yet. Use `bot.dryRun: true` first and read the `step=liquidate ... skipped=dry-run`
  log line.

### Safety switches

In `config/owner.config.json` under `bot`:

- `paused: true` stops everything (no health checks, no liquidations).
- `dryRun: true` logs what it would do, sends no transaction.
- `maxPerTxWei` caps `debtToCover` for one liquidation.
- `maxDailyVolumeWei` caps total debt repaid in a rolling 24 hours (from receipts).
- Caps are in the debt asset's smallest unit. For Base USDC (6 decimals):
  250,000 USDC = `250000000000`, 1,000,000 USDC = `1000000000000`.

`KINDER_BOT_PAUSED=1` and `KINDER_BOT_DRY_RUN=1` can also turn those on from the
environment. The bot refuses to start if `owner.config.json`, `chains.json` or any
`deployments/*.json` file is missing a value; it prints the missing fields and exits
with code 1.

### Public demo page

`/demo` on the site shows the recorded local runs (`data/demo-run.json`,
`data/demo-run-morpho.json`) with the real numbers. Re-create them any time with
`npm run demo` and `npm run demo:morpho` on the local chain.

## Round 5: fork proof, bot hardening, site ready for users

### Full money path on a local Base Sepolia fork

A live liquidation on the public Base Sepolia testnet is not honestly possible: the
Aave oracles are Chainlink feeds that only Chainlink can update, a max-LTV Aave
position keeps a health factor above 1.00 (buffer at least about 1.8%), interest is
too slow, and the WBTC supply cap is full (174.99993 of 175 WBTC). The full blocker
write-up is in [LAUNCH.md](LAUNCH.md) section 1c.

The full path was run on a local fork of Base Sepolia (chain 31338, RPC
`http://127.0.0.1:8546`) with the real Kinder contracts from round 4 and the real
Aave v3 + Uniswap v3 state, with two fork-only admin changes under an impersonated
Aave pool admin: WBTC supply cap 175 -> 200, and the WBTC oracle pointed at a
`MockAggregator` 4.5% below Chainlink.

- Liquidation tx: `0x68cbf1f394a1ea4382503be5600b53f018c830368279cf2f91ec0d4087494500`
  (block 75062270, chain 31338, status 1, gas used 746,715).
- Debt repaid 1,103.178224 USDC; collateral seized 0.02662041 WBTC; profit
  118.126975 USDC; borrower refund **59.063487 USDC** in the same tx; owner fee
  59.063488 USDC.
- Borrower USDC 2,206.356446 -> 2,265.419933; owner USDC 400.000000 -> 459.063488;
  liquidator 0 -> 0; health factor 0.9775 -> 1.0834.
- Receipt saved and shown on the landing receipts page tagged "Fork test" (no
explorer link). The fork registry entry was removed afterwards; only the real Base
Sepolia entry remains.
- Proof files: `data/fork-proof-before.json`, `data/fork-proof.json`.

Commands:

```bash
npm run node:fork      # fork on :8546, chain 31338
export BASE_SEPOLIA_FORK_RPC_URL="http://127.0.0.1:8546"
export REGISTRY_URL="http://127.0.0.1:3000"
npm run fork:setup     # position + fork-only admin changes + registry entry
BOT_PRIVATE_KEY="$BOT_PRIVATE_KEY" KINDER_BOT_SECRET="$KINDER_BOT_SECRET" node bot/src/index.js
npm run fork:verify    # checks receipt, balances, event; writes data/fork-proof.json
```

`fork:setup` mines one block on the fork first: Hardhat has no hardfork history for
chain 84532, so calls in the forked block fail until one local block exists.

### Bot hardening

- Read-only RPC/API calls retry with exponential backoff (`RPC_RETRIES` default 4,
  `RPC_RETRY_BASE_MS` default 800, `RPC_CALL_DELAY_MS` default 120). Writes are never
  retried.
- Duplicate positions in one pass are skipped; a per-position cooldown
  (`bot.cooldownMs`, default 10 min) checked against saved receipts and memory logs
  `skipped=cooldown`; a fresh health read before sending logs
  `skipped=healthy-on-recheck` and sends nothing.
- Logs include `healthAfter=`; heartbeat detail includes `dryRun=`. `BOT_INTERVAL_MS`
  is validated.
- Real Aave flash loan premium is rounded up so `minSwapOutput` covers the exact owed
  amount.
- Known limit: Aave v3.3 allows 100% close for positions under $2,000 and requires
  partial closes to leave at least $1,000 of debt and collateral. The bot plans the
  50% close, which works for positions above about $2,000.

### Site

- New public `GET /api/status` and a status panel on the landing page (bot alive,
  positions watched, liquidations done, network).
- Landing hero no longer shows fake fallback numbers; a worked example uses the fork
  receipt numbers; receipts are tagged with their network; the trust section opens
  with "Testnet only. No mainnet. No audit yet." and says what is proven and not.
- Registry hides local, fork and un-deployed chains, defaults to Base Sepolia, shows
  the opt-in steps and the exact consent text before a wallet is connected, and only
  shows the local market fill button on the local chain.

**Known limits:** the public RPC `https://sepolia.base.org` is rate limited and not
for production. The fork proof is a local test, not a public testnet transaction. The
live Base Sepolia liquidation and live Morpho path are still not proven.
