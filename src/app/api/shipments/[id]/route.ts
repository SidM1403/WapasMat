import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getShipmentDetail } from "@/server/console-queries";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";
import { HttpTmsClient } from "@/tms/client";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = requireSession(request);
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return apiError(400, "BAD_REQUEST", "Invalid shipment id");
  }

  try {
    const db = getDb();
    const refresh = request.nextUrl.searchParams.get("refresh") === "true";
    const tms = refresh ? new HttpTmsClient({ db }) : undefined;
    const detail = await getShipmentDetail(db, id, { refresh, tms });
    return NextResponse.json(detail, { status: 200 });
  } catch (err) {
    return mapRouteError("shipment_detail_failed", err);
  }
}
