import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { startOutreachForShipment } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

const idSchema = z.string().uuid();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = requireSession(request, true);
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return apiError(400, "BAD_REQUEST", "Invalid shipment id");
  }

  try {
    const db = getDb();
    const result = await startOutreachForShipment({ db }, id, "agent");
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return mapRouteError("shipment_outreach_failed", err);
  }
}
