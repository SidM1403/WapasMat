import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { createDemoNdrAndStartOutreach } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";
import { HttpTmsClient } from "@/tms/client";

const demoNdrSchema = z.object({
  reason_code: z.enum([
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "FUTURE_DELIVERY_REQUESTED",
    "CUSTOMER_REFUSED",
    "COD_NOT_READY",
  ]),
  language: z.enum(["en", "hinglish", "hi", "ta"]).default("hinglish"),
  customer_name: z.string().trim().min(1).max(120).default("Aarav Demo"),
  simulate_lost_response: z.boolean().optional().default(false),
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

  const parsed = demoNdrSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "Invalid demo NDR fields");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const result = await createDemoNdrAndStartOutreach({ db, tms }, parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return mapRouteError("demo_ndr_failed", err);
  }
}
