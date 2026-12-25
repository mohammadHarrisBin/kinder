import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "ethers";
import { checkBotAuth } from "@/lib/botauth";
import { loadChainConfigs } from "@/lib/config";
import { addReceipt, computeStats, listReceipts, listReceiptsForWallet } from "@/lib/store";
import type { Receipt } from "@/lib/types";

export const dynamic = "force-dynamic";

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function uint(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  return value;
}

// Public read: receipts feed and stats for the landing page.
export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet");
  const all = listReceipts();
  const receipts = wallet && isAddress(wallet) ? listReceiptsForWallet(wallet) : all;
  return NextResponse.json({ receipts, stats: computeStats(all) });
}

// Bot only: write a refund receipt. Nobody can fake a refund without the bot secret.
export async function POST(req: NextRequest) {
  const auth = checkBotAuth(req);
  if (!auth.ok) return bad(auth.error, auth.status);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }

  const chainId = Number(body.chainId);
  const chain = loadChainConfigs()[String(chainId)];
  if (!chain) return bad("Unsupported network");

  if (typeof body.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(body.txHash)) return bad("Invalid txHash");
  const logIndex = Number(body.logIndex);
  const blockNumber = Number(body.blockNumber);
  if (!Number.isInteger(logIndex) || logIndex < 0) return bad("Invalid logIndex");
  if (!Number.isInteger(blockNumber) || blockNumber < 0) return bad("Invalid blockNumber");

  for (const field of ["borrower", "keeper", "market", "debtAsset", "collateralAsset"]) {
    if (typeof body[field] !== "string" || !isAddress(body[field] as string)) return bad(`Invalid ${field}`);
  }

  const amounts: Record<string, string> = {};
  for (const field of ["debtRepaid", "collateralSeized", "profit", "refund", "ownerFee"]) {
    const value = uint(body[field]);
    if (value === null) return bad(`Invalid ${field}`);
    amounts[field] = value;
  }

  const receipt: Receipt = {
    txHash: body.txHash,
    logIndex,
    chainId,
    blockNumber,
    borrower: body.borrower as string,
    keeper: body.keeper as string,
    protocol: typeof body.protocol === "string" ? body.protocol : "aave-v3",
    market: body.market as string,
    debtAsset: body.debtAsset as string,
    debtSymbol: typeof body.debtSymbol === "string" ? body.debtSymbol.slice(0, 12) : "TOKEN",
    debtDecimals: Number.isInteger(body.debtDecimals) ? Number(body.debtDecimals) : 18,
    collateralAsset: body.collateralAsset as string,
    collateralSymbol: typeof body.collateralSymbol === "string" ? body.collateralSymbol.slice(0, 12) : "TOKEN",
    debtRepaid: amounts.debtRepaid,
    collateralSeized: amounts.collateralSeized,
    profit: amounts.profit,
    refund: amounts.refund,
    ownerFee: amounts.ownerFee,
    explorerUrl: chain.explorerUrl ? `${chain.explorerUrl}/tx/${body.txHash}` : null,
    createdAt: new Date().toISOString(),
  };

  const result = addReceipt(receipt);
  return NextResponse.json({ receipt: result.receipt, added: result.added }, { status: result.added ? 201 : 200 });
}
