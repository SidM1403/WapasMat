import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { sendAgentMessage } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

const idSchema = z.string().uuid();
const bodySchema = z.object({
  text: z.string().trim().min(1).max(1000),
  clientMsgId: z.string().trim().min(1).max(120).optional(),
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

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "text must be 1 to 1000 characters");
  }

  try {
    const db = getDb();
    const res = await sendAgentMessage(
      { db },
      {
        conversationId: id,
        text: parsed.data.text,
        clientMsgId: parsed.data.clientMsgId,
      },
    );
    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    return mapRouteError("agent_message_failed", err);
  }
}
