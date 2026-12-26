export type LogLevel = "info" | "warn" | "error";

/**
 * Strict allow-list of safe operational fields (no bodies, names, phones, addresses, payloads, or keys).
 */
export const ALLOWED_LOG_FIELDS = [
  "requestId",
  "tenantId",
  "shipmentId",
  "ndrEventId",
  "conversationId",
  "operationId",
  "awb",
  "ndrId",
  "opType",
  "opClass",
  "state",
  "mode",
  "outcome",
  "status",
  "httpStatus",
  "ms",
  "attempts",
  "page",
  "count",
  "code",
  "ok",
  "reason",
  "source",
  "model",
  "inputTokens",
  "outputTokens",
  "errorCode",
] as const;

export type AllowedLogField = (typeof ALLOWED_LOG_FIELDS)[number];
const ALLOWED_FIELD_SET = new Set<string>(ALLOWED_LOG_FIELDS);

export type LogFields = Partial<Record<AllowedLogField, string | number | boolean | null | undefined>>;

export function pickAllowedLogFields(
  fields?: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  if (!fields) return {};
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED_FIELD_SET.has(key)) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      safe[key] = value;
    }
  }
  return safe;
}

export function formatLogEntry(
  level: LogLevel,
  event: string,
  fields?: Record<string, unknown>,
): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...pickAllowedLogFields(fields),
  });
}

function writeLog(level: LogLevel, event: string, fields?: Record<string, unknown>): void {
  const line = formatLogEntry(level, event, fields);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export const log = {
  info: (event: string, fields?: LogFields) => writeLog("info", event, fields),
  warn: (event: string, fields?: LogFields) => writeLog("warn", event, fields),
  error: (event: string, fields?: LogFields) => writeLog("error", event, fields),
};
