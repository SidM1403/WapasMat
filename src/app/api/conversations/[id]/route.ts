import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getConversationMessagesPoll } from "@/server/console-queries";
import { apiError, mapRouteError, requireSession } from "@/server/http-helpers";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = requireSession(request);
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return apiError(400, "BAD_REQUEST", "Invalid conversation id");
  }

  try {
    const db = getDb();
    const after = request.nextUrl.searchParams.get("after") || undefined;
    const data = await getConversationMessagesPoll(db, id, after);
    return NextResponse.json(data, { status: 200 });
  } catch (err) {
    return mapRouteError("conversation_poll_failed", err);
  }
}
