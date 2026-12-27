import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { getSessionFromRequest, isOriginAllowed } from "@/server/auth";
import { extractSafeErrorFields, log } from "@/server/log";
import { HttpTmsClient } from "@/tms/client";
import { ensurePrimaryTenant, getPrimarySyncStatus, syncNdrPages } from "@/tms/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return errorJson(401, "UNAUTHORIZED", "Authentication required");
  }
  if (!isOriginAllowed(request)) {
    return errorJson(403, "FORBIDDEN", "Origin check failed");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const tenant = await ensurePrimaryTenant(db);
    if (!tenant) {
      return errorJson(400, "BAD_REQUEST", "Primary TMS tenant not configured");
    }

    const res = await syncNdrPages(
      { db, tms },
      tenant,
      { maxPages: 3, deadlineMs: Date.now() + 25_000, forceStartFromPage1: true },
    );
    const statusRow = await getPrimarySyncStatus(db);

    return NextResponse.json(
      {
        status: res.lastError ? "error" : res.completedCycle ? "completed" : "syncing",
        nextPage: statusRow.nextPage,
        lastCompletedAt: statusRow.lastCompletedAt,
        lastError: statusRow.lastError,
      },
      { status: 200 },
    );
  } catch (err) {
    log.error("sync_start_failed", {
      ok: false,
      ...extractSafeErrorFields(err),
    });
    return errorJson(502, "BAD_GATEWAY", "Sync failed");
  }
}
