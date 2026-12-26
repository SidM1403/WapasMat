import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseEnv } from "@/server/env";

function validRawEnv(): Record<string, string> {
  return {
    DATABASE_URL: "postgresql://postgres:pass@db.example.supabase.co:6543/postgres",
    DIRECT_URL: "postgresql://postgres:pass@db.example.supabase.co:5432/postgres",
    TMS_BASE_URL: "https://em6eedf3kv.ap-south-1.awsapprunner.com",
    TMS_API_KEY: "",
    LLM_PROVIDER: "google",
    LLM_MODEL: "gemini-3.1-flash-lite",
    GEMINI_API_KEY: "",
    APP_ENC_KEY: randomBytes(32).toString("hex"),
    HASH_PEPPER: "pepper-secret-0123456789",
    SESSION_SECRET: "session-secret-0123456789",
    CRON_SECRET: "cron-secret-0123456789",
    WEBHOOK_SECRET: "webhook-secret-0123456789",
    APP_URL: "http://localhost:3000",
    EVAL_HOOKS_ENABLED: "true",
    REMINDER_DELAY_MINUTES: "2",
    ESCALATE_AFTER_MINUTES: "4",
  };
}

describe("env validation", () => {
  it("parses valid environment variables and coerces types", () => {
    const parsed = parseEnv(validRawEnv());
    expect(parsed.EVAL_HOOKS_ENABLED).toBe(true);
    expect(parsed.REMINDER_DELAY_MINUTES).toBe(2);
    expect(parsed.ESCALATE_AFTER_MINUTES).toBe(4);
    expect(parsed.LLM_MODEL).toBe("gemini-3.1-flash-lite");
  });

  it("fails fast when DATABASE_URL is missing", () => {
    const raw = validRawEnv();
    delete raw.DATABASE_URL;
    expect(() => parseEnv(raw)).toThrow(/DATABASE_URL/);
  });

  it("fails fast on invalid APP_ENC_KEY length or format", () => {
    const raw = validRawEnv();
    raw.APP_ENC_KEY = "too-short";
    expect(() => parseEnv(raw)).toThrow(/APP_ENC_KEY/);
  });

  it("does not leak secret values in validation error messages", () => {
    const raw = validRawEnv();
    raw.SESSION_SECRET = "short_canary";
    let caught = "";
    try {
      parseEnv(raw);
    } catch (err) {
      caught = err instanceof Error ? err.message : String(err);
    }
    expect(caught).toContain("SESSION_SECRET");
    expect(caught).not.toContain("short_canary");
  });
});
