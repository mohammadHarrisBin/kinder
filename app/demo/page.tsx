import fs from "node:fs";
import path from "node:path";
import Link from "next/link";
import Logo from "@/components/Logo";
import { getPublicConfig } from "@/lib/config";
import { shortAddress } from "@/lib/format";

export const dynamic = "force-dynamic";

interface DemoRecording {
  kind: string;
  title: string;
  subtitle: string;
  recordedAt: string;
  network: { chainId: number; name: string };
  honest: string;
  borrower: string;
  liquidator: string;
  market: string;
  morphoAdapter?: string;
  marketId?: string;
  swapRouter: string;
  tokens: {
    collateral: { symbol: string; decimals: number };
    debt: { symbol: string; decimals: number };
  };
  shareBps: number;
  start: {
    collateralAmount: string;
    debtAmount: string;
    collateralPriceUsd: string;
    healthFactor: string;
  };
  drop: { collateralPriceUsd: string; healthFactor: string };
  safety: {
    dryRun?: { debtToCover: string; minSwapOutput: string; sent: boolean };
    paused?: { healthChecks: number; sent: boolean };
    perTxCap?: { debtToCover: string; cap: string; skipped: boolean };
    dailyCap?: { usedToday: string; debtToCover: string; cap: string; skipped: boolean };
  };
  transaction: {
    txHash: string;
    blockNumber: number;
    debtToCover: string;
    debtRepaid: string;
    collateralSeized: string;
    minSwapOutput: string;
    swappedOut: string;
    flashLoan: string;
    flashLoanPremium: string;
    owed: string;
    profit: string;
    refund: string;
    ownerFee: string;
  };
  after: { healthFactor: string; estimatedRefund?: string | null; remainingDebt?: string };
}

function loadRecordings(): DemoRecording[] {
  const dir = path.join(process.cwd(), "data");
  const files = ["demo-run.json", "demo-run-morpho.json"];
  const runs: DemoRecording[] = [];
  for (const name of files) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as DemoRecording;
      if (data && data.transaction && data.start) runs.push(data);
    } catch {
      // Skip a broken recording.
    }
  }
  return runs;
}

