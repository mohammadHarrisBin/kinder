import { NextResponse } from "next/server";
import { loadChainConfigs } from "@/lib/config";
import { latestHeartbeat, listActiveRegistry, listReceipts } from "@/lib/store";

export const dynamic = "force-dynamic";

// The bot posts a heartbeat on every pass. The default poll interval is 15 seconds,
// so a heartbeat older than two minutes means the bot is not running.
const BOT_ALIVE_WINDOW_MS = 120_000;

// Public read: is the bot alive, how many positions are watched, how many
// liquidations have been saved. No secrets, no wallet addresses.
export async function GET() {
  const chains = loadChainConfigs();
  const active = listActiveRegistry();
  const receipts = listReceipts();
  const heartbeat = latestHeartbeat();
  const now = Date.now();
  const seenAt = heartbeat ? Date.parse(heartbeat.createdAt) : NaN;
  const ageMs = Number.isFinite(seenAt) ? Math.max(0, now - seenAt) : null;
  const status = heartbeat?.status ?? "unknown";
  const alive = Boolean(
    heartbeat && ageMs !== null && ageMs <= BOT_ALIVE_WINDOW_MS && status !== "error" && status !== "paused",
  );
  const watchedChains = [
    ...new Set(active.map((e) => chains[String(e.chainId)]?.shortName ?? `Chain ${e.chainId}`)),
  ];

  return NextResponse.json({
    updatedAt: new Date(now).toISOString(),
    bot: {
      alive,
      status,
      detail: heartbeat?.detail ?? "",
      lastSeenAt: heartbeat?.createdAt ?? null,
      ageSeconds: ageMs !== null ? Math.round(ageMs / 1000) : null,
      dryRun: /\bdryRun=true\b/.test(heartbeat?.detail ?? ""),
    },
    positionsWatched: active.length,
    liquidationsDone: receipts.length,
    chainsWatched: watchedChains,
  });
}
