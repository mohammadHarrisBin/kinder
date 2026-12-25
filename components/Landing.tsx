"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Logo from "@/components/Logo";
import { waitlistConsentText } from "@/lib/consent";
import type { BotStatus, PublicConfig, Receipt, Stats } from "@/lib/types";
import { formatDate, formatToken, shortAddress } from "@/lib/format";

interface Props {
  config: PublicConfig;
  initialReceipts: Receipt[];
  initialStats: Stats;
  initialWaitlistCount: number;
}

function StatRefunded({ stats }: { stats: Stats }) {
  if (stats.totalRefunded.length === 0) return <span className="stat-value">0.00</span>;
  return (
    <span className="stat-value">
      {stats.totalRefunded.map((t, i) => (
        <span key={t.symbol}>
          {i > 0 ? " + " : ""}
          {formatToken(t.amount, t.decimals)}
          <span className="stat-unit"> {t.symbol}</span>
        </span>
      ))}
    </span>
  );
}

export default function Landing({ config, initialReceipts, initialStats, initialWaitlistCount }: Props) {
  const [receipts, setReceipts] = useState<Receipt[]>(initialReceipts);
  const [stats, setStats] = useState<Stats>(initialStats);
  const [waitlistCount, setWaitlistCount] = useState(initialWaitlistCount);
  const [status, setStatus] = useState<BotStatus | null>(null);
  const refundShare = config.refundShareBps;
  const chainLabel = (chainId: number) =>
    config.chains.find((c) => c.chainId === chainId)?.shortName ?? `Chain ${chainId}`;

  // Waitlist form state.
  const [contact, setContact] = useState("");
  const [consent, setConsent] = useState(false);
  const [waitlistState, setWaitlistState] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [waitlistMessage, setWaitlistMessage] = useState("");
  const [joinedContact, setJoinedContact] = useState("");

  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const [receiptRes, waitlistRes, statusRes] = await Promise.all([
          fetch("/api/receipts", { cache: "no-store" }),
          fetch("/api/waitlist", { cache: "no-store" }),
          fetch("/api/status", { cache: "no-store" }),
        ]);
        if (alive && receiptRes.ok) {
          const data = await receiptRes.json();
          setReceipts(data.receipts);
          setStats(data.stats);
        }
        if (alive && waitlistRes.ok) {
          const data = await waitlistRes.json();
          setWaitlistCount(data.count);
        }
        if (alive && statusRes.ok) {
          setStatus(await statusRes.json());
        }
      } catch {
        // Keep the last values; the next poll tries again.
      }
    }
    poll();
    const timer = setInterval(poll, 8000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  async function handleWaitlist(e: React.FormEvent) {
    e.preventDefault();
    setWaitlistMessage("");
    if (!contact.trim()) {
      setWaitlistState("error");
      setWaitlistMessage("Enter your email or wallet address.");
      return;
    }
    if (!consent) {
      setWaitlistState("error");
      setWaitlistMessage("Tick the consent box first.");
      return;
    }
    setWaitlistState("submitting");
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contact: contact.trim(), consent: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not join the waitlist");
      setWaitlistCount(data.count);
      setJoinedContact(contact.trim());
      setWaitlistState("done");
      setContact("");
      setConsent(false);
    } catch (err) {
      setWaitlistState("error");
      setWaitlistMessage(err instanceof Error ? err.message : "Could not join the waitlist");
    }
  }

  const sharePct = refundShare / 100;
  const shareLabel = Number.isInteger(sharePct) ? String(sharePct) : sharePct.toFixed(2);
  const latest = receipts[0];
  const name = config.projectName;

  return (
    <div className="page">
      <header className="site-header">
        <div className="container header-inner">
          <Link href="/" className="brand" aria-label={`${name} home`}>
            <Logo size={34} />
            <span>{name}</span>
          </Link>
          <nav className="nav" aria-label="Main">
            <a href="#how-it-works">How it works</a>
            <Link href="/early">Early access</Link>
            <Link href="/demo">See the flow</Link>
            <a href="#receipts">Receipts</a>
            <a href="#trust">Trust &amp; risks</a>
          </nav>
          <Link href="/registry" className="btn btn-primary btn-sm">
            Open registry
          </Link>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="hero">
          <div className="hero-glow" aria-hidden="true" />
          <div className="container hero-grid">
            <div className="hero-copy">
              <span className="eyebrow">
                <span className="dot" /> Crypto liquidation, with a refund
              </span>
              <h1>
                Get liquidated.
                <br />
                <span className="accent">Get half your penalty back.</span>
              </h1>
              <p className="lead">
                {name} watches your Aave v3 and Morpho positions. If one becomes unhealthy, we
                liquidate it with a flash loan. In the same transaction, {shareLabel}% of the
                liquidation profit goes straight back to your wallet.
              </p>
              <div className="hero-actions">
                <Link href="/registry" className="btn btn-primary btn-lg">
                  Register your position
                </Link>
                <Link href="/demo" className="btn btn-ghost btn-lg">
                  See the flow
                </Link>
              </div>
              <ul className="chips" aria-label="Key points">
                <li>Non-custodial</li>
                <li>Refund in the same transaction</li>
                <li>Checkable on-chain</li>
                <li>Testnet stage, unaudited</li>
              </ul>
            </div>

            <div className="hero-visual" aria-label="Example refund receipt">
              <div className="receipt-card">
                <div className="receipt-card-head">
                  <span className="receipt-label">Refund receipt</span>
                  <span className="pill pill-mint">Same transaction</span>
                </div>
                <div className="receipt-amount">
                  <span className="receipt-amount-value">
                    {latest ? formatToken(latest.refund, latest.debtDecimals) : "—"}
                  </span>
                  <span className="receipt-amount-unit">{latest ? latest.debtSymbol : ""}</span>
                </div>
                <p className="receipt-caption">
                  {latest
                    ? `Paid back to the borrower's wallet in the latest liquidation (${chainLabel(latest.chainId)}).`
                    : "No live receipt yet. The first refund will show here."}
                </p>
                <dl className="receipt-rows">
                  <div>
                    <dt>Liquidation profit</dt>
                    <dd>{latest ? `${formatToken(latest.profit, latest.debtDecimals)} ${latest.debtSymbol}` : "—"}</dd>
                  </div>
                  <div>
                    <dt>Borrower cashback ({shareLabel}%)</dt>
                    <dd className="mint">{latest ? `${formatToken(latest.refund, latest.debtDecimals)} ${latest.debtSymbol}` : "—"}</dd>
                  </div>
                  <div>
                    <dt>Owner fee</dt>
                    <dd>{latest ? `${formatToken(latest.ownerFee, latest.debtDecimals)} ${latest.debtSymbol}` : "—"}</dd>
                  </div>
                  <div>
                    <dt>Paid to</dt>
                    <dd className="mono">{latest ? shortAddress(latest.borrower, 6) : "—"}</dd>
                  </div>
                </dl>
                <div className="receipt-foot">
                  {latest ? (
                    latest.explorerUrl ? (
                      <a href={latest.explorerUrl} target="_blank" rel="noreferrer" className="receipt-link">
                        View on explorer
                      </a>
                    ) : (
                      <span className="muted">{chainLabel(latest.chainId)} test receipt (no explorer link)</span>
                    )
                  ) : (
                    <span className="muted">Live receipts appear below</span>
                  )}
                </div>
              </div>
              <div className="receipt-orbit" aria-hidden="true" />
            </div>
          </div>
        </section>

        {/* Live stats */}
        <section className="stats-band" aria-label="Live stats">
          <div className="container stats-grid">
            <div className="stat">
              <span className="stat-label">Total refunded</span>
              <StatRefunded stats={stats} />
              <span className="stat-sub">Test funds returned to borrowers</span>
            </div>
            <div className="stat">
              <span className="stat-label">Wallets protected</span>
              <span className="stat-value">{stats.walletsProtected}</span>
              <span className="stat-sub">Borrowers who got cashback (test funds)</span>
            </div>
            <div className="stat">
              <span className="stat-label">Refund share</span>
              <span className="stat-value">
                {shareLabel}
                <span className="stat-unit">%</span>
              </span>
              <span className="stat-sub">Of the liquidation profit</span>
            </div>
            <div className="stat">
              <span className="stat-label">Waitlist</span>
              <span className="stat-value">{waitlistCount}</span>
              <span className="stat-sub">People waiting for early access</span>
            </div>
          </div>
        </section>

        {/* Bot status */}
        <section className="status-band" aria-label="Live status">
          <div className="container">
            <div className="status-grid">
              <div className="status-card">
                <span className="stat-label">Bot</span>
                <span className={`status-value ${status?.bot.alive ? (status.bot.status === "degraded" ? "status-warn" : "mint") : ""}`}>
                  <span className={`status-dot ${status?.bot.alive ? "on" : ""}`} aria-hidden="true" />
                  {!status
                    ? "Checking..."
                    : status.bot.alive
                      ? status.bot.status === "degraded"
                        ? "Alive (degraded)"
                        : status.bot.dryRun
                          ? "Alive (dry run)"
                          : "Alive"
                      : "Offline"}
                </span>
                <span className="stat-sub">
                  {status?.bot.lastSeenAt
                    ? `Last heartbeat ${status.bot.ageSeconds ?? 0}s ago${status.bot.dryRun ? " · dry run" : ""}`
                    : "No heartbeat yet"}
                </span>
              </div>
              <div className="status-card">
                <span className="stat-label">Positions watched</span>
                <span className="status-value">{status ? status.positionsWatched : "—"}</span>
                <span className="stat-sub">
                  {status && status.chainsWatched.length > 0
                    ? `Registered on ${status.chainsWatched.join(", ")}`
                    : "Registered on Base Sepolia"}
                </span>
              </div>
              <div className="status-card">
                <span className="stat-label">Liquidations done</span>
                <span className="status-value">{status ? status.liquidationsDone : "—"}</span>
                <span className="stat-sub">Refund receipts saved</span>
              </div>
              <div className="status-card">
                <span className="stat-label">Network</span>
                <span className="status-value">Base Sepolia</span>
                <span className="stat-sub">Testnet only · no mainnet</span>
              </div>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="section">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">How it works</span>
              <h2>Three steps. No lock-in. No custody.</h2>
              <p>
                You stay in control of your position the whole time. {name} never holds your
                collateral or your debt.
              </p>
            </div>
            <div className="steps">
              <article className="step-card">
                <span className="step-num">1</span>
                <h3>Register your position</h3>
                <p>
                  Connect a wallet and add your Aave v3 or Morpho position on Base Sepolia,
                  Base or Ethereum. You sign a short consent text. Only registered positions
                  get cashback.
                </p>
                <ul className="step-points">
                  <li>Registry in a real database, indexed by wallet</li>
                  <li>Nothing moves on-chain to register</li>
                </ul>
              </article>
              <article className="step-card">
                <span className="step-num">2</span>
                <h3>{name} watches it</h3>
                <p>
                  Our bot checks the health factor of every registered position and posts a
                  heartbeat so you can see it is alive. When a position falls below 1.00, it
                  becomes liquidatable. The bot steps in with an Aave flash loan.
                </p>
                <ul className="step-points">
                  <li>Health factor checked around the clock</li>
                  <li>Flash loan means no capital is trapped</li>
                </ul>
              </article>
              <article className="step-card">
                <span className="step-num">3</span>
                <h3>You get your cashback</h3>
                <p>
                  In the same transaction, {name} repays the flash loan, swaps the seized
                  collateral on Uniswap v3 with a minimum output, sends {shareLabel}% of the
                  profit to your wallet, and keeps the rest. The receipt is public.
                </p>
                <ul className="step-points">
                  <li>Automatic refund, no claim step</li>
                  <li>Every refund is a visible transaction</li>
                </ul>
              </article>
            </div>
          </div>
        </section>

        {/* Worked example */}
        <section id="example" className="section">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">Worked example</span>
              <h2>Where the borrower's money comes from.</h2>
              <p>
                These are the numbers from the fork test receipt in the table below. All amounts
                are test funds.
              </p>
            </div>
            <div className="example-layout">
              <div className="example-setup">
                <h3>Before the liquidation</h3>
                <ul className="example-list">
                  <li><span>Collateral</span><strong>0.06 WBTC (about $2,720)</strong></li>
                  <li><span>Debt</span><strong>2,205.87 USDC</strong></li>
                  <li><span>WBTC price drop</span><strong>-4.5% (on the local fork)</strong></li>
                  <li><span>Health factor</span><strong>0.977 (below 1.00 = liquidatable)</strong></li>
                </ul>
              </div>
              <div className="example-steps">
                <h3>What the bot does in one transaction</h3>
                <ol className="flow-list">
                  <li>
                    <strong>Takes a flash loan of 1,103.18 USDC</strong> and repays 50% of the
                    borrower's debt.
                  </li>
                  <li>
                    <strong>Receives 0.02662 WBTC</strong> as seized collateral: the repaid debt
                    plus the 5% liquidation bonus.
                  </li>
                  <li>
                    <strong>Sells the WBTC on Uniswap v3</strong> and gets about 1,221.86 USDC.
                  </li>
                  <li>
                    <strong>Repays the flash loan:</strong> 1,103.18 USDC plus a 0.55 USDC fee.
                    Profit left: 118.13 USDC.
                  </li>
                  <li>
                    <strong>Splits the profit:</strong> 59.06 USDC goes to the borrower's wallet in
                    the same transaction, 59.06 USDC to the owner.
                  </li>
                </ol>
              </div>
            </div>
            <p className="hint">
              A 50% refund is 50% of the liquidation profit, not 50% of the borrower's loss. The
              borrower still loses the seized collateral.
            </p>
          </div>
        </section>

        {/* Waitlist */}
        <section id="waitlist" className="section section-alt">
          <div className="container">
            <div className="waitlist-card">
              <div className="waitlist-copy">
                <span className="eyebrow">Early access</span>
                <h2>Be first in line when {name} opens.</h2>
                <p>
                  Leave an email or a wallet address. We will tell you when {name} is audited and
                  ready for real funds. No spam, and you can ask us to remove you at any time.
                </p>
                <div className="waitlist-count">
                  <span className="waitlist-count-num">{waitlistCount}</span>
                  <span className="waitlist-count-label">
                    {waitlistCount === 1 ? "person is" : "people are"} already on the waitlist
                  </span>
                </div>
                <p style={{ marginTop: 18 }}>
                  <Link href="/early" className="tx-link">
                    See the early access page and the testnet proof →
                  </Link>
                </p>
              </div>

              {waitlistState === "done" ? (
                <div className="waitlist-thanks" role="status">
                  <span className="thanks-mark" aria-hidden="true">
                    ✓
                  </span>
                  <h3>Thank you. You are on the list.</h3>
                  <p>
                    We saved <span className="mono">{joinedContact}</span> for early access. We
                    will only use it to contact you about {name}.
                  </p>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setWaitlistState("idle");
                      setJoinedContact("");
                    }}
                  >
                    Add another contact
                  </button>
                </div>
              ) : (
                <form className="waitlist-form" onSubmit={handleWaitlist} noValidate>
                  <label htmlFor="waitlist-contact">Email or wallet address</label>
                  <input
                    id="waitlist-contact"
                    className="waitlist-input"
                    type="text"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="you@example.com or 0x..."
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    disabled={waitlistState === "submitting"}
                  />
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                      disabled={waitlistState === "submitting"}
                    />
                    <span>
                      {waitlistConsentText(name)}
                    </span>
                  </label>
                  {waitlistMessage && (
                    <p className="form-error" role="alert">
                      {waitlistMessage}
                    </p>
                  )}
                  <button type="submit" className="btn btn-primary btn-block" disabled={waitlistState === "submitting"}>
                    {waitlistState === "submitting" ? "Saving..." : "Join the waitlist"}
                  </button>
                  <p className="hint">One entry per email or wallet. Stored in our database only.</p>
                </form>
              )}
            </div>
          </div>
        </section>

        {/* Receipts */}
        <section id="receipts" className="section">
          <div className="container">
            <div className="section-head section-head-row">
              <div>
                <span className="eyebrow">Live receipts</span>
                <h2>Every refund, out in the open.</h2>
                <p>
                  Each row is a liquidation where a borrower got cashback in the same transaction.
                  Test receipts are marked with their network. Only Base Sepolia receipts have an
                  explorer link.
                </p>
              </div>
              <span className="live-badge">
                <span className="dot" /> Live
              </span>
            </div>

            {receipts.length === 0 ? (
              <div className="empty-card">
                <h3>No refunds yet</h3>
                <p>
                  When the first registered position is liquidated, the refund transaction will
                  show up here with a link to the block explorer.
                </p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="receipts-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Borrower</th>
                      <th className="num">Refund</th>
                      <th className="num">Profit</th>
                      <th>Transaction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => (
                      <tr key={`${r.txHash}:${r.logIndex}`}>
                        <td data-label="Time">{formatDate(r.createdAt)}</td>
                        <td data-label="Borrower" className="mono">{shortAddress(r.borrower, 5)}</td>
                        <td data-label="Refund" className="num mint strong">
                          +{formatToken(r.refund, r.debtDecimals)} {r.debtSymbol}
                        </td>
                        <td data-label="Profit" className="num">
                          {formatToken(r.profit, r.debtDecimals)} {r.debtSymbol}
                        </td>
                        <td data-label="Transaction">
                          <span className="tx-local">
                            {r.explorerUrl ? (
                              <a href={r.explorerUrl} target="_blank" rel="noreferrer" className="tx-link mono">
                                {shortAddress(r.txHash, 5)} <span aria-hidden="true">↗</span>
                              </a>
                            ) : (
                              <span className="mono">{shortAddress(r.txHash, 5)}</span>
                            )}
                            <span className="tag">{chainLabel(r.chainId)}</span>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* How it works and why you can trust it (one page, honest) */}
        <section id="trust" className="section section-alt">
          <div className="container">
            <div className="section-head">
              <span className="eyebrow">Trust &amp; risks</span>
              <h2>How it works and why you can trust it.</h2>
              <p>
                The short version: the refund is written into the contract, not into a promise.
                Here is the whole flow, what you can check, and what can still go wrong.
              </p>
            </div>

            <div className="trust-note" role="note">
              <p className="trust-note-title">Testnet only. No mainnet. No audit yet.</p>
              <p>
                {name} runs on Base Sepolia test funds only. The contracts have no independent
                audit. Do not send real money.
              </p>
              <p>
                <strong>Proven so far:</strong> the full money path ran on a local fork of Base
                Sepolia with the real Kinder contracts and real Aave v3 + Uniswap v3 state: a
                liquidation, the swap, the flash loan repayment, and a {shareLabel}% refund to the
                borrower in one transaction. The receipt is in the table above.
              </p>
              <p>
                <strong>Not proven yet:</strong> a live liquidation on the public Base Sepolia
                testnet. The testnet price feeds are Chainlink oracles that only Chainlink can
                update, so a healthy test position cannot be pushed below 1.00 there. See{" "}
                <span className="mono">docs/LAUNCH.md</span> for the details.
              </p>
            </div>

            <div className="trust-layout">
              <article className="trust-panel">
                <h3>The whole flow, in order</h3>
                <ol className="flow-list">
                  <li>
                    <strong>You register a position.</strong> Your wallet signs a consent text.
                    The entry is saved in the registry with your signature. You can remove it
                    later with another signed message.
                  </li>
                  <li>
                    <strong>The bot checks your health factor.</strong> It posts a heartbeat on
                    every pass. Above 1.00: nothing happens.
                  </li>
                  <li>
                    <strong>Below 1.00 the position is liquidatable.</strong> The bot calls{" "}
                    <span className="mono">KinderLiquidator.liquidate</span>. The contract takes
                    a flash loan of the debt asset from the Aave v3 Pool.
                  </li>
                  <li>
                    <strong>The Aave adapter liquidates.</strong> It calls{" "}
                    <span className="mono">Pool.liquidationCall</span> and receives the seized
                    collateral. Both the default path (underlying collateral) and the aToken
                    path (redeem) are supported.
                  </li>
                  <li>
                    <strong>The swap adapter sells the collateral on Uniswap v3.</strong> It
                    enforces two floors: the flash loan repayment plus your minimum profit,
                    and a live quote minus the slippage limit (3% by default).
                  </li>
                  <li>
                    <strong>The contract repays the loan and splits the profit.</strong>{" "}
                    {shareLabel}% goes to your wallet, the rest to the owner. All of it in the
                    same transaction. One event, one receipt, one explorer link.
                  </li>
                </ol>
              </article>

              <article className="trust-panel">
                <h3>Why you can trust it</h3>
                <ul className="trust-list">
                  <li>
                    <strong>The refund is enforced by code.</strong> The borrower address is
                    fixed in the call. The contract sends the cashback before the transaction
                    can succeed. The bot cannot send it anywhere else.
                  </li>
                  <li>
                    <strong>Every refund is a public transaction.</strong> The receipts feed
                    reads from our database, and each row links to the block explorer so you
                    can check the transfer yourself.
                  </li>
                  <li>
                    <strong>Nobody can fake a refund.</strong> Receipts and bot stats are
                    written behind a bot secret. The public can only read them.
                  </li>
                  <li>
                    <strong>We never hold your funds or your keys.</strong> Registering is a
                    signed message. No transaction, no gas, no approval to spend your tokens.
                  </li>
                  <li>
                    <strong>The owner cannot take everything.</strong> The borrower share is
                    capped in the contract at 90%, and the owner share is public in the config.
                  </li>
                  <li>
                    <strong>You can leave at any time.</strong> Remove your position with a
                    signed request. Unregistered positions are never touched by {name}.
                  </li>
                </ul>
              </article>
            </div>

            <div className="risk-panel">
              <h3>Risks you should know about</h3>
              <ul className="risk-list">
                <li>
                  <strong>The contracts are not audited.</strong> A bug could lose funds. Do not
                  use real money yet. The project is in a testnet stage on Base Sepolia.
                </li>
                <li>
                  <strong>Liquidation is final.</strong> If your position is liquidated, part of
                  your collateral is gone. The cashback is {shareLabel}% of the liquidation
                  profit on the liquidated part, not {shareLabel}% of your whole loss.
                </li>
                <li>
                  <strong>The swap can fail or slip.</strong> If the Uniswap price moves more
                  than the slippage limit, or the swap fails, the whole transaction reverts.
                  The loan is untouched, no refund is paid, and your position stays open.
                  Anyone, including a normal liquidator, can still liquidate it.
                </li>
                <li>
                  <strong>Your position can be liquidated before our bot acts.</strong> A
                  position below 1.00 is open to every liquidator on the market. {name} does
                  not guarantee that it wins the race, and there is no refund if someone else
                  liquidates you.
                </li>
                <li>
                  <strong>We depend on other protocols.</strong> Aave v3, Uniswap v3, the
                  oracles, and the RPC providers can fail or change. We do not control them.
                </li>
                <li>
                  <strong>Registry data is public.</strong> Your wallet address and position
                  are stored in our database. The waitlist stores the email or wallet you give
                  us. Do not register a position you want to keep private.
                </li>
                <li>
                  <strong>Availability is not promised.</strong> The bot can stop, run out of
                  gas, or lose the liquidation race. Testnet funds only.
                </li>
              </ul>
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
            Friendly liquidation with cashback. Working name, easy to rename. Unaudited, testnet
            funds only.
          </p>
          <div className="footer-links">
            <Link href="/registry">Registry</Link>
            <Link href="/early">Early access</Link>
            <Link href="/demo">See the flow</Link>
            <a href="#trust">Trust &amp; risks</a>
            <a href="#waitlist">Waitlist</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
