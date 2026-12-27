import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { isBearerSecretValid } from "@/server/auth";
import { getEnv } from "@/server/env";
import { extractSafeErrorFields, log } from "@/server/log";
import { runTick } from "@/server/tick";
import { HttpTmsClient } from "@/tms/client";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  const env = getEnv();
  if (!isBearerSecretValid(request.headers.get("authorization"), env.CRON_SECRET)) {
    return errorJson(401, "UNAUTHORIZED", "Invalid or missing bearer token");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const result = await runTick({ db, tms });
    return NextResponse.json(
      {
        reminders: result.reminders,
        escalations: result.escalations,
        reconciled: result.reconciled,
        pages: result.pages,
      },
      { status: 200 },
    );
  } catch (err) {
    log.error("internal_tick_failed", {
      ok: false,
      ...extractSafeErrorFields(err),
    });
    return errorJson(500, "INTERNAL_ERROR", "Tick execution failed");
  }
}
