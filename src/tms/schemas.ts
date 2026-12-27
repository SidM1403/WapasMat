import { z } from "zod";

export const deliverySlotSchema = z.enum(["morning", "afternoon", "evening"]);
export type DeliverySlot = z.infer<typeof deliverySlotSchema>;

export const tmsAddressSchema = z
  .object({
    line1: z.string(),
    landmark: z.string().nullable().optional(),
    city: z.string(),
    pincode: z.string(),
  })
  .passthrough();
export type TmsAddress = z.infer<typeof tmsAddressSchema>;

export const tmsCustomerSchema = z
  .object({
    name: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
    preferred_language: z.string().nullable().optional(),
  })
  .passthrough();
export type TmsCustomer = z.infer<typeof tmsCustomerSchema>;

export const tmsLineItemSchema = z
  .object({
    sku: z.string(),
    name: z.string(),
    qty: z.number(),
  })
  .passthrough();
export type TmsLineItem = z.infer<typeof tmsLineItemSchema>;

export const tmsNdrItemSchema = z
  .object({
    ndr_id: z.string(),
    awb: z.string(),
    brand: z.string(),
    reason_code: z.string(),
    courier_remark: z.string().nullable().optional(),
    attempt_no: z.number().int(),
    attempted_at: z.string(),
    payment_mode: z.string(),
    cod_amount: z.number(),
    customer: tmsCustomerSchema,
    address: tmsAddressSchema,
    items: z.array(tmsLineItemSchema),
    status: z.string().optional(),
  })
  .passthrough();
export type TmsNdrItem = z.infer<typeof tmsNdrItemSchema>;

export const tmsNdrListResponseSchema = z
  .object({
    data: z.array(tmsNdrItemSchema),
    page: z.number().int(),
    per_page: z.number().int(),
    total: z.number().int(),
    next_page: z.number().int().nullable(),
  })
  .passthrough();
export type TmsNdrListResponse = z.infer<typeof tmsNdrListResponseSchema>;

export const tmsNextAttemptSchema = z
  .object({
    date: z.string(),
    slot: z.string(),
  })
  .passthrough();
export type TmsNextAttempt = z.infer<typeof tmsNextAttemptSchema>;

export const tmsTimelineEntrySchema = z
  .object({
    at: z.string(),
    event: z.string(),
    detail: z.string().optional().default(""),
  })
  .passthrough();
export type TmsTimelineEntry = z.infer<typeof tmsTimelineEntrySchema>;

export const tmsShipmentSchema = z
  .object({
    awb: z.string(),
    brand: z.string(),
    status: z.string(),
    payment_mode: z.string(),
    cod_amount: z.number(),
    address: tmsAddressSchema,
    next_attempt: tmsNextAttemptSchema.nullable(),
    opted_out: z.boolean(),
    payment_link: z.string().nullable().optional(),
    timeline: z.array(tmsTimelineEntrySchema),
  })
  .passthrough();
export type TmsShipment = z.infer<typeof tmsShipmentSchema>;

export const tmsWriteResponseSchema = z
  .object({
    awb: z.string(),
    status: z.string(),
    next_attempt: tmsNextAttemptSchema.nullable(),
    address: tmsAddressSchema,
    payment_mode: z.string(),
    payment_link: z.string().nullable().optional(),
    opted_out: z.boolean(),
  })
  .passthrough();
export type TmsWriteResponse = z.infer<typeof tmsWriteResponseSchema>;

export const tmsPincodeResponseSchema = z
  .object({
    pincode: z.string(),
    valid: z.boolean(),
    serviceable: z.boolean(),
  })
  .passthrough();
export type TmsPincodeResponse = z.infer<typeof tmsPincodeResponseSchema>;

export const tmsErrorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.string(),
        message: z.string(),
      })
      .passthrough(),
  })
  .passthrough();
export type TmsErrorResponse = z.infer<typeof tmsErrorResponseSchema>;

export const createSandboxNdrPayloadSchema = z.object({
  reason_code: z.string().min(1),
  language: z.string().min(1),
  customer_name: z.string().min(1).max(120),
});
export type CreateSandboxNdrPayload = z.infer<typeof createSandboxNdrPayloadSchema>;

export const tmsWebhookResponseSchema = z.object({}).passthrough();
export type TmsWebhookResponse = z.infer<typeof tmsWebhookResponseSchema>;

