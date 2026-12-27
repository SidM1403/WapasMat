import { OverviewClient } from "@/components/overview-client";
import { getDb } from "@/db/client";
import { getQueueFilterOptions } from "@/server/console-queries";
import { getConsoleMetrics } from "@/server/metrics";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const db = getDb();
  const [options, initial] = await Promise.all([
    getQueueFilterOptions(db),
    getConsoleMetrics(db),
  ]);

  return <OverviewClient brands={options.brands} initial={initial} />;
}
