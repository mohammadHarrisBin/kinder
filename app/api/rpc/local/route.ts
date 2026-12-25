import { NextRequest, NextResponse } from "next/server";
import { loadChainConfigs, rpcUrlFor } from "@/lib/config";

export const dynamic = "force-dynamic";

// Dev-only JSON-RPC proxy for the local Hardhat chain, so the browser can send
// transactions to it without CORS problems. Disabled in production builds.
export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Local RPC proxy is disabled in production" }, { status: 404 });
  }
  const chain = Object.values(loadChainConfigs()).find((c) => c.local);
  const target = chain ? rpcUrlFor(chain) : "";
  if (!target) {
    return NextResponse.json({ error: "No local RPC URL configured" }, { status: 503 });
  }
  try {
    const body = await req.text();
    const upstream = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      cache: "no-store",
    });
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "content-type": "application/json" },
    });
  } catch {
    return NextResponse.json({ error: "Local chain is not running" }, { status: 502 });
  }
}