export const reattemptPayloadSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  slot: deliverySlotSchema,
  note: z.string().max(300).default(""),
});
export type ReattemptPayload = z.infer<typeof reattemptPayloadSchema>;

export const addressPayloadSchema = z.object({
  line1: z.string().min(1).max(300),
  landmark: z.string().max(200).optional(),
  city: z.string().min(1).max(100),
  pincode: z.string().regex(/^\d{6}$/, "pincode must be 6 digits"),
});
export type AddressPayload = z.infer<typeof addressPayloadSchema>;

export const paymentModePayloadSchema = z.object({
  mode: z.literal("prepaid"),
});
export type PaymentModePayload = z.infer<typeof paymentModePayloadSchema>;

export const rtoPayloadSchema = z.object({
  reason: z.string().min(1).max(300),
});
export type RtoPayload = z.infer<typeof rtoPayloadSchema>;

export const optOutPayloadSchema = z.object({});
export type OptOutPayload = z.infer<typeof optOutPayloadSchema>;

export type TmsOpType = "reattempt" | "rto" | "address" | "payment_mode" | "opt_out";
export type TmsOpClass = "disposition" | "address" | "payment_mode" | "opt_out";

export function getOpClass(opType: TmsOpType): TmsOpClass {
  return opType === "reattempt" || opType === "rto" ? "disposition" : opType;
}

export interface TmsCallMeta {
  status: number;
  headers: Record<string, string>;
  ms: number;
  idempotentReplay: boolean;
}

export interface TmsRequestContext {
  tenantId: string;
  apiKey: string;
  kind?: "read" | "write" | "sync";
}

export interface TmsClient {
  listNdrs(
    ctx: TmsRequestContext,
    params: { status?: "open" | "closed"; page?: number; perPage?: number; awb?: string },
  ): Promise<{ data: TmsNdrListResponse; meta: TmsCallMeta }>;

  getShipment(
    ctx: TmsRequestContext,
    awb: string,
  ): Promise<{ data: TmsShipment; meta: TmsCallMeta }>;

  checkPincode(
    ctx: TmsRequestContext,
    pincode: string,
  ): Promise<{ data: TmsPincodeResponse; meta: TmsCallMeta }>;

  postReattempt(
    ctx: TmsRequestContext,
    awb: string,
    payload: ReattemptPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }>;

  postAddress(
    ctx: TmsRequestContext,
    awb: string,
    payload: AddressPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }>;

  postPaymentMode(
    ctx: TmsRequestContext,
    awb: string,
    payload: PaymentModePayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }>;

  postRto(
    ctx: TmsRequestContext,
    awb: string,
    payload: RtoPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }>;

  postOptOut(
    ctx: TmsRequestContext,
    awb: string,
    payload: OptOutPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }>;

  registerWebhook(
    ctx: TmsRequestContext,
    url: string,
  ): Promise<{ data: TmsWebhookResponse; meta: TmsCallMeta }>;

  createSandboxNdr(
    ctx: TmsRequestContext,
    payload: CreateSandboxNdrPayload,
  ): Promise<{ data: TmsNdrItem; meta: TmsCallMeta }>;
}

export class TmsError extends Error {
  constructor(
    message: string,
    public readonly kind: "rate_limit" | "ambiguous" | "definitive" | "auth" | "parse",
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "TmsError";
  }
}

export class TmsRateLimitError extends TmsError {
  constructor(
    public readonly retryAfterSec: number,
    message = "TMS rate limit exceeded",
  ) {
    super(message, "rate_limit", 429, "RATE_LIMITED");
    this.name = "TmsRateLimitError";
  }
}

export class TmsAmbiguousError extends TmsError {
  constructor(status: number, message = "Ambiguous TMS response or timeout") {
    super(message, "ambiguous", status, status === 0 ? "TIMEOUT_OR_NETWORK" : `HTTP_${status}`);
    this.name = "TmsAmbiguousError";
  }
}

export class TmsDefinitiveError extends TmsError {
  constructor(status: number, code: string, message: string) {
    super(message, "definitive", status, code);
    this.name = "TmsDefinitiveError";
  }
}

export class TmsAuthError extends TmsError {
  constructor(status: number, message = "TMS authentication failed") {
    super(message, "auth", status, "UNAUTHORIZED");
    this.name = "TmsAuthError";
  }
}
