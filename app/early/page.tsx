import Link from "next/link";
import Logo from "@/components/Logo";
import EarlyWaitlist from "@/components/EarlyWaitlist";
import { getPublicConfig } from "@/lib/config";
import { waitlistCount } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Kinder - early access",
  description: "Get cashback when your lending position gets liquidated. Testnet only. No mainnet, no audit yet.",
};

// Real Base Sepolia testnet addresses (round 4 deployment, chain 84532).
const CONTRACTS = [
  { name: "KinderLiquidator", address: "0xA2F62DE90A95719448ac74F5bAf9710caaA96664" },
  { name: "AaveV3Adapter", address: "0x972959822720005299Fb393CBa14756eE299dD38" },
  { name: "UniswapV3SwapAdapter", address: "0xCD21419bCCDcC0B82F87Cc838e0849095ae19139" },
];

// Real fork proof numbers (local fork of Base Sepolia, real contracts and real
// Aave v3 + Uniswap v3 state; local test, not a public testnet transaction).
const PROOF = [
  {
    label: "Large loan, 50% close",
    debt: "1,103.18 USDC",
    cashback: "59.06 USDC",
    note: "Debt repaid and cashback paid to the borrower in the same transaction (round 5).",
  },
  {
    label: "Large loan, 50% close",
    debt: "1,106.61 USDC",
    cashback: "57.35 USDC",
    note: "Round 6 fork test with the new close-size logic; the rest of the debt stayed open.",
  },
  {
    label: "Small loan, 100% close",
    debt: "737.74 USDC",
    cashback: "35.65 USDC",
    note: "Round 6 fork test: the full debt closed, so the position is gone, and cashback was paid in the same transaction.",
  },
];

