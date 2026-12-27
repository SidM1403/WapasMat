import type { ZodType } from "zod";
import type { DbClient } from "@/db/client";
import { getEnv } from "@/server/env";
import { log } from "@/server/log";
import {
  acquireRateLimitSlot,
  markTenantBlockedUntil,
  recordTmsRequestResult,
  type TmsCallKind,
} from "./limiter";
import {
  addressPayloadSchema,
  type AddressPayload,
  createSandboxNdrPayloadSchema,
  type CreateSandboxNdrPayload,
  optOutPayloadSchema,
  type OptOutPayload,
  paymentModePayloadSchema,
  type PaymentModePayload,
  reattemptPayloadSchema,
  type ReattemptPayload,
  rtoPayloadSchema,
  type RtoPayload,
  TmsAmbiguousError,
  TmsAuthError,
  type TmsCallMeta,
  type TmsClient,
  TmsDefinitiveError,
  TmsError,
  tmsErrorResponseSchema,
  type TmsNdrListResponse,
  tmsNdrListResponseSchema,
  type TmsPincodeResponse,
  tmsPincodeResponseSchema,
  TmsRateLimitError,
  type TmsRequestContext,
  type TmsShipment,
  tmsShipmentSchema,
  type TmsNdrItem,
  tmsNdrItemSchema,
  type TmsWebhookResponse,
  tmsWebhookResponseSchema,
  type TmsWriteResponse,
  tmsWriteResponseSchema,
} from "./schemas";

const DEFAULT_TIMEOUT_MS = 8000;
const READ_BACKOFF_MS = [500, 1000, 2000, 4000] as const;

export function parseRetryAfterSeconds(headerValue: string | null, now: Date = new Date()): number {
  if (!headerValue) return 5;
  const numeric = Number(headerValue.trim());
  if (!Number.isNaN(numeric) && numeric >= 0) {
    return Math.max(1, Math.ceil(numeric));
  }
  const targetMs = Date.parse(headerValue);
  if (!Number.isNaN(targetMs)) {
    return Math.max(1, Math.ceil((targetMs - now.getTime()) / 1000));
  }
  return 5;
}

export interface HttpTmsClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  db?: DbClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  maxReadAttempts?: number;
}

