import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { getChatViewByToken } from "@/server/console-queries";
import { apiError, mapRouteError } from "@/server/http-helpers";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  if (!token || token.length < 16) {
    return apiError(404, "NOT_FOUND", "Chat link not found");
  }

  try {
    const db = getDb();
    const after = request.nextUrl.searchParams.get("after") || undefined;
    const view = await getChatViewByToken(db, token, after);
    return NextResponse.json(view, { status: 200 });
  } catch (err) {
    return mapRouteError("chat_get_failed", err);
  }
}
