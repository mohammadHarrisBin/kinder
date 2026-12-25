import { NextRequest, NextResponse } from "next/server";
import { checkBotAuth } from "@/lib/botauth";
import { botStats } from "@/lib/store";

export const dynamic = "force-dynamic";

// Bot only: stats, registry count, waitlist count and the latest heartbeat.
export async function GET(req: NextRequest) {
  const auth = checkBotAuth(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json(await botStats());
}
