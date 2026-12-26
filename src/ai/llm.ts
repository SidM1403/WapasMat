import dns from "node:dns";
import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";
import type { DbClient } from "@/db/client";
import { llmCalls } from "@/db/schema";
import type { ClassifyInput, EngineContext, Interpretation } from "@/engine/types";
import { getEnv } from "@/server/env";
import { extractSafeErrorFields, log } from "@/server/log";
import { maskPiiForLlm } from "./mask";
import {
  buildClassifierPrompt,
  CLASSIFIER_SYSTEM_PROMPT,
  INTERPRETATION_JSON_SCHEMA,
  parseLlmInterpretationJson,
} from "./prompt";

export const LLM_TIMEOUT_MS = 6_000;
const MAX_ATTEMPTS = 2;

let ipv4Configured = false;
function ensureIpv4FirstOnWindows(): void {
  if (ipv4Configured) return;
  ipv4Configured = true;
  if (process.platform === "win32") {
    try {
      dns.setDefaultResultOrder("ipv4first");
    } catch {
      // Ignore if unsupported by runtime
    }
  }
}

export interface GenAiGenerateClient {
  generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
}

export interface LlmUsageEvent {
  model: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  ok: boolean;
}

export interface LlmClassifierOptions {
  db?: DbClient;
  conversationId?: string | null;
  customerName?: string | null;
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  client?: GenAiGenerateClient;
  onUsage?: (usage: LlmUsageEvent) => void;
}

export function createUnclearInterpretation(): Interpretation {
  return {
    intent: "unclear",
    date_ref: { type: "none", value: null },
    slot: null,
    negated_values: [],
    confidence: 0,
    source: "rules",
  };
}

function getHttpStatus(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    if ("status" in err && typeof (err as { status?: unknown }).status === "number") {
      return (err as { status: number }).status;
    }
    if ("statusCode" in err && typeof (err as { statusCode?: unknown }).statusCode === "number") {
      return (err as { statusCode: number }).statusCode;
    }
  }
  return undefined;
}

function isNonRetryableQuotaOrAuthError(err: unknown): boolean {
  const status = getHttpStatus(err);
  if (status === 429 || status === 401 || status === 403) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("resource_exhausted") || msg.includes("quota") || msg.includes("rate limit")) {
      return true;
    }
  }
  return false;
}

async function recordLlmCall(
  db: DbClient | undefined,
  conversationId: string | null | undefined,
  usage: LlmUsageEvent,
): Promise<void> {
  if (!db) return;
  try {
    await db.insert(llmCalls).values({
      conversationId: conversationId ?? null,
      model: usage.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ms: usage.ms,
      ok: usage.ok,
    });
  } catch {
    // Telemetry failure must never interrupt customer conversation flow
  }
}

/**
 * Creates the single authorized LLM classifier bound by masking, address-refusal,
 * JSON-schema structured output, no sampling parameters, 6 s timeout, and 1 retry.
 */
export function createLlmClassifier(options: LlmClassifierOptions = {}): EngineContext["classify"] {
  let lastCallStartedAt = 0;

  const resolveRuntimeConfig = (): { apiKey: string; model: string } => {
    if (options.apiKey !== undefined && options.model !== undefined) {
      return { apiKey: options.apiKey, model: options.model };
    }
    try {
      const env = getEnv();
      return {
        apiKey: options.apiKey ?? env.GEMINI_API_KEY,
        model: options.model ?? env.LLM_MODEL,
      };
    } catch {
      return {
        apiKey: options.apiKey ?? process.env.GEMINI_API_KEY ?? "",
        model: options.model ?? process.env.LLM_MODEL ?? "gemini-3.1-flash-lite",
      };
    }
  };

  let cachedGenAiClient: GenAiGenerateClient | null = options.client ?? null;
  const getClient = (apiKey: string): GenAiGenerateClient => {
    if (cachedGenAiClient) return cachedGenAiClient;
    ensureIpv4FirstOnWindows();
    const ai = new GoogleGenAI({ apiKey });
    cachedGenAiClient = {
      generateContent: (params) => ai.models.generateContent(params),
    };
    return cachedGenAiClient;
  };

  const timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS;
  const minIntervalMs = options.minIntervalMs ?? 0;
  const sleepFn = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return async (input: ClassifyInput): Promise<Interpretation> => {
    // Hard safety gate: never send address-bearing messages or unmasked PII
    const masked = maskPiiForLlm(input.text, input.customer_name ?? options.customerName);
    if (!masked.allowed) {
      return createUnclearInterpretation();
    }

    const { apiKey, model } = resolveRuntimeConfig();
    if (!options.client && !apiKey) {
      return createUnclearInterpretation();
    }

    const client = getClient(apiKey);
    const contents = buildClassifierPrompt({
      maskedText: masked.maskedText,
      reason_code: input.reason_code,
      state: input.state,
      last_question: input.last_question,
    });

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (minIntervalMs > 0 && lastCallStartedAt > 0) {
        const elapsed = Date.now() - lastCallStartedAt;
        if (elapsed < minIntervalMs) {
          await sleepFn(minIntervalMs - elapsed);
        }
      }
      lastCallStartedAt = Date.now();

      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let inputTokens = 0;
      let outputTokens = 0;

      try {
        const response = await client.generateContent({
          model,
          contents,
          config: {
            systemInstruction: CLASSIFIER_SYSTEM_PROMPT,
            responseMimeType: "application/json",
            responseJsonSchema: INTERPRETATION_JSON_SCHEMA,
            abortSignal: controller.signal,
          },
        });

        const ms = Date.now() - started;
        inputTokens = response.usageMetadata?.promptTokenCount ?? 0;
        outputTokens = response.usageMetadata?.candidatesTokenCount ?? 0;

        const rawText = typeof response.text === "string" ? response.text : "";
        if (!rawText.trim()) {
          throw new Error("Empty structured output from model");
        }

        const parsed = parseLlmInterpretationJson(rawText);
        const usage: LlmUsageEvent = { model, inputTokens, outputTokens, ms, ok: true };
        options.onUsage?.(usage);
        await recordLlmCall(options.db, options.conversationId, usage);

        log.info("llm_classify_ok", {
          conversationId: options.conversationId ?? undefined,
          model,
          inputTokens,
          outputTokens,
          ms,
          attempts: attempt,
          ok: true,
        });

        return parsed;
      } catch (err) {
        const ms = Date.now() - started;
        const usage: LlmUsageEvent = { model, inputTokens, outputTokens, ms, ok: false };
        options.onUsage?.(usage);
        await recordLlmCall(options.db, options.conversationId, usage);

        const nonRetryable = isNonRetryableQuotaOrAuthError(err);
        const httpStatus = getHttpStatus(err);
        log.warn("llm_classify_failed", {
          conversationId: options.conversationId ?? undefined,
          model,
          httpStatus,
          inputTokens,
          outputTokens,
          ms,
          attempts: attempt,
          ok: false,
          reason: nonRetryable ? "quota_or_auth" : "retryable_or_schema",
          ...extractSafeErrorFields(err),
        });

        if (nonRetryable || attempt >= MAX_ATTEMPTS) {
          return createUnclearInterpretation();
        }
      } finally {
        clearTimeout(timer);
      }
    }

    return createUnclearInterpretation();
  };
}
