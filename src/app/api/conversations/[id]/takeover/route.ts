import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { takeoverConversation } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

const idSchema = z.string().uuid();
const bodySchema = z.object({ version: z.number().int().min(0) });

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

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "version is required");
  }

  try {
    const db = getDb();
    const res = await takeoverConversation(
      { db },
      { conversationId: id, agentId: auth.session.agentId, version: parsed.data.version },
    );
    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    return mapRouteError("conversation_takeover_failed", err);
  }
}
