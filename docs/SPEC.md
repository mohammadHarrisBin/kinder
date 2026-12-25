# Kinder - Spec (Round 1)

## What Kinder is

Kinder is a friendly crypto liquidator with cashback for borrowers. When a registered
borrower position becomes unhealthy, the Kinder bot liquidates it with a flash loan.
In the same transaction, Kinder sends a share of the liquidation profit back to the
borrower's wallet. The refund is automatic and visible on-chain.

Working name: **Kinder**. The name lives in `config/owner.config.json` (`projectName`)
and in a few UI strings, so it is easy to rename.

## The problem

A normal liquidation takes the full liquidation penalty from the borrower. The
borrower gets nothing back. Liquidators keep the whole bonus.

## The Kinder flow

1. **Opt in.** The borrower connects a wallet on the site and registers a lending
   position. Supported at launch: Aave v3 and Morpho on Base and Ethereum. Round 1
   stores the registry off-chain in a JSON store, indexed by wallet. The borrower
   signs a clear consent message before the entry is saved.
2. **Kinder watches.** The bot reads the registry and checks the health factor of
   each registered position. A position is liquidatable when the health factor is
   below 1.00.
3. **Kinder liquidates and refunds.** The bot calls `KinderLiquidator.liquidate`.
   The contract takes a flash loan of the debt asset, liquidates the position,
   swaps the seized collateral back to the debt asset, repays the flash loan, and
   splits the remaining profit:
   - `refundShareBps` of the profit goes to the borrower's wallet.
   - The rest goes to the owner.
   - The default `refundShareBps` is 5000 (50%). The owner can change it, up to 9000.

Only registered positions get cashback. The bot never liquidates a position that is
not in the registry. The contract always sends the refund to the borrower of the
liquidated position, so the bot cannot redirect it.

## What the borrower sees on the site

- Connect wallet, or a clear state when no wallet is found.
- A clear state when the wallet is on the wrong network, with a switch-network button.
- Register a position: protocol, network, market address, assets, consent, signature.
- Remove a position: signed removal request.
- Health factor of each registered position.
- Estimated refund (on the local test chain, from the mock market parameters).
- Refund history for the wallet.

## Landing page

- Pitch: "Get liquidated. Get half your penalty back."
- Three steps: register, Kinder watches, you get cashback.
- Live stats: total refunded and wallets protected.
- Receipts feed: one row per refund transaction, with a block explorer link when
  the chain has an explorer.
- Trust notes and a clear "not audited, test funds only" disclaimer.

## Out of scope for round 1

- Mainnet or testnet deployment.
- Real funds and real private keys.
- Real flash loans and real Aave/Morpho liquidation calls. The bot has read-only
  health checks for Aave v3 and Morpho, plus a full execution path against the local
  mock market. The contract uses the Aave v3 `flashLoanSimple` interface so it can
  be wired to Aave v3 in round 2.
- An on-chain registry. The registry is off-chain first.
- USD pricing for multi-asset stats.

## Routes shown on Base and Ethereum

The registry accepts positions on Base and Ethereum. The bot does not execute
liquidations on these chains in round 1. It logs them as "monitor only".

## Acceptance for round 1

- Hardhat tests prove: position becomes liquidatable, bot liquidates with a flash
  loan, borrower receives the refund, owner receives the fee in the same transaction,
  flash loan is repaid, owner can change the refund share.
- A local end-to-end demo runs the bot against the registry and the dev chain.
- Site builds, registry flow works, screenshots are captured.

## Round 2 additions

1. Real Aave v3 adapter (`AaveV3Adapter`) using `Pool.liquidationCall`, with the
   default path (underlying collateral) and the alternate path (aToken then redeem).
   The local mock adapter stays for tests and the local demo.
2. Real swap (`UniswapV3SwapAdapter`) through Uniswap v3 SwapRouter02 with QuoterV2.
   Two output floors: the flash loan repayment plus minimum profit, and a live quote
   minus the slippage limit (default 3%). If the swap fails or slips too far, the
   whole transaction reverts and the flash loan is not taken.
3. SQLite database (`db/migrations/0001_init.sql`, `lib/db.ts`) for registry,
   receipts, waitlist and bot heartbeats. Bot authentication (shared secret) on the
   receipt and stats endpoints, plus a heartbeat endpoint. Signed consent and signed
   removal are unchanged.
4. Public waitlist on the landing page: email or wallet address, consent checkbox,
   thank-you state, live count.
5. Base Sepolia deploy guide and a one-page "How it works and why you can trust it"
   section with an honest risk list. Testnet only, no mainnet deploy.

## Round 3 additions

1. Morpho adapter (`MorphoAdapter`) for one Morpho Blue market, same shape as the Aave
   adapter: liquidate, swap, repay the flash loan, refund the borrower in one
   transaction. Tests with `MockMorpho`; local demo `npm run demo:morpho`.
2. Safety switches in `config/owner.config.json` (`bot.paused`, `bot.dryRun`,
   `bot.maxPerTxWei`, `bot.maxDailyVolumeWei`). The bot refuses to run when the owner
   config or a deployment file is missing a required value.
3. Public `/demo` page: walks through real recorded local liquidations (Aave v3 and
   Morpho) with the real numbers, no wallet needed.
4. Marketing drafts in `marketing/` for the owner's own accounts.
5. `docs/LAUNCH.md`: done, blocked, and owner actions before mainnet (RPC keys, funded
   bot wallet, audit, database host, domain, name check, Singapore legal read).