export default async function EarlyPage() {
  const config = getPublicConfig();
  const name = config.projectName;
  const sharePct = config.refundShareBps / 100;
  const shareLabel = Number.isInteger(sharePct) ? String(sharePct) : sharePct.toFixed(2);
  // A waitlist storage problem must not take the page down.
  const count = await waitlistCount().catch((err) => {
    console.error("[early] waitlist count failed:", err instanceof Error ? err.message : String(err));
    return 0;
  });

  return (
    <div className="page">
      <header className="site-header">
        <div className="container header-inner">
          <Link href="/" className="brand" aria-label={`${name} home`}>
            <Logo size={34} />
            <span>{name}</span>
          </Link>
          <nav className="nav" aria-label="Main">
            <Link href="/">Home</Link>
            <a href="#steps">How it works</a>
            <a href="#proof">Proof</a>
            <Link href="/registry">Registry</Link>
            <Link href="/demo">See the flow</Link>
          </nav>
          <Link href="#waitlist" className="btn btn-primary btn-sm">
            Join early access
          </Link>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="hero">
          <div className="hero-glow" aria-hidden="true" />
          <div className="container">
            <div className="section-head" style={{ marginBottom: 0 }}>
              <span className="eyebrow">
                <span className="dot" /> Early access · Base Sepolia testnet
              </span>
              <h1>
                Get cashback when you get liquidated.
                <br />
                <span className="accent">No custody. No lock-in.</span>
              </h1>
              <p className="lead">
                {name} watches the Aave v3 and Morpho positions you opt in. If a position becomes
                unhealthy, {name} liquidates it, swaps the collateral, repays the flash loan, and
                sends {shareLabel}% of the profit back to your wallet in the same transaction.
              </p>
              <div className="hero-actions">
                <a href="#waitlist" className="btn btn-primary btn-lg">
                  Join the early access list
                </a>
                <Link href="/demo" className="btn btn-ghost btn-lg">
                  Walk through the flow
                </Link>
              </div>
            </div>

            <div className="trust-note" role="note" style={{ marginTop: 28 }}>
              <p className="trust-note-title">Testnet only. No mainnet. No audit yet.</p>
              <p>
                Nothing is live with real money, so no funds are at risk. The contracts are
                unaudited and run on Base Sepolia test funds only. Do not send real money to any
                address on this page.
              </p>
            </div>
          </div>
        </section>

        {/* Three steps */}
        <section id="steps" className="section">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">How it works</span>
              <h2>Three short steps.</h2>
              <p>You stay in control of your position the whole time. {name} never holds your funds or keys.</p>
            </div>
            <div className="steps">
              <article className="step-card">
                <span className="step-num">1</span>
                <h3>Opt in with a signed message</h3>
                <p>
                  Connect a wallet and register your Aave v3 or Morpho position. You sign a short
                  consent text. No transaction, no gas, no approval to move your tokens.
                </p>
                <ul className="step-points">
                  <li>Only the position you register is watched</li>
                  <li>Remove it any time with another signed message</li>
                </ul>
              </article>
              <article className="step-card">
                <span className="step-num">2</span>
                <h3>{name} watches the health factor</h3>
                <p>
                  The bot checks your position around the clock. Above 1.00, nothing happens.
                  Below 1.00, the position is liquidatable, and the bot steps in with a flash loan
                  on Aave v3 and swaps the seized collateral on Uniswap v3.
                </p>
                <ul className="step-points">
                  <li>Swap has a minimum output and a slippage limit</li>
                  <li>If the swap slips, the whole transaction reverts</li>
                </ul>
              </article>
              <article className="step-card">
                <span className="step-num">3</span>
                <h3>You get {shareLabel}% of the profit back</h3>
                <p>
                  In the same transaction, {name} repays the flash loan and sends {shareLabel}% of
                  the liquidation profit to your wallet. The rest goes to the project owner. Every
                  refund is a public transaction.
                </p>
                <ul className="step-points">
                  <li>Automatic cashback, no claim step</li>
                  <li>{shareLabel}% of the profit, not {shareLabel}% of your whole loss</li>
                </ul>
              </article>
            </div>
          </div>
        </section>

        {/* Real proof */}
        <section id="proof" className="section section-alt">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">Real proof</span>
              <h2>Numbers from the fork test.</h2>
              <p>
                The full path ran on a local fork of Base Sepolia with the real {name} contracts and
                real Aave v3 + Uniswap v3 state. These are local test runs with test funds, not
                public testnet transactions. All amounts are test tokens.
              </p>
            </div>
            <div className="steps">
              {PROOF.map((p) => (
                <article className="step-card" key={`${p.label}-${p.debt}`}>
                  <span className="badge badge-protocol">{p.label}</span>
                  <h3 style={{ marginTop: 14 }}>{p.cashback} cashback</h3>
                  <p>
                    <strong>{p.debt}</strong> of debt repaid. {p.note}
                  </p>
                </article>
              ))}
            </div>
            <p className="hint" style={{ marginTop: 18 }}>
              A {shareLabel}% cashback is {shareLabel}% of the liquidation profit on the liquidated
              part, not {shareLabel}% of the whole loss. Liquidation is still final. The public
              Base Sepolia testnet cannot be pushed below 1.00 honestly, because its price feeds
              are Chainlink oracles that only Chainlink can update.
            </p>
          </div>
        </section>

        {/* Testnet contracts */}
        <section id="contracts" className="section">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">Testnet contracts</span>
              <h2>Live on Base Sepolia (chain 84532).</h2>
              <p>
                Test funds only. These addresses are the real round 4 deployment; no mainnet
                deployment exists. One small real test position is registered and watched by the
                bot in dry run.
              </p>
            </div>
            <div className="table-wrap">
              <table className="receipts-table">
                <thead>
                  <tr>
                    <th>Contract</th>
                    <th>Address (Base Sepolia)</th>
                  </tr>
                </thead>
                <tbody>
                  {CONTRACTS.map((c) => (
                    <tr key={c.name}>
                      <td data-label="Contract">
                        <strong>{c.name}</strong>
                      </td>
                      <td data-label="Address" className="mono">
                        {c.address}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint" style={{ marginTop: 14 }}>
              Aave v3 Pool on Base Sepolia:{" "}
              <span className="mono">0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27</span>. Explorer:{" "}
              <a
                className="tx-link"
                href="https://sepolia.basescan.org/address/0xA2F62DE90A95719448ac74F5bAf9710caaA96664"
                target="_blank"
                rel="noreferrer"
              >
                BaseScan Sepolia ↗
              </a>
            </p>
          </div>
        </section>

        {/* Waitlist */}
        <section id="waitlist" className="section section-alt">
          <div className="container">
            <div className="waitlist-card">
              <div className="waitlist-copy">
                <span className="eyebrow">Early access</span>
                <h2>Get an email when the testnet round opens.</h2>
                <p>
                  Leave your email. We will write when the Base Sepolia round is ready for testers
                  and again when an audit is done. No spam. No sharing. Ask us to remove you at any
                  time.
                </p>
                <ul className="step-points" style={{ marginTop: 20 }}>
                  <li>Testnet only. No mainnet. No audit yet.</li>
                  <li>No funds are at risk: nothing is live with real money.</li>
                  <li>You can remove a registered position at any time.</li>
                </ul>
              </div>
              <EarlyWaitlist projectName={name} initialCount={count} />
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div className="brand">
            <Logo size={26} />
            <span>{name}</span>
          </div>
          <p className="muted">
            Friendly liquidation with cashback. Unaudited, testnet only, no mainnet yet.
          </p>
          <div className="footer-links">
            <Link href="/">Home</Link>
            <Link href="/registry">Registry</Link>
            <Link href="/demo">See the flow</Link>
            <a href="#waitlist">Waitlist</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
