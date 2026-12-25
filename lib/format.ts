import { formatUnits } from "ethers";

export function shortAddress(address: string, size = 4): string {
  if (!address) return "";
  if (address.length <= 2 + size * 2) return address;
  return `${address.slice(0, 2 + size)}...${address.slice(-size)}`;
}

export function formatToken(wei: string | null | undefined, decimals = 18, digits = 2): string {
  if (wei === null || wei === undefined) return "0";
  try {
    const raw = Number(formatUnits(BigInt(wei), decimals));
    return raw.toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  } catch {
    return "0";
  }
}

export function formatHealthFactor(hf: string | null | undefined): string {
  if (!hf) return "-";
  try {
    const value = Number(formatUnits(BigInt(hf), 18));
    if (!Number.isFinite(value) || value > 1e9) return "∞";
    return value.toFixed(2);
  } catch {
    return "-";
  }
}

export function healthState(hf: string | null | undefined): "safe" | "warn" | "danger" | "none" {
  if (!hf) return "none";
  try {
    const value = BigInt(hf);
    const one = 10n ** 18n;
    if (value < one) return "danger";
    if (value < (one * 12n) / 10n) return "warn";
    return "safe";
  } catch {
    return "none";
  }
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }) + " UTC";
}
