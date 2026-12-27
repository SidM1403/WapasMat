import { QueueClient } from "@/components/queue-client";
import { getDb } from "@/db/client";
import { getQueueFilterOptions } from "@/server/console-queries";

export const dynamic = "force-dynamic";

export default async function QueuePage() {
  const db = getDb();
  const options = await getQueueFilterOptions(db);

  return <QueueClient brands={options.brands} cities={options.cities} />;
}
