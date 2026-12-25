# Kinder in plain words

## What is a liquidation?

You borrow money (a "loan") on a lending app like Aave or Morpho. You put up something
you own as security (the "collateral"). If the value of the collateral falls, the app
sells part of it to pay the debt. That is a liquidation. You lose the collateral, and
you pay a penalty on top. Anyone can trigger it, and it happens fast.

The app measures how safe your loan is with a **health factor**. Above 1.00 is safe.
Below 1.00, the loan can be liquidated.

## What Kinder gives back

Kinder is a friendly liquidator.

1. You opt in: you connect a wallet and sign a short message that registers your
   position. No deposit, no gas, no permission to move your money.
2. A bot watches your position. If the health factor falls below 1.00, Kinder
   liquidates it, sells the collateral, pays back the loan, and takes the profit.
3. In the **same transaction**, Kinder sends half of that profit back to your wallet.
   The other half goes to the project owner.

Half the **profit on the liquidated part**, not half of your whole loss. Liquidation
still happens, and it is still final. The refund just makes it less harsh.

Proof from a test on a local copy of Base Sepolia with the real contracts: on a
1,103.18 USDC repayment, the borrower got **59.06 USDC back** in the same transaction.
A small loan closed fully: 737.74 USDC repaid, **35.65 USDC back**. These are test
numbers with test funds.

## What could go wrong

- **The code is not audited.** A bug could lose funds. Do not use real money yet.
- **Another liquidator may get there first.** A position below 1.00 is open to
  everyone. If someone else liquidates it, there is no Kinder refund.
- **The swap can fail.** If the price moves too far, the transaction is cancelled.
  The loan is untouched, no refund is paid, and your position stays open.
- **The bot can stop** or run out of gas. It is software.
- **We rely on others.** Aave, Morpho, Uniswap, the price feeds and the RPC provider
  can fail or change.
- **Your wallet and position are public** in the registry, and waitlist data is stored
  on our server.
- **Different close sizes.** Aave v3.3 closes small loans (under about $2,000) in full
  and large loans by 50%. The bot follows those rules so it never sends a transaction
  that would revert on the dust rule.

## What is not built yet

- **No mainnet.** The contracts are on Base Sepolia testnet only. No real money.
- **No audit.** An independent review has not been done.
- **No live liquidation on public Base Sepolia.** The testnet price feeds cannot be
  moved on purpose, so the full path is proven on a local fork instead.
- **Morpho is only tested on the local mock.** The code path exists; a live Morpho
  market on Base Sepolia is not set up yet.
- **No token, no app, no claim portal.** The refund is automatic. There is nothing to
  claim.

Kinder is testnet only right now. Nothing is live with real money, so no funds are at
risk. Join the early access list if you want to try the testnet round or give
feedback.
