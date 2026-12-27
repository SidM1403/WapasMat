import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "@/server/auth";
import { requireSession } from "@/server/http-helpers";

export async function POST(request: NextRequest) {
  const auth = requireSession(request, true);
  if ("response" in auth) return auth.response;

  const resp = new NextResponse(null, { status: 204 });
  resp.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return resp;
}
