import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { getSessionFromRequest } from "@/server/auth";
import { extractSafeErrorFields, log } from "@/server/log";
import { getPrimarySyncStatus } from "@/tms/sync";

export const dynamic = "force-dynamic";

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function GET(request: NextRequest) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return errorJson(401, "UNAUTHORIZED", "Authentication required");
  }

  try {
    const db = getDb();
    const status = await getPrimarySyncStatus(db);
    return NextResponse.json(
      {
        nextPage: status.nextPage,
        lastCompletedAt: status.lastCompletedAt,
        lastError: status.lastError,
      },
      { status: 200 },
    );
  } catch (err) {
    log.error("sync_status_failed", {
      ok: false,
      ...extractSafeErrorFields(err),
    });
    return errorJson(500, "INTERNAL_ERROR", "Failed to read sync status");
  }
}
