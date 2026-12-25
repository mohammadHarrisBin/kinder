import Landing from "@/components/Landing";
import { getPublicConfig } from "@/lib/config";
import { computeStats, listReceipts, waitlistCount } from "@/lib/store";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const config = getPublicConfig();
  const receipts = listReceipts();
  const stats = computeStats(receipts);
  return (
    <Landing
      config={config}
      initialReceipts={receipts}
      initialStats={stats}
      initialWaitlistCount={waitlistCount()}
    />
  );
}
