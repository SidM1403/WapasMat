import { notFound } from "next/navigation";
import { z } from "zod";
import { ShipmentDetailClient } from "@/components/shipment-detail-client";
import { getDb } from "@/db/client";
import { getShipmentDetail } from "@/server/console-queries";

export const dynamic = "force-dynamic";

export default async function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    notFound();
  }

  let initial: Awaited<ReturnType<typeof getShipmentDetail>>;
  try {
    const db = getDb();
    initial = await getShipmentDetail(db, id);
  } catch {
    notFound();
  }

  return <ShipmentDetailClient initial={initial} />;
}