function amount(value: string | null | undefined, digits = 2): string {
  if (value === null || value === undefined) return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return num.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function recordDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

function RunSection({ run }: { run: DemoRecording }) {
  const debt = run.tokens.debt.symbol;
  const coll = run.tokens.collateral.symbol;
  const sharePct = run.shareBps / 100;
  const tx = run.transaction;
  const safety = run.safety || {};
  const isMorpho = run.kind === "morpho";

  const safetyLines: string[] = [];
  if (safety.dryRun) {
    safetyLines.push(
      `Dry run: the bot plans the liquidation (debt to cover ${amount(safety.dryRun.debtToCover)} ${debt}, minimum swap output ${amount(safety.dryRun.minSwapOutput)} ${debt}) and sends no transaction.`,
    );
  }
  if (safety.paused) {
    safetyLines.push("Pause switch: the bot does no health checks and sends no liquidation.");
  }
  if (safety.perTxCap) {
    safetyLines.push(
      `Per-transaction cap: the planned ${amount(safety.perTxCap.debtToCover)} ${debt} is above the cap of ${amount(safety.perTxCap.cap)} ${debt}, so the bot skips it.`,
    );
  }
  if (safety.dailyCap) {
    safetyLines.push(
      `Daily volume cap: ${amount(safety.dailyCap.usedToday)} used today + ${amount(safety.dailyCap.debtToCover)} planned is above the cap of ${amount(safety.dailyCap.cap)} ${debt}, so the bot skips it.`,
    );
  }

  return (
    <section className="panel demo-run" aria-label={`${run.title} recorded run`}>
      <div className="demo-run-head">
        <div>
          <div className="badges">
            <span className="badge badge-protocol">{run.title}</span>
            <span className="badge">{run.network.name}</span>
            <span className="pill pill-mint">Recorded run</span>
          </div>
          <h2>{run.title} liquidation, one transaction</h2>
          <p className="muted">{run.subtitle}</p>
        </div>
        <div className="demo-recorded">
          <span className="field-label">Recorded</span>
          <span>{recordDate(run.recordedAt)}</span>
        </div>
      </div>

      <p className="demo-honest">{run.honest}</p>

      <ol className="demo-timeline">
        <li className="demo-step">
          <span className="demo-step-num">1</span>
          <div className="demo-step-body">
            <h3>The borrower registers the position</h3>
            <p>
              Wallet <span className="mono">{run.borrower}</span> signs a short consent text. No
              transaction, no gas, no access to funds.
            </p>
            <div className="demo-mini-grid">
              <div>
                <span className="field-label">Collateral</span>
                <span className="demo-value">
                  {amount(run.start.collateralAmount, 4)} {coll}
                </span>
              </div>
              <div>
                <span className="field-label">Debt</span>
                <span className="demo-value">
                  {amount(run.start.debtAmount)} {debt}
                </span>
              </div>
              <div>
                <span className="field-label">Collateral price</span>
                <span className="demo-value">${run.start.collateralPriceUsd}</span>
              </div>
              <div>
                <span className="field-label">Health factor</span>
                <span className="demo-value demo-hf-ok">{run.start.healthFactor}</span>
              </div>
            </div>
          </div>
        </li>

        <li className="demo-step">
          <span className="demo-step-num">2</span>
          <div className="demo-step-body">
            <h3>The bot checks it</h3>
            <p>
              Health factor {run.start.healthFactor} is above 1.00. The position is healthy. The bot
              logs it and does nothing.
            </p>
          </div>
        </li>

        <li className="demo-step">
          <span className="demo-step-num">3</span>
          <div className="demo-step-body">
            <h3>The price falls</h3>
            <p>
              Collateral drops from ${run.start.collateralPriceUsd} to ${run.drop.collateralPriceUsd}.
              Health factor falls to <strong className="demo-hf-bad">{run.drop.healthFactor}</strong>.
              Below 1.00 the position is liquidatable.
            </p>
            <div className="demo-hf-track" aria-hidden="true">
              <div className="demo-hf-line" />
              <span className="demo-hf-pin demo-hf-pin-ok" style={{ left: "68%" }}>
                {run.start.healthFactor}
              </span>
              <span className="demo-hf-pin demo-hf-pin-bad" style={{ left: "46%" }}>
                {run.drop.healthFactor}
              </span>
              <span className="demo-hf-mark">1.00</span>
            </div>
          </div>
        </li>

        {safetyLines.length > 0 && (
          <li className="demo-step">
            <span className="demo-step-num">4</span>
            <div className="demo-step-body">
              <h3>Safety switches stop a bad trade</h3>
              <p>Before it sends anything, the bot checks its safety switches. Each one blocked the liquidation:</p>
              <ul className="demo-safety-list">
                {safetyLines.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </div>
          </li>
        )}

        <li className="demo-step">
          <span className="demo-step-num">{safetyLines.length > 0 ? 5 : 4}</span>
          <div className="demo-step-body">
            <h3>One transaction does the rest</h3>
            <p>
              The bot sends one transaction to the liquidator contract{" "}
              <span className="mono">{shortAddress(run.liquidator, 6)}</span>. Everything below
              happens in that one transaction, or nothing happens at all.
            </p>
            <ul className="demo-actions">
              <li>
                <span className="demo-action-tag">Flash loan</span>
                <span>
                  Borrow {amount(tx.flashLoan)} {debt} from the flash lender. Premium:{" "}
                  {amount(tx.flashLoanPremium)} {debt}.
                </span>
              </li>
              <li>
                <span className="demo-action-tag">{isMorpho ? "Liquidate on Morpho" : "Liquidate on Aave v3"}</span>
                <span>
                  Repay {amount(tx.debtRepaid)} {debt} of the borrower&apos;s debt. Seize{" "}
                  {amount(tx.collateralSeized, 4)} {coll} as collateral.
                  {isMorpho && run.marketId ? (
                    <>
                      {" "}Morpho market id <span className="mono">{shortAddress(run.marketId, 6)}</span>.
                    </>
                  ) : null}
                </span>
              </li>
              <li>
                <span className="demo-action-tag">Swap</span>
                <span>
                  Sell the {coll} for {debt} through the swap router. Minimum output{" "}
                  {amount(tx.minSwapOutput)} {debt}. Received {amount(tx.swappedOut)} {debt}.
                </span>
              </li>
              <li>
                <span className="demo-action-tag">Repay the loan</span>
                <span>
                  {amount(tx.owed)} {debt} goes back to the flash lender ({amount(tx.flashLoan)} loan +{" "}
                  {amount(tx.flashLoanPremium)} premium).
                </span>
              </li>
              <li>
                <span className="demo-action-tag demo-action-mint">Refund the borrower</span>
                <span>
                  <strong>
                    {amount(tx.refund)} {debt}
                  </strong>{" "}
                  goes to the borrower&apos;s wallet. That is {sharePct}% of the {amount(tx.profit)}{" "}
                  {debt} profit.
                </span>
              </li>
              <li>
                <span className="demo-action-tag">Owner fee</span>
                <span>
                  The other {amount(tx.ownerFee)} {debt} goes to the project owner.
                </span>
              </li>
            </ul>
            <div className="demo-txline">
              <span className="field-label">Transaction</span>
              <span className="mono demo-txhash">{tx.txHash}</span>
              <span className="tag">Block {tx.blockNumber}</span>
              <span className="tag">Local test chain</span>
            </div>
          </div>
        </li>

        <li className="demo-step">
          <span className="demo-step-num">{safetyLines.length > 0 ? 6 : 5}</span>
          <div className="demo-step-body">
            <h3>After the transaction</h3>
            <p>
              Health factor is back to <strong className="demo-hf-ok">{run.after.healthFactor}</strong>.
              {isMorpho && run.after.remainingDebt ? (
                <> Remaining Morpho debt: {amount(run.after.remainingDebt)} {debt}.</>
              ) : run.after.estimatedRefund ? (
                <> If it becomes unhealthy again, the estimated next refund is about {amount(run.after.estimatedRefund)} {debt}.</>
              ) : null}{" "}
              The refund is in the borrower&apos;s wallet, and the receipt is saved on the site.
            </p>
          </div>
        </li>
      </ol>

      <div className="demo-numbers" aria-label="Numbers from this run">
        <div>
          <span className="field-label">Debt repaid</span>
          <span className="demo-stat-value">{amount(tx.debtRepaid)} {debt}</span>
        </div>
        <div>
          <span className="field-label">Collateral seized</span>
          <span className="demo-stat-value">{amount(tx.collateralSeized, 4)} {coll}</span>
        </div>
        <div>
          <span className="field-label">Swap output</span>
          <span className="demo-stat-value">{amount(tx.swappedOut)} {debt}</span>
        </div>
        <div>
          <span className="field-label">Profit after loan</span>
          <span className="demo-stat-value">{amount(tx.profit)} {debt}</span>
        </div>
        <div>
          <span className="field-label">Borrower refund ({sharePct}%)</span>
          <span className="demo-stat-value mint">+{amount(tx.refund)} {debt}</span>
        </div>
        <div>
          <span className="field-label">Owner fee</span>
          <span className="demo-stat-value">{amount(tx.ownerFee)} {debt}</span>
        </div>
      </div>
    </section>
  );
}

export default function DemoPage() {
  const config = getPublicConfig();
  const runs = loadRecordings();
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
            <Link href="/#how-it-works">How it works</Link>
            <Link href="/#receipts">Receipts</Link>
            <Link href="/#trust">Trust</Link>
            <Link href="/demo" className="nav-active">See the flow</Link>
          </nav>
          <Link href="/registry" className="btn btn-primary btn-sm">
            Open registry
          </Link>
        </div>
      </header>

      <main className="container demo-main">
        <div className="demo-head">
          <span className="eyebrow">See the flow</span>
          <h1>
            Watch a liquidation happen.
            <br />
            <span className="accent">Step by step. Real numbers.</span>
          </h1>
          <p className="lead">
            This page walks through a real recorded run of the {name} contracts and bot. No wallet
            needed. Every number below comes from the run itself, not from a mock-up.
          </p>
          <div className="chips">
            <span>No wallet needed</span>
            <span>Recorded on the local test chain</span>
            <span>Test funds only, unaudited</span>
          </div>
        </div>

        {runs.length === 0 ? (
          <section className="panel demo-empty">
            <h2>No recording yet</h2>
            <p className="muted">
              Run <span className="mono">npm run demo</span> and <span className="mono">npm run demo:morpho</span>{" "}
              on the local chain. Each run writes its numbers to <span className="mono">data/</span>{" "}
              and they appear here.
            </p>
          </section>
        ) : (
          <div className="demo-runs">
            {runs.map((run) => (
              <RunSection key={run.kind} run={run} />
            ))}
          </div>
        )}

        <section className="panel demo-cta">
          <div>
            <h2>Want this for your own position?</h2>
            <p className="muted">
              Registration is opt-in and free. You sign a consent text, not a transaction. The first
              real runs will be on Base Sepolia with test funds, then Base after an audit.
            </p>
          </div>
          <div className="demo-cta-actions">
            <Link href="/#waitlist" className="btn btn-primary">
              Join the waitlist
            </Link>
            <Link href="/registry" className="btn btn-ghost">
              Open registry
            </Link>
            <Link href="/#trust" className="btn btn-ghost">
              Read the risks
            </Link>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div className="brand">
            <Logo size={26} />
            <span>{name}</span>
          </div>
          <p className="muted">Friendly liquidation with cashback. Not audited, testnet funds only.</p>
          <div className="footer-links">
            <Link href="/">Home</Link>
            <Link href="/registry">Registry</Link>
            <a href="/#waitlist">Waitlist</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
