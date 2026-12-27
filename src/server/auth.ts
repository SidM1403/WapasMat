import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { getEnv } from "./env";

export const SESSION_COOKIE_NAME = "wapasmat_session";
const DEFAULT_SESSION_TTL_SEC = 60 * 60 * 24 * 7;

export interface AgentSession {
  agentId: string;
  email: string;
  exp: number;
}

function signPayload(encodedPayload: string, sessionSecret: string): string {
  return createHmac("sha256", sessionSecret).update(encodedPayload).digest("base64url");
}

export function createSessionToken(
  input: { agentId: string; email: string },
  sessionSecret: string,
  now: Date = new Date(),
  ttlSec: number = DEFAULT_SESSION_TTL_SEC,
): string {
  const payload: AgentSession = {
    agentId: input.agentId,
    email: input.email,
    exp: Math.floor(now.getTime() / 1000) + ttlSec,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signPayload(encoded, sessionSecret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined | null,
  sessionSecret: string,
  now: Date = new Date(),
): AgentSession | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = signPayload(encoded, sessionSecret);
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<AgentSession>;
    if (
      typeof parsed.agentId !== "string" ||
      typeof parsed.email !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (parsed.exp <= Math.floor(now.getTime() / 1000)) {
      return null;
    }
    return { agentId: parsed.agentId, email: parsed.email, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function getSessionFromRequest(
  request: NextRequest,
  sessionSecret: string = getEnv().SESSION_SECRET,
  now: Date = new Date(),
): AgentSession | null {
  const cookieVal = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(cookieVal, sessionSecret, now);
}

/**
 * Checks Origin (or Referer when Origin is absent) on state-changing requests per Section 10.
 */
export function isOriginAllowed(request: NextRequest, appUrl: string = getEnv().APP_URL): boolean {
  const origin = request.headers.get("origin");
  const allowedOrigins = new Set<string>();

  try {
    allowedOrigins.add(new URL(appUrl).origin);
  } catch {
    // ignore malformed APP_URL
  }
  allowedOrigins.add(request.nextUrl.origin);

  const host = request.headers.get("host");
  if (host) {
    allowedOrigins.add(`https://${host}`);
    allowedOrigins.add(`http://${host}`);
  }

  if (origin) {
    return allowedOrigins.has(origin);
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return allowedOrigins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  return fetchSite !== "cross-site";
}

export function isBearerSecretValid(providedAuth: string | null, expectedSecret: string): boolean {
  if (!providedAuth || !expectedSecret) return false;
  const match = /^Bearer\s+(.+)$/i.exec(providedAuth.trim());
  if (!match?.[1]) return false;
  const provided = Buffer.from(match[1].trim(), "utf8");
  const expected = Buffer.from(expectedSecret, "utf8");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
