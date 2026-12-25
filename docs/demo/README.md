# Kinder demo walkthrough

File: [`walkthrough.mp4`](walkthrough.mp4) - 62 seconds, 1280x720, H.264, about 6.5 MB.

## What it is

An **animated walkthrough made from real screenshots** of the running site (not a
live screen recording). A real screen recording was not possible in this workspace:
the headless browser here is missing system libraries, and a browser with a wallet
extension is not available. The screenshots are real: they were taken from the live
site on `:3000` (through the cloud browser) and from the recorded local demo run.

## Scenes (in order)

| # | Scene | Source | On screen |
| --- | --- | --- | --- |
| 1 | Landing | live site, viewport 1024x681 | Hero, latest fork refund (35.65 USDC), early access link in the menu |
| 2 | Early access page | live `/early` | Title, three-step lead, "Testnet only. No mainnet. No audit yet." |
| 3 | Three steps | live `/early#steps` | Opt in, bot watches, 50% of profit back |
| 4 | Real fork proof | live `/early#proof` | 59.06, 57.35 and 35.65 USDC cashback cards with debt repaid |
| 5 | Testnet contracts | live `/early#contracts` | Base Sepolia addresses (KinderLiquidator, AaveV3Adapter, UniswapV3SwapAdapter) |
| 6 | Waitlist | live `/early#waitlist` | Email form and consent note |
| 7 | Connect wallet | live `/registry` | Connect card, no-wallet state |
| 8 | Consent text | live `/registry` | The exact message a wallet signs |
| 9 | Registry | recorded local demo (`screenshots/07-registry-registered.png`) | Position card, health factor, estimated refund, register form. Labelled as local demo. |
| 10 | Receipts | live landing `#receipts` | The three fork test receipts (59.06, 57.35, 35.65 USDC), tagged "Fork test" |

## Notes

- Every frame uses the real UI and real numbers. Nothing is animated as fake data.
- Scene 9 is the one older screenshot: it shows a registered position on the local
  test chain with the local demo wallet. The caption says so. The live site's
  `/registry` with a connected wallet looks the same, but a wallet extension is not
  available in this workspace.
- The fork receipt numbers are local test results with test funds. They are not
  public testnet transactions.
- Source screenshots are kept in `docs/demo/frames/` (the frames used in the video).
- The caption bar at the bottom of each scene covers the lower part of the page.
  Full source screenshots are in `docs/demo/frames/` and `screenshots/`.
