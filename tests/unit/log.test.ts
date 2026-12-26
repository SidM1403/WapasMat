import { describe, expect, it } from "vitest";
import { extractSafeErrorFields, formatLogEntry, pickAllowedLogFields } from "@/server/log";

describe("structured logger allow-list", () => {
  it("keeps allow-listed operational fields and drops PII/unknown fields", () => {
    const picked = pickAllowedLogFields({
      tenantId: "t-123",
      conversationId: "c-456",
      state: "CONFIRMING",
      status: 200,
      ms: 42,
      ok: true,
      body: "Flat 42, Secret Street",
      name: "Asha",
      phone: "9876543210",
      address: "108 Civil Lines",
      apiKey: "sk-secret",
      payload: { date: "2026-12-28" },
      text: "haan sahi hai",
      arbitraryExtra: "drop-me",
    });

    expect(picked).toEqual({
      tenantId: "t-123",
      conversationId: "c-456",
      state: "CONFIRMING",
      status: 200,
      ms: 42,
      ok: true,
    });
    expect("body" in picked).toBe(false);
    expect("name" in picked).toBe(false);
    expect("phone" in picked).toBe(false);
    expect("address" in picked).toBe(false);
    expect("apiKey" in picked).toBe(false);
    expect("payload" in picked).toBe(false);
    expect("text" in picked).toBe(false);
    expect("arbitraryExtra" in picked).toBe(false);
  });

  it("formats JSON log lines without leaking dropped fields", () => {
    const line = formatLogEntry("info", "turn_processed", {
      conversationId: "conv-1",
      ms: 12,
      body: "NEVER_APPEAR_BODY",
      phone: "9988776655",
      apiKey: "SECRET_API_KEY",
    });

    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed.level).toBe("info");
    expect(parsed.event).toBe("turn_processed");
    expect(parsed.conversationId).toBe("conv-1");
    expect(parsed.ms).toBe(12);
    expect(line).not.toContain("NEVER_APPEAR_BODY");
    expect(line).not.toContain("9988776655");
    expect(line).not.toContain("SECRET_API_KEY");
  });

  it("extracts safe error/cause types without leaking messages, queries, or params", () => {
    const inner = new TypeError("Secret phone 9876543210 in message");
    (inner as Error & { code?: string }).code = "ERR_INVALID_ARG_TYPE";
    const outer = Object.assign(new Error("Failed query: select * from secret"), {
      name: "DrizzleQueryError",
      query: "update conversations set body = 'secret'",
      params: ["9876543210"],
      cause: inner,
    });

    const fields = extractSafeErrorFields(outer);
    expect(fields).toEqual({
      errorCode: "DrizzleQueryError",
      causeType: "TypeError",
      causeCode: "ERR_INVALID_ARG_TYPE",
    });

    const line = formatLogEntry("error", "eval_start_failed", fields);
    expect(line).not.toContain("9876543210");
    expect(line).not.toContain("Failed query");
    expect(line).not.toContain("update conversations");
  });
});
