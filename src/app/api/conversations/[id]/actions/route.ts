import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { executeAgentAction } from "@/server/console-actions";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";
import { HttpTmsClient } from "@/tms/client";

export const maxDuration = 120;

const idSchema = z.string().uuid();
const actionBodySchema = z.object({
  type: z.enum(["reattempt", "address", "payment_mode", "rto"]),
  params: z.record(z.string(), z.unknown()),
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

  const parsed = actionBodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "type, params, and version are required");
  }

  try {
    const db = getDb();
    const tms = new HttpTmsClient({ db });
    const res = await executeAgentAction(
      { db, tms },
      {
        conversationId: id,
        type: parsed.data.type,
        params: parsed.data.params,
        version: parsed.data.version,
      },
    );
    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    return mapRouteError("agent_action_failed", err);
  }
}
