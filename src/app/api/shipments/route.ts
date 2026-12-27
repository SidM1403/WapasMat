import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { getShipmentQueue } from "@/server/console-queries";
import { mapRouteError, requireSession } from "@/server/http-helpers";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = requireSession(request);
  if ("response" in auth) return auth.response;

  try {
    const sp = request.nextUrl.searchParams;
    const limitParam = sp.get("limit");
    const limit = limitParam ? Math.min(Math.max(1, Number(limitParam) || 25), 100) : 25;

    const db = getDb();
    const res = await getShipmentQueue(db, {
      state: sp.get("state") || undefined,
      reason: sp.get("reason") || undefined,
      brand: sp.get("brand") || undefined,
      city: sp.get("city") || undefined,
      lang: sp.get("lang") || undefined,
      needsHuman: sp.get("needsHuman") === "true",
      q: sp.get("q") || undefined,
      cursor: sp.get("cursor") || undefined,
      limit,
    });

    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    return mapRouteError("shipments_list_failed", err);
  }
}
