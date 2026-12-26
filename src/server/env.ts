import { z } from "zod";

function decodeKeyBytes(raw: string): number {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return 32;
  }
  const buf = Buffer.from(trimmed, "base64");
  if (buf.length === 32 && buf.toString("base64").replace(/=+$/, "") === trimmed.replace(/=+$/, "")) {
    return 32;
  }
  return -1;
}

const booleanString = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

export const envSchema = z.object({
  DATABASE_URL: z.string().url("DATABASE_URL must be a valid Postgres connection URL"),
  DIRECT_URL: z.string().url("DIRECT_URL must be a valid Postgres connection URL").optional().or(z.literal("")),
  TMS_BASE_URL: z.string().url("TMS_BASE_URL must be a valid URL"),
  TMS_API_KEY: z.string().optional().default(""),
  LLM_PROVIDER: z.enum(["google"]).default("google"),
  LLM_MODEL: z.string().min(1).default("gemini-3.1-flash-lite"),
  GEMINI_API_KEY: z.string().optional().default(""),
  APP_ENC_KEY: z
    .string()
    .refine((v) => decodeKeyBytes(v) === 32, {
      message: "APP_ENC_KEY must be a 32-byte key encoded as 64 hex chars or base64",
    }),
  HASH_PEPPER: z.string().min(16, "HASH_PEPPER must be at least 16 characters"),
  SESSION_SECRET: z.string().min(16, "SESSION_SECRET must be at least 16 characters"),
  CRON_SECRET: z.string().min(16, "CRON_SECRET must be at least 16 characters"),
  WEBHOOK_SECRET: z.string().min(16, "WEBHOOK_SECRET must be at least 16 characters"),
  APP_URL: z.string().url("APP_URL must be a valid URL"),
  EVAL_HOOKS_ENABLED: booleanString,
  REMINDER_DELAY_MINUTES: z.coerce.number().int().positive().default(2),
  ESCALATE_AFTER_MINUTES: z.coerce.number().int().positive().default(4),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

/**
 * Validate an arbitrary environment dictionary. Fails fast with key names only (no secret values).
 */
export function parseEnv(input: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return result.data;
}

/**
 * Validate and memoize process.env at runtime.
 */
export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
