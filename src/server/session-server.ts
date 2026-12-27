import { cookies } from "next/headers";
import { getEnv } from "./env";
import { type AgentSession, SESSION_COOKIE_NAME, verifySessionToken } from "./auth";

/**
 * Reads and validates the signed agent session cookie inside Next.js Server Components.
 */
export async function getServerSession(): Promise<AgentSession | null> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(raw, getEnv().SESSION_SECRET);
}
