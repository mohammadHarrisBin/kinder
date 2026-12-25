import { NextRequest, NextResponse } from "next/server";
import { checkBotAuth } from "@/lib/botauth";
import { recordHeartbeat } from "@/lib/store";

export const dynamic = "force-dynamic";

// Bot only: records a heartbeat so the owner can see that the bot is alive.
export async function POST(req: NextRequest) {
  const auth = checkBotAuth(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    // Empty body is fine: a plain heartbeat.
  }
  const heartbeat = recordHeartbeat({
    botName: typeof body.botName === "string" ? body.botName : "kinder-bot",
    chainId: Number.isInteger(body.chainId) ? Number(body.chainId) : null,
    status: typeof body.status === "string" ? body.status : "alive",
    detail: typeof body.detail === "string" ? body.detail : "",
  });
  return NextResponse.json({ ok: true, heartbeat });
}
