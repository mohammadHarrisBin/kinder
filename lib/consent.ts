import type { Protocol } from "./types";

export const CONSENT_VERSION = "kinder-registry-v1";

export function protocolLabel(protocol: Protocol): string {
  return protocol === "morpho" ? "Morpho" : "Aave v3";
}

export interface ConsentFields {
  wallet: string;
  chainId: number;
  chainName: string;
  protocol: Protocol;
  market: string;
  collateralAsset: string;
  debtAsset: string;
  marketId: string;
  refundShareBps: number;
}

function sharePercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2);
}

/** The exact text the borrower signs before a position is added to the registry. */
export function consentMessage(projectName: string, f: ConsentFields): string {
  return [
    `${projectName} registry consent (${CONSENT_VERSION})`,
    "",
    `I ask ${projectName} to watch this lending position and claim cashback for it.`,
    "",
    `Wallet: ${f.wallet}`,
    `Network: ${f.chainName} (${f.chainId})`,
    `Protocol: ${protocolLabel(f.protocol)}`,
    `Market: ${f.market || "(none)"}`,
    `Collateral asset: ${f.collateralAsset || "(none)"}`,
    `Debt asset: ${f.debtAsset || "(none)"}`,
    `Market id: ${f.marketId || "(none)"}`,
    "",
    `Only this position gets cashback. ${projectName} may liquidate it when it is unhealthy.`,
    `${projectName} refunds ${sharePercent(f.refundShareBps)}% of its liquidation profit to my wallet.`,
    "I can remove this position at any time.",
  ].join("\n");
}

export function removalMessage(projectName: string, wallet: string, id: string): string {
  return [
    `${projectName} registry removal (${CONSENT_VERSION})`,
    "",
    `I ask ${projectName} to stop watching this position.`,
    "",
    `Position id: ${id}`,
    `Wallet: ${wallet}`,
  ].join("\n");
}

export const WAITLIST_CONSENT_VERSION = "kinder-waitlist-v1";

/** Consent text shown next to the waitlist checkbox. */
export function waitlistConsentText(projectName: string): string {
  return (
    `I ask ${projectName} to contact me about early access and updates. ` +
    `${projectName} stores this email or wallet address only for the waitlist. ` +
    "I can ask for it to be removed at any time."
  );
}
