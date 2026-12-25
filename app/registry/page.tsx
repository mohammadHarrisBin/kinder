"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatUnits, getAddress, isAddress } from "ethers";
import Logo from "@/components/Logo";
import { consentMessage, protocolLabel, removalMessage } from "@/lib/consent";
import { formatDate, formatHealthFactor, formatToken, healthState, shortAddress } from "@/lib/format";
import type { Protocol, PublicConfig, Receipt, RegistryEntryView } from "@/lib/types";
import {
  connectWallet,
  getInjected,
  readWalletState,
  signWithWallet,
  switchNetwork,
  type Eip1193Provider,
} from "@/lib/wallet";

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO = "";

function normalizeAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return isAddress(trimmed) ? getAddress(trimmed) : trimmed;
}

function healthBarWidth(hf: string | null): string {
  if (!hf) return "0%";
  try {
    const value = Number(formatUnits(BigInt(hf), 18));
    if (!Number.isFinite(value) || value > 1000) return "100%";
    return `${Math.max(4, Math.min(100, (value / 2) * 100))}%`;
  } catch {
    return "0%";
  }
}

function stateLabel(state: "safe" | "warn" | "danger" | "none"): string {
  if (state === "danger") return "Liquidatable";
  if (state === "warn") return "Close to the line";
  if (state === "safe") return "Healthy";
  return "No health data";
}

// Chains shown to users: no local test chain, no local forks, and only chains with a
// Kinder deployment. Hidden chains stay in the bot config and the API.
function visibleChainsOf(config: PublicConfig | null) {
  if (!config) return [];
  return config.chains.filter((c) => !c.local && !c.fork && Boolean(config.deployments[String(c.chainId)]));
}

