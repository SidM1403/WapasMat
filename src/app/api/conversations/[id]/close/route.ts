import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { closeConversationByAgent } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

const idSchema = z.string().uuid();
const closeBodySchema = z.object({
  reason: z.string().trim().min(1).max(200),
  version: z.number().int().min(0),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = requireSession(request, true);
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return apiError(400, "BAD_REQUEST", "Invalid conversation id");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsed = closeBodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "reason and version are required");
  }

  try {
    const db = getDb();
    const res = await closeConversationByAgent(
      { db },
      { conversationId: id, reason: parsed.data.reason, version: parsed.data.version },
    );
    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    return mapRouteError("conversation_close_failed", err);
  }
}
