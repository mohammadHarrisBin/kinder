export const CONSENT_VERSION = "kinder-registry-v1";

export function protocolLabel(protocol) {
  return protocol === "morpho" ? "Morpho" : "Aave v3";
}

function sharePercent(bps) {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2);
}

// Must match lib/consent.ts on the site. The demo uses this to sign the consent.
export function consentMessage(projectName, f) {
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

export function removalMessage(projectName, wallet, id) {
  return [
    `${projectName} registry removal (${CONSENT_VERSION})`,
    "",
    `I ask ${projectName} to stop watching this position.`,
    "",
    `Position id: ${id}`,
    `Wallet: ${wallet}`,
  ].join("\n");
}