export default function RegistryPage() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [walletAvailable, setWalletAvailable] = useState<boolean | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);

  const [entries, setEntries] = useState<RegistryEntryView[] | null>(null);
  const [history, setHistory] = useState<Receipt[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Register form.
  const [protocol, setProtocol] = useState<Protocol>("aave-v3");
  const [formChainId, setFormChainId] = useState<number | "">("");
  const [market, setMarket] = useState("");
  const [collateralAsset, setCollateralAsset] = useState("");
  const [debtAsset, setDebtAsset] = useState("");
  const [marketId, setMarketId] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  // Load public config and wallet state.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/config", { cache: "no-store" });
        if (!res.ok) throw new Error("Could not load site config");
        const data = (await res.json()) as PublicConfig;
        if (!alive) return;
        setConfig(data);
        const listed = visibleChainsOf(data);
        const preferred =
          listed.find((c) => c.chainId === 84532) ?? listed.find((c) => c.testnet) ?? listed[0];
        if (preferred) setFormChainId(preferred.chainId);
      } catch (err) {
        if (alive) setConfigError(err instanceof Error ? err.message : "Could not load site config");
      }

      const eth = getInjected();
      if (!alive) return;
      setWalletAvailable(Boolean(eth));
      if (!eth) return;
      try {
        const state = await readWalletState(eth);
        if (!alive) return;
        setAccount(state.account);
        setChainId(state.chainId);
      } catch {
        // Wallet is locked or not ready; stay disconnected.
      }
      const onAccounts = (...args: unknown[]) => {
        const accounts = args[0] as string[] | undefined;
        setAccount(accounts && accounts.length > 0 ? getAddress(accounts[0]) : null);
      };
      const onChain = (...args: unknown[]) => {
        const hex = args[0] as string;
        setChainId(Number.parseInt(hex, 16));
      };
      eth.on?.("accountsChanged", onAccounts);
      eth.on?.("chainChanged", onChain);
      return () => {
        alive = false;
        eth.removeListener?.("accountsChanged", onAccounts);
        eth.removeListener?.("chainChanged", onChain);
      };
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refresh = useCallback(async (wallet: string) => {
    setLoadError(null);
    try {
      const [regRes, recRes] = await Promise.all([
        fetch(`/api/registry?wallet=${wallet}&health=1`, { cache: "no-store" }),
        fetch(`/api/receipts?wallet=${wallet}`, { cache: "no-store" }),
      ]);
      if (!regRes.ok) throw new Error("Could not load your positions");
      if (!recRes.ok) throw new Error("Could not load your refund history");
      const regData = (await regRes.json()) as RegistryEntryView[];
      const recData = (await recRes.json()) as { receipts: Receipt[] };
      setEntries(regData);
      setHistory(recData.receipts);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load your data");
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    if (account) {
      setEntries(null);
      refresh(account);
    } else {
      setEntries(null);
      setHistory([]);
    }
  }, [account, refresh]);

  async function handleConnect() {
    const eth = getInjected();
    if (!eth) {
      setWalletAvailable(false);
      return;
    }
    setConnecting(true);
    setConnectError(null);
    try {
      const state = await connectWallet(eth);
      setAccount(state.account);
      setChainId(state.chainId);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : "Wallet connection failed");
    } finally {
      setConnecting(false);
    }
  }

  async function handleSwitch(chain: PublicConfig["chains"][number]) {
    const eth = getInjected();
    if (!eth) return;
    setSwitching(chain.chainId);
    setConnectError(null);
    try {
      await switchNetwork(eth, chain);
      setChainId(chain.chainId);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : `Could not switch to ${chain.name}`);
    } finally {
      setSwitching(null);
    }
  }

  const visibleChains = useMemo(() => visibleChainsOf(config), [config]);

  const supportedChain = useMemo(
    () => (visibleChains.length > 0 && chainId !== null ? visibleChains.find((c) => c.chainId === chainId) ?? null : null),
    [visibleChains, chainId],
  );

  const selectedChain = useMemo(
    () => (visibleChains.length > 0 && formChainId !== "" ? visibleChains.find((c) => c.chainId === formChainId) ?? null : null),
    [visibleChains, formChainId],
  );

  const selectedDeployment = useMemo(
    () => (config && formChainId !== "" ? config.deployments[String(formChainId)] ?? null : null),
    [config, formChainId],
  );

  const consentPreview = useMemo(() => {
    if (!config || !selectedChain) return "";
    return consentMessage(config.projectName, {
      wallet: account ?? "(your wallet address)",
      chainId: selectedChain.chainId,
      chainName: selectedChain.name,
      protocol,
      market: normalizeAddress(market),
      collateralAsset: normalizeAddress(collateralAsset),
      debtAsset: normalizeAddress(debtAsset),
      marketId: marketId.trim().toLowerCase(),
      refundShareBps: config.refundShareBps,
    });
  }, [config, account, selectedChain, protocol, market, collateralAsset, debtAsset, marketId]);

  function fillLocalMarket() {
    if (!selectedDeployment) return;
    setMarket(selectedDeployment.market);
    setCollateralAsset(selectedDeployment.collateralToken ?? "");
    setDebtAsset(selectedDeployment.debtToken ?? "");
    setMarketId("");
  }

  function fillAavePool() {
    const id = String(formChainId);
    const pool = config?.networks?.[id]?.aaveV3Pool;
    if (pool) setMarket(pool);
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFormOk(null);
    const eth = getInjected();
    if (!eth || !account || !config || !selectedChain) {
      setFormError("Connect a wallet first.");
      return;
    }
    if (chainId !== selectedChain.chainId) {
      setFormError(`Switch your wallet to ${selectedChain.name} before you register this position.`);
      return;
    }
    const wallet = account;
    const marketClean = market.trim();
    const collateralClean = collateralAsset.trim();
    const debtClean = debtAsset.trim();
    const idClean = marketId.trim().toLowerCase();

    if (!isAddress(marketClean)) {
      setFormError("Enter a valid market address (0x...).");
      return;
    }
    if (collateralClean && !isAddress(collateralClean)) {
      setFormError("Collateral asset is not a valid address.");
      return;
    }
    if (debtClean && !isAddress(debtClean)) {
      setFormError("Debt asset is not a valid address.");
      return;
    }
    if (protocol === "morpho" && !BYTES32.test(idClean)) {
      setFormError("Morpho needs a market id: a 32-byte hex value (0x...).");
      return;
    }
    if (!collateralClean || !debtClean) {
      setFormError("Enter the collateral asset and the debt asset. The bot needs both to liquidate and swap.");
      return;
    }
    if (!consentChecked) {
      setFormError("Read and accept the consent text first.");
      return;
    }

    setSubmitting(true);
    try {
      const text = consentMessage(config.projectName, {
        wallet,
        chainId: selectedChain.chainId,
        chainName: selectedChain.name,
        protocol,
        market: getAddress(marketClean),
        collateralAsset: collateralClean ? getAddress(collateralClean) : ZERO,
        debtAsset: debtClean ? getAddress(debtClean) : ZERO,
        marketId: idClean,
        refundShareBps: config.refundShareBps,
      });
      const signature = await signWithWallet(eth, wallet, text);
      const res = await fetch("/api/registry", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          wallet,
          chainId: selectedChain.chainId,
          protocol,
          market: marketClean,
          collateralAsset: collateralClean,
          debtAsset: debtClean,
          marketId: idClean,
          signature,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Registration failed");
      setFormOk("Position registered. Kinder now watches it for cashback.");
      setMarket("");
      setCollateralAsset("");
      setDebtAsset("");
      setMarketId("");
      setConsentChecked(false);
      await refresh(wallet);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Registration failed";
      setFormError(message.includes("user rejected") ? "Signature request was cancelled." : message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(entry: RegistryEntryView) {
    const eth = getInjected();
    if (!eth || !account || !config) return;
    setListError(null);
    setRemovingId(entry.id);
    try {
      const text = removalMessage(config.projectName, account, entry.id);
      const signature = await signWithWallet(eth, account, text);
      const res = await fetch("/api/registry", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: entry.id, wallet: account, signature }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not remove the position");
      await refresh(account);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not remove the position";
      setListError(message.includes("user rejected") ? "Signature request was cancelled." : message);
    } finally {
      setRemovingId(null);
    }
  }

  const shareLabel = config
    ? String(Number.isInteger(config.refundShareBps / 100) ? config.refundShareBps / 100 : (config.refundShareBps / 100).toFixed(2))
    : "50";

  return (
    <div className="page">
      <header className="site-header">
        <div className="container header-inner">
          <Link href="/" className="brand" aria-label="Kinder home">
            <Logo size={34} />
            <span>{config?.projectName ?? "Kinder"}</span>
          </Link>
          <nav className="nav" aria-label="Main">
            <Link href="/#how-it-works">How it works</Link>
            <Link href="/demo">See the flow</Link>
            <Link href="/#receipts">Receipts</Link>
            <Link href="/#trust">Trust</Link>
          </nav>
          <div className="header-wallet">
            {account ? (
              <>
                <span className={`net-pill ${supportedChain ? "net-ok" : "net-bad"}`}>
                  {supportedChain ? supportedChain.shortName : `Chain ${chainId}`}
                </span>
                <span className="wallet-chip mono" title={account}>
                  {shortAddress(account, 4)}
                </span>
              </>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={handleConnect} disabled={connecting}>
                {connecting ? "Connecting..." : "Connect wallet"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="container registry-main">
        <div className="registry-head">
          <span className="eyebrow">Registry</span>
          <h1>Your positions, your cashback.</h1>
          <p className="lead">
            Register a lending position so {config?.projectName ?? "Kinder"} can watch it. If it becomes
            unhealthy, {config?.projectName ?? "Kinder"} liquidates it on Aave v3, swaps the collateral on
            Uniswap v3, and sends {shareLabel}% of the profit back to your wallet in the same transaction.
            Testnet stage on Base Sepolia: use test funds only.
          </p>
        </div>

        {configError && (
          <div className="alert alert-error" role="alert">
            {configError}
          </div>
        )}

        {/* Not connected */}
        {!account && (
          <section className="connect-card">
            {walletAvailable === false ? (
              <>
                <h2>No wallet found in this browser</h2>
                <p>
                  Install MetaMask or another EVM wallet to connect. Then come back to this page and
                  connect. Nothing else is needed.
                </p>
                <a className="btn btn-ghost" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                  Get a wallet ↗
                </a>
              </>
            ) : (
              <>
                <h2>Connect your wallet to start</h2>
                <p>
                  You will sign a short consent text for each position. Registering needs no
                  transaction and no gas. {config?.projectName ?? "Kinder"} never gets access to your funds.
                </p>
                <button type="button" className="btn btn-primary btn-lg" onClick={handleConnect} disabled={connecting}>
                  {connecting ? "Connecting..." : "Connect wallet"}
                </button>
              </>
            )}
            {connectError && <p className="form-error">{connectError}</p>}
            <ol className="optin-steps">
              <li>
                <strong>Connect your wallet.</strong> Use MetaMask or another EVM wallet.
              </li>
              <li>
                <strong>Switch to Base Sepolia.</strong> Your wallet will be on chain 84532. Use
                test funds only.
              </li>
              <li>
                <strong>Enter your position.</strong> The Aave v3 Pool address, the collateral
                asset, and the debt asset. You can fill the pool address with one button.
              </li>
              <li>
                <strong>Read and sign the consent text.</strong> No transaction, no gas, no token
                approval. Only the position you register is watched.
              </li>
            </ol>
            <div className="form-row">
              <span className="label">Consent text you will sign</span>
              <pre className="consent-box" aria-label="Consent text you will sign">
{consentPreview || "Connect a wallet to see the exact consent text."}
              </pre>
              <span className="hint">
                The wallet line shows your address once you connect. Nothing is saved until you
                sign this text.
              </span>
            </div>
            <ul className="connect-points">
              <li>
                Supported networks:{" "}
                {visibleChains.length > 0 ? visibleChains.map((c) => c.name).join(", ") : "Base Sepolia"}
              </li>
              <li>Supported protocols: Aave v3, Morpho</li>
              <li>Only positions you register are watched</li>
            </ul>
          </section>
        )}

        {/* Connected */}
        {account && (
          <>
            {/* Wrong network */}
            {config && chainId !== null && !supportedChain && (
              <section className="wrong-network" role="alert">
                <div>
                  <h2>Wrong network</h2>
                  <p>
                    Your wallet is on chain {chainId}. {config.projectName} supports{" "}
                    {visibleChains.map((c) => c.name).join(", ")}. Switch to one of them to register
                    positions.
                  </p>
                </div>
                <div className="network-actions">
                  {visibleChains.map((c) => (
                    <button
                      key={c.chainId}
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSwitch(c)}
                      disabled={switching !== null}
                    >
                      {switching === c.chainId ? "Switching..." : `Switch to ${c.name}`}
                    </button>
                  ))}
                </div>
                {connectError && <p className="form-error">{connectError}</p>}
              </section>
            )}
            {supportedChain && connectError && <p className="form-error">{connectError}</p>}

            <div className="registry-grid">
              <div className="registry-col">
                {/* Positions */}
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2>Your positions</h2>
                      <p className="muted">Only these positions get cashback.</p>
                    </div>
                    <span className="tag">{entries ? entries.length : "…"} registered</span>
                  </div>

                  {loadError && (
                    <div className="alert alert-error" role="alert">
                      {loadError}
                    </div>
                  )}
                  {listError && (
                    <div className="alert alert-error" role="alert">
                      {listError}
                    </div>
                  )}

                  {entries === null && !loadError && (
                    <div className="skeleton-wrap" aria-hidden="true">
                      <div className="skeleton" />
                      <div className="skeleton skeleton-sm" />
                    </div>
                  )}

                  {entries !== null && entries.length === 0 && !loadError && (
                    <div className="empty-inline">
                      <h3>No positions registered yet</h3>
                      <p>
                        Add your Aave v3 or Morpho position with the form. You will sign a consent
                        text, and the position appears here with its health factor and estimated
                        refund.
                      </p>
                    </div>
                  )}

                  {entries?.map((entry) => {
                    const state = healthState(entry.healthFactor);
                    return (
                      <article className="position-card" key={entry.id}>
                        <div className="position-top">
                          <div className="badges">
                            <span className="badge badge-protocol">{entry.protocolLabel}</span>
                            <span className="badge">{entry.chainName}</span>
                            <span className={`pill pill-${state}`}>{stateLabel(state)}</span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-ghost"
                            onClick={() => handleRemove(entry)}
                            disabled={removingId === entry.id}
                          >
                            {removingId === entry.id ? "Removing..." : "Remove"}
                          </button>
                        </div>

                        <div className="health-row">
                          <div>
                            <span className="field-label">Health factor</span>
                            <div className={`hf-value hf-${state}`}>
                              {formatHealthFactor(entry.healthFactor)}
                            </div>
                          </div>
                          <div className="hf-bar" aria-hidden="true">
                            <div className={`hf-bar-fill hf-${state}`} style={{ width: healthBarWidth(entry.healthFactor) }} />
                            <span className="hf-marker" style={{ left: "50%" }} />
                          </div>
                        </div>

                        <div className="position-grid">
                          <div>
                            <span className="field-label">Estimated refund</span>
                            <div className="position-value mint">
                              {entry.estimatedRefund && entry.estimatedRefundSymbol
                                ? `≈ ${formatToken(entry.estimatedRefund, 18)} ${entry.estimatedRefundSymbol}`
                                : "—"}
                            </div>
                            <span className="hint">
                              {entry.estimatedRefund
                                ? `If liquidated at the current health factor, with a ${shareLabel}% refund share.`
                                : "Refund estimate is not available for this network yet."}
                            </span>
                          </div>
                          <div>
                            <span className="field-label">Market</span>
                            <div className="mono position-value">{shortAddress(entry.market, 6)}</div>
                            <span className="hint mono">
                              {entry.debtAsset ? `${shortAddress(entry.debtAsset, 4)} debt` : "Market address"}
                            </span>
                          </div>
                          <div>
                            <span className="field-label">Registered</span>
                            <div className="position-value">{formatDate(entry.createdAt)}</div>
                            <span className="hint">2.00 is the safe line. Below 1.00 is liquidatable.</span>
                          </div>
                        </div>
                        {entry.healthNote && <p className="hint hint-block">{entry.healthNote}</p>}
                      </article>
                    );
                  })}
                </section>

                {/* Refund history */}
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <h2>Your refund history</h2>
                      <p className="muted">Cashback sent to this wallet, newest first.</p>
                    </div>
                    <span className="tag">
                      {history.length} {history.length === 1 ? "refund" : "refunds"}
                    </span>
                  </div>
                  {history.length === 0 ? (
                    <div className="empty-inline">
                      <p>
                        No refunds yet. When one of your positions is liquidated by{" "}
                        {config?.projectName ?? "Kinder"}, the transaction and the amount show up here.
                      </p>
                    </div>
                  ) : (
                    <ul className="history-list">
                      {history.map((r) => (
                        <li key={`${r.txHash}:${r.logIndex}`} className="history-row">
                          <div>
                            <div className="history-amount mint">
                              +{formatToken(r.refund, r.debtDecimals)} {r.debtSymbol}
                            </div>
                            <div className="hint">
                              {formatDate(r.createdAt)} · profit {formatToken(r.profit, r.debtDecimals)} {r.debtSymbol}
                            </div>
                          </div>
                          {r.explorerUrl ? (
                            <a href={r.explorerUrl} target="_blank" rel="noreferrer" className="tx-link mono">
                              {shortAddress(r.txHash, 5)} ↗
                            </a>
                          ) : (
                            <span className="tx-local">
                              <span className="mono">{shortAddress(r.txHash, 5)}</span>
                              <span className="tag">Local test chain</span>
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              {/* Register form */}
              <div className="registry-col">
                <section className="panel panel-form">
                  <h2>Register a position</h2>
                  {supportedChain ? (
                    <p className="muted">
                      Wallet is on {supportedChain.name}. You will sign the consent text below.
                    </p>
                  ) : (
                    <p className="muted">Switch your wallet to a supported network to add a position.</p>
                  )}

                  {!supportedChain ? (
                    <div className="empty-inline">
                      <p>Registration is paused while your wallet is on the wrong network.</p>
                    </div>
                  ) : (
                    <form onSubmit={handleRegister} className="form">
                      <div className="form-row">
                        <label htmlFor="protocol">Protocol</label>
                        <select id="protocol" value={protocol} onChange={(e) => setProtocol(e.target.value as Protocol)}>
                          <option value="aave-v3">Aave v3</option>
                          <option value="morpho">Morpho</option>
                        </select>
                      </div>

                      <div className="form-row">
                        <label htmlFor="network">Network</label>
                        <select
                          id="network"
                          value={formChainId}
                          onChange={(e) => setFormChainId(e.target.value ? Number(e.target.value) : "")}
                        >
                          {visibleChains.map((c) => (
                            <option key={c.chainId} value={c.chainId}>
                              {c.name}
                              {config?.deployments[String(c.chainId)]
                                ? " (Kinder live)"
                                : c.testnet
                                  ? " (testnet)"
                                  : " (monitor only)"}
                            </option>
                          ))}
                        </select>
                      </div>

                      {selectedChain?.local && selectedDeployment?.market && (
                        <button type="button" className="btn btn-ghost btn-sm fill-btn" onClick={fillLocalMarket}>
                          Fill the local test market
                        </button>
                      )}
                      {selectedChain && !selectedChain.local && protocol === "aave-v3" && config?.networks?.[String(selectedChain.chainId)]?.aaveV3Pool && (
                        <button type="button" className="btn btn-ghost btn-sm fill-btn" onClick={fillAavePool}>
                          Fill the {selectedChain.name} Aave v3 Pool address
                        </button>
                      )}

                      <div className="form-row">
                        <label htmlFor="market">
                          Market address <span className="req">*</span>
                        </label>
                        <input
                          id="market"
                          className="mono"
                          placeholder="0x..."
                          autoComplete="off"
                          spellCheck={false}
                          value={market}
                          onChange={(e) => setMarket(e.target.value)}
                        />
                        <span className="hint">
                          {protocol === "morpho"
                            ? "The Morpho Blue contract address."
                            : "The Aave v3 Pool address for this market."}
                        </span>
                      </div>

                      <div className="form-row">
                        <label htmlFor="collateral">
                          Collateral asset <span className="req">*</span>
                        </label>
                        <input
                          id="collateral"
                          className="mono"
                          placeholder="0x..."
                          autoComplete="off"
                          spellCheck={false}
                          value={collateralAsset}
                          onChange={(e) => setCollateralAsset(e.target.value)}
                        />
                      </div>

                      <div className="form-row">
                        <label htmlFor="debt">
                          Debt asset <span className="req">*</span>
                        </label>
                        <input
                          id="debt"
                          className="mono"
                          placeholder="0x..."
                          autoComplete="off"
                          spellCheck={false}
                          value={debtAsset}
                          onChange={(e) => setDebtAsset(e.target.value)}
                        />
                      </div>

                      {protocol === "morpho" && (
                        <div className="form-row">
                          <label htmlFor="marketId">
                            Morpho market id <span className="req">*</span>
                          </label>
                          <input
                            id="marketId"
                            className="mono"
                            placeholder="0x... (32 bytes)"
                            autoComplete="off"
                            spellCheck={false}
                            value={marketId}
                            onChange={(e) => setMarketId(e.target.value)}
                          />
                        </div>
                      )}

                      <div className="form-row">
                        <span className="label">Consent text</span>
                        <pre className="consent-box" aria-label="Consent text you will sign">
{consentPreview || "Connect a wallet to see the exact consent text."}
                        </pre>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={consentChecked}
                            onChange={(e) => setConsentChecked(e.target.checked)}
                          />
                          <span>I read this consent text and I agree to it.</span>
                        </label>
                      </div>

                      {formError && (
                        <p className="form-error" role="alert">
                          {formError}
                        </p>
                      )}
                      {formOk && (
                        <p className="form-ok" role="status">
                          {formOk}
                        </p>
                      )}

                      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
                        {submitting ? "Waiting for signature..." : "Sign consent and register"}
                      </button>
                      <p className="hint">No transaction, no gas. You only sign a message.</p>
                    </form>
                  )}
                </section>

                <section className="panel panel-info">
                  <h2>What happens next</h2>
                  <ol className="info-steps">
                    <li>The bot checks your health factor and posts a heartbeat. Above 1.00 means nothing happens.</li>
                    <li>
                      Below 1.00, the bot liquidates through Aave v3 with a flash loan, swaps the seized collateral on Uniswap v3 with a minimum output, and repays the loan in the same transaction.
                    </li>
                    <li>
                      If the swap price slips past the limit, the whole transaction reverts and no loan is taken. Otherwise {shareLabel}% of the profit lands in your wallet.
                    </li>
                  </ol>
                  <p className="hint">
                    Test stage: contracts are not audited and this registry is a local store. Use test
                    funds only.
                  </p>
                </section>
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div className="brand">
            <Logo size={26} />
            <span>{config?.projectName ?? "Kinder"}</span>
          </div>
          <p className="muted">Friendly liquidation with cashback. Not audited, test funds only.</p>
          <div className="footer-links">
            <Link href="/">Home</Link>
            <Link href="/demo">See the flow</Link>
            <Link href="/#receipts">Receipts</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
