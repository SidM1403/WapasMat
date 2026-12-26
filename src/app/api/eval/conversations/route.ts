import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getEnv } from "@/server/env";
import { log } from "@/server/log";
import { NotFoundError, startOrReuseEvalConversation, UpstreamTmsError } from "@/server/orchestrator";
import { checkIpRateLimit, extractClientIp } from "@/server/rate-limit-ip";
import { HttpTmsClient } from "@/tms/client";

export const dynamic = "force-dynamic";

const startEvalSchema = z.object({
  awb: z.string().trim().min(1).max(64),
  tms_api_key: z.string().trim().min(1).max(256),
});

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  let evalEnabled = false;
  try {
    evalEnabled = getEnv().EVAL_HOOKS_ENABLED;
  } catch {
    return errorJson(500, "CONFIG_ERROR", "Server environment not configured");
  }

  if (!evalEnabled) {
    return errorJson(404, "NOT_FOUND", "Not found");
  }

  const ip = extractClientIp(request.headers);
  const limit = checkIpRateLimit(ip, 60);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many requests" } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorJson(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsed = startEvalSchema.safeParse(body);
  if (!parsed.success) {
    return errorJson(400, "BAD_REQUEST", "Invalid awb or tms_api_key");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const result = await startOrReuseEvalConversation(
      { db, tms },
      { awb: parsed.data.awb, tmsApiKey: parsed.data.tms_api_key },
    );
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof NotFoundError) {
      return errorJson(404, "NOT_FOUND", err.message);
    }
    if (err instanceof UpstreamTmsError) {
      return errorJson(err.status, err.status === 401 ? "UNAUTHORIZED" : "BAD_GATEWAY", err.message);
    }
    log.error("eval_start_failed", {
      awb: parsed.data.awb,
      errorCode: err instanceof Error ? err.name : "EVAL_START_ERROR",
    });
    return errorJson(500, "INTERNAL_ERROR", "Failed to start conversation");
  }
}
