import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getChatViewByToken } from "@/server/console-queries";
import { apiError, mapRouteError } from "@/server/http-helpers";
import { processConversationTurn } from "@/server/orchestrator";
import { checkIpRateLimit, extractClientIp } from "@/server/rate-limit-ip";
import { HttpTmsClient } from "@/tms/client";

export const maxDuration = 120;

const chatMessageSchema = z.object({
  text: z.string().trim().min(1).max(1000),
  clientMsgId: z.string().trim().min(1).max(120).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  const ip = extractClientIp(request.headers);
  const rl = checkIpRateLimit(`chat:${ip}`, 60);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests; retry in a minute");
  }

  const { token } = await context.params;
  if (!token || token.length < 16) {
    return apiError(404, "NOT_FOUND", "Chat link not found");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsed = chatMessageSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "text must be 1 to 1000 characters");
  }

  try {
    const db = getDb();
    const view = await getChatViewByToken(db, token);
    if (view.state === "CLOSED") {
      return apiError(410, "GONE", "This conversation is closed");
    }

    const tms = new HttpTmsClient({ db });
    const result = await processConversationTurn(
      { db, tms },
      {
        conversationId: view.conversationId,
        text: parsed.data.text,
        clientMsgId: parsed.data.clientMsgId,
      },
    );

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return mapRouteError("chat_post_failed", err);
  }
}
