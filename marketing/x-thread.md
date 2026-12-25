NOTE: Draft for the owner to post from his own account. Not published. 6 posts max,
plain text, 280 characters or less each. Replace [early access link].

1/
When a lending position gets liquidated, the borrower loses collateral and pays a
penalty. We are testing a simple swap: if our liquidator closes your position, half
of the profit goes back to your wallet in the same transaction. Testnet only. No real
money yet.

2/
How it works:
1. You register an Aave v3 or Morpho position with a signed message. No gas, no
custody.
2. A bot watches the health factor. Below 1.00, it liquidates with a flash loan.
3. It swaps the collateral on Uniswap v3, repays the loan, and sends you 50% of the
profit.

3/
Does it work? On a local fork of Base Sepolia with the real contracts, one
liquidation repaid 1,103.18 USDC of debt and sent 59.06 USDC cashback to the borrower
in the same tx. A later test closed a small loan in full: 737.74 USDC repaid, 35.65
USDC back. Test funds only.

4/
The honest parts: the contracts are unaudited. Mainnet is not live. The 50% is half
of the liquidation profit on the liquidated part, not half of your loss. Liquidation
is still final. If another liquidator gets there first, there is no cashback.

5/
What if the swap slips? The whole transaction reverts and the loan is never taken.
Small loans under $2,000 close in full under Aave v3.3 rules; larger ones close 50%.
The bot has caps, a cooldown, and a minimum profit guard. Testnet contracts are on
Base Sepolia.

6/
Want to try the testnet round or give feedback? The early access page has the three
steps, the fork numbers and the Base Sepolia contract addresses: [early access link]
The waitlist is one email. Unaudited, testnet only, no mainnet yet.
