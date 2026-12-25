import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAddress, isAddress, verifyMessage } from "ethers";
import { loadChainConfigs, loadOwnerConfig } from "@/lib/config";
import { CONSENT_VERSION, consentMessage, removalMessage } from "@/lib/consent";
import { withHealth } from "@/lib/health";
import {
  listActiveRegistry,
  listRegistryForWallet,
  removeRegistryEntry,
  saveRegistryEntry,
} from "@/lib/store";
import type { Protocol, RegistryEntry } from "@/lib/types";

export const dynamic = "force-dynamic";

const PROTOCOLS: Protocol[] = ["aave-v3", "morpho"];
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function cleanAddress(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === "") return required ? null : "";
  if (typeof value !== "string" || !isAddress(value)) return null;
  return getAddress(value);
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const wallet = params.get("wallet");
  const withHealthFlag = params.get("health") === "1";

  if (wallet) {
    if (!isAddress(wallet)) return bad("Invalid wallet address");
    const entries = listRegistryForWallet(getAddress(wallet));
    if (!withHealthFlag) return NextResponse.json(entries);
    const views = await Promise.all(entries.map((entry) => withHealth(entry)));
    return NextResponse.json(views);
  }

  // No wallet: list all active entries (used by the bot and the local demo).
  const entries = listActiveRegistry();
  if (!withHealthFlag) return NextResponse.json(entries);
  const views = await Promise.all(entries.map((entry) => withHealth(entry)));
  return NextResponse.json(views);
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }

  if (typeof body.wallet !== "string" || !isAddress(body.wallet)) return bad("Invalid wallet address");
  const wallet = getAddress(body.wallet);

  const chainId = Number(body.chainId);
  const chains = loadChainConfigs();
  const chain = chains[String(chainId)];
  if (!chain) return bad("Unsupported network");

  if (typeof body.protocol !== "string" || !PROTOCOLS.includes(body.protocol as Protocol)) {
    return bad("Unsupported protocol. Use aave-v3 or morpho.");
  }
  const protocol = body.protocol as Protocol;

  const market = cleanAddress(body.market, true);
  if (!market) return bad("Valid market address is required");
  const collateralAsset = cleanAddress(body.collateralAsset, false);
  const debtAsset = cleanAddress(body.debtAsset, false);
  if (collateralAsset === null || debtAsset === null) return bad("Invalid asset address");

  let marketId = "";
  if (body.marketId !== undefined && body.marketId !== null && body.marketId !== "") {
    if (typeof body.marketId !== "string" || !BYTES32.test(body.marketId)) {
      return bad("Market id must be a 32-byte hex value");
    }
    marketId = body.marketId.toLowerCase();
  }
  if (protocol === "morpho") {
    if (!marketId) return bad("Market id is required for Morpho");
    if (!collateralAsset || !debtAsset) return bad("Collateral and debt asset are required for Morpho");
  }

  if (typeof body.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
    return bad("Signed consent is required");
  }

  const owner = loadOwnerConfig();
  const text = consentMessage(owner.projectName, {
    wallet,
    chainId,
    chainName: chain.name,
    protocol,
    market,
    collateralAsset,
    debtAsset,
    marketId,
    refundShareBps: owner.refundShareBps,
  });

  let recovered: string;
  try {
    recovered = verifyMessage(text, body.signature);
  } catch {
    return bad("Signature could not be verified");
  }
  if (recovered.toLowerCase() !== wallet.toLowerCase()) {
    return bad("Signature does not match the wallet. Sign the consent text again.");
  }

  const id = crypto
    .createHash("sha256")
    .update([wallet, chainId, protocol, market, collateralAsset, debtAsset, marketId].join("|").toLowerCase())
    .digest("hex")
    .slice(0, 24);

  const now = new Date().toISOString();
  const entry: RegistryEntry = {
    id,
    wallet,
    chainId,
    protocol,
    market,
    collateralAsset,
    debtAsset,
    marketId,
    consentVersion: CONSENT_VERSION,
    consentText: text,
    signature: body.signature,
    active: true,
    createdAt: now,
    updatedAt: now,
  };

  const saved = saveRegistryEntry(entry);
  return NextResponse.json({ entry: saved }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }
  if (typeof body.id !== "string" || !body.id) return bad("Position id is required");
  if (typeof body.wallet !== "string" || !isAddress(body.wallet)) return bad("Invalid wallet address");
  if (typeof body.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
    return bad("Signed removal request is required");
  }
  const wallet = getAddress(body.wallet);
  const owner = loadOwnerConfig();
  const text = removalMessage(owner.projectName, wallet, body.id);

  let recovered: string;
  try {
    recovered = verifyMessage(text, body.signature);
  } catch {
    return bad("Signature could not be verified");
  }
  if (recovered.toLowerCase() !== wallet.toLowerCase()) {
    return bad("Signature does not match the wallet");
  }

  const removed = removeRegistryEntry(body.id, wallet);
  if (!removed) return bad("Position not found for this wallet", 404);
  return NextResponse.json({ ok: true });
}
