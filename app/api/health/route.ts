import { NextResponse } from "next/server";
import { latestHeartbeat, listActiveRegistry, listReceipts } from "@/lib/store";
import { waitlistStore } from "@/lib/waitlist";

export const dynamic = "force-dynamic";

// A heartbeat older than two minutes means the bot is not running.
const BOT_ALIVE_WINDOW_MS = 120_000;

// Health check for the host, Docker, or a free uptime checker.
// 200 when the site and the SQLite database work; 503 when the database cannot
// be read. Bot liveness is reported in `bot.alive` (see docs/UPTIME.md).
export async function GET() {
  const now = Date.now();
  try {
    const active = listActiveRegistry();
    const receipts = listReceipts();
    const heartbeat = latestHeartbeat();
    const seenAt = heartbeat ? Date.parse(heartbeat.createdAt) : NaN;
    const ageMs = Number.isFinite(seenAt) ? Math.max(0, now - seenAt) : null;
    const status = heartbeat?.status ?? "unknown";
    const alive = Boolean(
      heartbeat &&
        ageMs !== null &&
        ageMs <= BOT_ALIVE_WINDOW_MS &&
        status !== "error" &&
        status !== "paused",
    );
    return NextResponse.json({
      ok: true,
      status: "ok",
      time: new Date(now).toISOString(),
      database: "ok",
      waitlistStore: waitlistStore(),
      positionsWatched: active.length,
      liquidationsDone: receipts.length,
      bot: {
        alive,
        status,
        detail: heartbeat?.detail ?? "",
        lastSeenAt: heartbeat?.createdAt ?? null,
        ageSeconds: ageMs !== null ? Math.round(ageMs / 1000) : null,
        dryRun: /\bdryRun=true\b/.test(heartbeat?.detail ?? ""),
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        status: "error",
        time: new Date(now).toISOString(),
        database: "error",
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  }
}
