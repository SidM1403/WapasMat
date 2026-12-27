import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest, isOriginAllowed, type AgentSession } from "./auth";
import {
  ActionValidationError,
  ConflictError,
  OptedOutError,
  PromiseBlockedError,
  VersionConflictError,
} from "./console-actions";
import { extractSafeErrorFields, log } from "./log";
import { LeaseBusyError, NotFoundError, UpstreamTmsError } from "./orchestrator";
import { TmsAuthError, TmsDefinitiveError, TmsError } from "@/tms/schemas";

export function apiError(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function requireSession(
  request: NextRequest,
  checkOrigin = false,
): { session: AgentSession } | { response: NextResponse } {
  const session = getSessionFromRequest(request);
  if (!session) {
    return { response: apiError(401, "UNAUTHORIZED", "Authentication required") };
  }
  if (checkOrigin && !isOriginAllowed(request)) {
    return { response: apiError(403, "FORBIDDEN", "Origin check failed") };
  }
  return { session };
}

export function mapRouteError(event: string, err: unknown): NextResponse {
  if (err instanceof NotFoundError) {
    return apiError(404, "NOT_FOUND", err.message);
  }
  if (err instanceof VersionConflictError) {
    return apiError(409, "VERSION_CONFLICT", err.message);
  }
  if (err instanceof ConflictError || err instanceof LeaseBusyError) {
    return apiError(409, "CONFLICT", err.message);
  }
  if (err instanceof OptedOutError) {
    return apiError(403, "OPTED_OUT", err.message);
  }
  if (err instanceof PromiseBlockedError) {
    return apiError(422, "PROMISE_WORD_BLOCKED", err.message);
  }
  if (err instanceof ActionValidationError) {
    return apiError(422, err.code, err.message);
  }
  if (err instanceof UpstreamTmsError) {
    return apiError(err.status, err.status === 401 ? "UNAUTHORIZED" : "BAD_GATEWAY", err.message);
  }
  if (err instanceof TmsAuthError) {
    return apiError(401, "UNAUTHORIZED", err.message);
  }
  if (err instanceof TmsDefinitiveError) {
    return apiError(err.status === 404 ? 404 : 422, err.code ?? "TMS_ERROR", err.message);
  }
  if (err instanceof TmsError) {
    return apiError(502, "BAD_GATEWAY", "TMS error");
  }

  log.error(event, { ok: false, ...extractSafeErrorFields(err) });
  return apiError(500, "INTERNAL_ERROR", "Request failed");
}
