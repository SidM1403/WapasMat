import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { startBatchOutreach } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

const batchSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(25),
});

export async function POST(request: NextRequest) {
  const auth = requireSession(request, true);
  if ("response" in auth) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsed = batchSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "ids must contain 1 to 25 shipment UUIDs");
  }

  try {
    const db = getDb();
    const result = await startBatchOutreach({ db }, parsed.data.ids);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return mapRouteError("batch_outreach_failed", err);
  }
}
