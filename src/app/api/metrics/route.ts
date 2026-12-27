import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { mapRouteError, requireSession } from "@/server/http-helpers";
import { getConsoleMetrics } from "@/server/metrics";

export const dynamic = "force-dynamic";

function parseDateParam(raw: string | null): Date | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export async function GET(request: NextRequest) {
  const auth = requireSession(request);
  if ("response" in auth) return auth.response;

  try {
    const sp = request.nextUrl.searchParams;
    const from = parseDateParam(sp.get("from"));
    const to = parseDateParam(sp.get("to"));
    const brand = sp.get("brand") || null;

    const db = getDb();
    const metrics = await getConsoleMetrics(db, { from, to, brand });
    return NextResponse.json(metrics, { status: 200 });
  } catch (err) {
    return mapRouteError("metrics_get_failed", err);
  }
}
