import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getEnv } from "@/server/env";
import { log } from "@/server/log";
import { LeaseBusyError, NotFoundError, processConversationTurn } from "@/server/orchestrator";
import { checkIpRateLimit, extractClientIp } from "@/server/rate-limit-ip";
import { HttpTmsClient } from "@/tms/client";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const paramsSchema = z.object({
  id: z.string().uuid(),
});

const messageBodySchema = z.object({
  text: z.string().min(1).max(1000),
});

function errorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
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

  const rawParams = await context.params;
  const parsedParams = paramsSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    return errorJson(400, "BAD_REQUEST", "Invalid conversation id");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorJson(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsedBody = messageBodySchema.safeParse(body);
  if (!parsedBody.success) {
    return errorJson(400, "BAD_REQUEST", "text must be 1 to 1000 characters");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const result = await processConversationTurn(
      { db, tms },
      { conversationId: parsedParams.data.id, text: parsedBody.data.text },
    );
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof NotFoundError) {
      return errorJson(404, "NOT_FOUND", err.message);
    }
    if (err instanceof LeaseBusyError) {
      return errorJson(409, "CONFLICT", err.message);
    }
    log.error("eval_message_failed", {
      conversationId: parsedParams.data.id,
      errorCode: err instanceof Error ? err.name : "EVAL_MESSAGE_ERROR",
    });
    return errorJson(502, "BAD_GATEWAY", "Failed to process message turn");
  }
}
