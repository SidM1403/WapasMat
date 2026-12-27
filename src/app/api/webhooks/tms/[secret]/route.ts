import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { extractSafeErrorFields, log } from "@/server/log";
import { HttpTmsClient } from "@/tms/client";
import { handleTmsWebhook } from "@/tms/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ secret: string }> },
) {
  const { secret } = await context.params;
  if (!secret || secret.length < 8) {
    return errorJson(404, "NOT_FOUND", "Not found");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorJson(400, "BAD_REQUEST", "Invalid JSON body");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const res = await handleTmsWebhook({ db, tms }, { secret, payload: body });
    if (!res.found) {
      return errorJson(404, "NOT_FOUND", "Not found");
    }
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (err) {
    log.error("webhook_handler_failed", {
      ok: false,
      ...extractSafeErrorFields(err),
    });
    return errorJson(502, "BAD_GATEWAY", "Failed to process webhook");
  }
}
