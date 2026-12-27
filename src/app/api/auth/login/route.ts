import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { agents } from "@/db/schema";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/server/auth";
import { getEnv } from "@/server/env";
import { apiError, mapRouteError } from "@/server/http-helpers";
import { checkIpRateLimit, extractClientIp } from "@/server/rate-limit-ip";

const loginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
});

export async function POST(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rl = checkIpRateLimit(`login:${ip}`, 20);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many login attempts; wait a minute");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON body");
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "BAD_REQUEST", "Email and password are required");
  }

  try {
    const db = getDb();
    const [agent] = await db
      .select()
      .from(agents)
      .where(eq(agents.email, parsed.data.email.trim().toLowerCase()))
      .limit(1);

    if (!agent || !(await bcrypt.compare(parsed.data.password, agent.passwordHash))) {
      return apiError(401, "UNAUTHORIZED", "Invalid email or password");
    }

    const env = getEnv();
    const token = createSessionToken({ agentId: agent.id, email: agent.email }, env.SESSION_SECRET);
    const resp = NextResponse.json(
      {
        agent: {
          id: agent.id,
          email: agent.email,
          name: agent.name,
        },
      },
      { status: 200 },
    );
    const isHttps =
      request.nextUrl.protocol === "https:" ||
      request.headers.get("x-forwarded-proto") === "https";
    resp.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return resp;
  } catch (err) {
    return mapRouteError("auth_login_failed", err);
  }
}
