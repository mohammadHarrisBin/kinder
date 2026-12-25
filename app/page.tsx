import Landing from "@/components/Landing";
import { getPublicConfig } from "@/lib/config";
import { computeStats, listReceipts, waitlistCount } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const config = getPublicConfig();
  const receipts = listReceipts();
  const stats = computeStats(receipts);
  // A waitlist storage problem must not take the landing page down.
  const count = await waitlistCount().catch((err) => {
    console.error("[home] waitlist count failed:", err instanceof Error ? err.message : String(err));
    return 0;
  });
  return (
    <Landing
      config={config}
      initialReceipts={receipts}
      initialStats={stats}
      initialWaitlistCount={count}
    />
  );
}