export class HttpTmsClient implements TmsClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly db?: DbClient;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly maxReadAttempts: number;

  constructor(options: HttpTmsClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? getEnv().TMS_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxReadAttempts = options.maxReadAttempts ?? 4;
  }

  private async requestOnce<T>(
    ctx: TmsRequestContext,
    kind: TmsCallKind,
    method: "GET" | "POST",
    reqPath: string,
    schema: ZodType<T>,
    options: {
      body?: unknown;
      idempotencyKey?: string;
      awb?: string;
    } = {},
  ): Promise<{ data: T; meta: TmsCallMeta }> {
    let slotLogId: number | null = null;
    if (this.db) {
      slotLogId = await acquireRateLimitSlot(this.db, ctx.tenantId, kind, {
        now: this.now,
        sleep: this.sleep,
      });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${ctx.apiKey}`,
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    const started = this.now().getTime();
    let status = 0;
    const respHeaders: Record<string, string> = {};
    let rawText = "";

    try {
      const resp = await this.fetchImpl(`${this.baseUrl}${reqPath}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = resp.status;
      resp.headers.forEach((v, k) => {
        respHeaders[k.toLowerCase()] = v;
      });
      rawText = await resp.text();
    } catch (err) {
      const ms = this.now().getTime() - started;
      if (this.db && slotLogId !== null) {
        await recordTmsRequestResult(this.db, slotLogId, 0, ms);
      }
      log.warn("tms_request_network_error", {
        tenantId: ctx.tenantId,
        awb: options.awb,
        status: 0,
        ms,
        errorCode: err instanceof Error ? err.name : "FETCH_ERROR",
      });
      throw new TmsAmbiguousError(0, "TMS request timed out or reset");
    }

    const ms = this.now().getTime() - started;
    if (this.db && slotLogId !== null) {
      await recordTmsRequestResult(this.db, slotLogId, status, ms);
    }

    if (status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(respHeaders["retry-after"] ?? null, this.now());
      if (this.db) {
        await markTenantBlockedUntil(this.db, ctx.tenantId, retryAfterSec, this.now());
      }
      log.warn("tms_rate_limited", {
        tenantId: ctx.tenantId,
        awb: options.awb,
        httpStatus: 429,
        ms,
      });
      throw new TmsRateLimitError(retryAfterSec);
    }

    if (status === 401 || status === 403) {
      log.error("tms_auth_failed", {
        tenantId: ctx.tenantId,
        awb: options.awb,
        httpStatus: status,
        ms,
      });
      throw new TmsAuthError(status);
    }

    if (status >= 500) {
      log.warn("tms_server_error", {
        tenantId: ctx.tenantId,
        awb: options.awb,
        httpStatus: status,
        ms,
      });
      throw new TmsAmbiguousError(status, `TMS HTTP ${status}`);
    }

    let parsedJson: unknown = null;
    if (rawText.length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        if (status >= 200 && status < 300) {
          throw new TmsError("Invalid JSON from TMS", "parse", status, "INVALID_JSON");
        }
      }
    }

    if (status === 400 || status === 404 || status === 409 || status === 422) {
      const errParsed = tmsErrorResponseSchema.safeParse(parsedJson);
      const code = errParsed.success ? errParsed.data.error.code : `HTTP_${status}`;
      const msg = errParsed.success ? errParsed.data.error.message : `TMS rejected request (${status})`;
      log.warn("tms_definitive_error", {
        tenantId: ctx.tenantId,
        awb: options.awb,
        httpStatus: status,
        code,
        ms,
      });
      throw new TmsDefinitiveError(status, code, msg);
    }

    if (status < 200 || status >= 300) {
      throw new TmsAmbiguousError(status, `Unexpected TMS status ${status}`);
    }

    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new TmsError("TMS response failed schema validation", "parse", status, "SCHEMA_MISMATCH");
    }

    const idempotentReplay = respHeaders["idempotent-replay"] === "true";
    log.info("tms_request_ok", {
      tenantId: ctx.tenantId,
      awb: options.awb,
      httpStatus: status,
      ms,
    });

    return {
      data: validated.data,
      meta: {
        status,
        headers: respHeaders,
        ms,
        idempotentReplay,
      },
    };
  }

  private async requestReadWithRetry<T>(
    ctx: TmsRequestContext,
    reqPath: string,
    schema: ZodType<T>,
    awb?: string,
  ): Promise<{ data: T; meta: TmsCallMeta }> {
    const kind: TmsCallKind = ctx.kind ?? "read";
    let lastErr: unknown;

    for (let attempt = 1; attempt <= this.maxReadAttempts; attempt++) {
      try {
        return await this.requestOnce(ctx, kind, "GET", reqPath, schema, { awb });
      } catch (err) {
        lastErr = err;
        if (err instanceof TmsDefinitiveError || err instanceof TmsAuthError) {
          throw err;
        }
        if (attempt >= this.maxReadAttempts) {
          break;
        }
        if (err instanceof TmsRateLimitError) {
          await this.sleep(err.retryAfterSec * 1000);
          continue;
        }
        if (err instanceof TmsAmbiguousError || err instanceof TmsError) {
          const base = READ_BACKOFF_MS[Math.min(attempt - 1, READ_BACKOFF_MS.length - 1)]!;
          const jitter = Math.floor(Math.random() * Math.min(250, base / 2));
          await this.sleep(base + jitter);
          continue;
        }
        throw err;
      }
    }

    throw lastErr;
  }

  async listNdrs(
    ctx: TmsRequestContext,
    params: { status?: "open" | "closed"; page?: number; perPage?: number; awb?: string },
  ): Promise<{ data: TmsNdrListResponse; meta: TmsCallMeta }> {
    const qs = new URLSearchParams();
    if (params.awb) {
      qs.set("awb", params.awb);
    } else {
      if (params.status) qs.set("status", params.status);
      qs.set("page", String(params.page ?? 1));
      qs.set("per_page", String(Math.min(params.perPage ?? 50, 50)));
    }
    return this.requestReadWithRetry(ctx, `/v1/ndr?${qs.toString()}`, tmsNdrListResponseSchema, params.awb);
  }

  async getShipment(
    ctx: TmsRequestContext,
    awb: string,
  ): Promise<{ data: TmsShipment; meta: TmsCallMeta }> {
    return this.requestReadWithRetry(
      ctx,
      `/v1/shipments/${encodeURIComponent(awb)}`,
      tmsShipmentSchema,
      awb,
    );
  }

  async checkPincode(
    ctx: TmsRequestContext,
    pincode: string,
  ): Promise<{ data: TmsPincodeResponse; meta: TmsCallMeta }> {
    return this.requestReadWithRetry(
      ctx,
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
      tmsPincodeResponseSchema,
    );
  }

  async postReattempt(
    ctx: TmsRequestContext,
    awb: string,
    payload: ReattemptPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    const body = reattemptPayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      tmsWriteResponseSchema,
      { body, idempotencyKey, awb },
    );
  }

  async postAddress(
    ctx: TmsRequestContext,
    awb: string,
    payload: AddressPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    const body = addressPayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      tmsWriteResponseSchema,
      { body, idempotencyKey, awb },
    );
  }

  async postPaymentMode(
    ctx: TmsRequestContext,
    awb: string,
    payload: PaymentModePayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    const body = paymentModePayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      tmsWriteResponseSchema,
      { body, idempotencyKey, awb },
    );
  }

  async postRto(
    ctx: TmsRequestContext,
    awb: string,
    payload: RtoPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    const body = rtoPayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      tmsWriteResponseSchema,
      { body, idempotencyKey, awb },
    );
  }

  async postOptOut(
    ctx: TmsRequestContext,
    awb: string,
    payload: OptOutPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    const body = optOutPayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      tmsWriteResponseSchema,
      { body, idempotencyKey, awb },
    );
  }

  async registerWebhook(
    ctx: TmsRequestContext,
    url: string,
  ): Promise<{ data: TmsWebhookResponse; meta: TmsCallMeta }> {
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      "/v1/webhooks",
      tmsWebhookResponseSchema,
      { body: { url } },
    );
  }

  async createSandboxNdr(
    ctx: TmsRequestContext,
    payload: CreateSandboxNdrPayload,
  ): Promise<{ data: TmsNdrItem; meta: TmsCallMeta }> {
    const body = createSandboxNdrPayloadSchema.parse(payload);
    return this.requestOnce(
      ctx,
      ctx.kind ?? "write",
      "POST",
      "/v1/sandbox/ndr",
      tmsNdrItemSchema,
      { body },
    );
  }
}
