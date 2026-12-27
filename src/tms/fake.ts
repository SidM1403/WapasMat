import {
  type AddressPayload,
  type CreateSandboxNdrPayload,
  type OptOutPayload,
  type PaymentModePayload,
  type ReattemptPayload,
  type RtoPayload,
  TmsAmbiguousError,
  TmsAuthError,
  type TmsCallMeta,
  type TmsClient,
  TmsDefinitiveError,
  type TmsNdrItem,
  type TmsNdrListResponse,
  type TmsPincodeResponse,
  TmsRateLimitError,
  type TmsRequestContext,
  type TmsShipment,
  type TmsWebhookResponse,
  type TmsWriteResponse,
} from "./schemas";

export type FakeFaultTarget =
  | "listNdrs"
  | "getShipment"
  | "checkPincode"
  | "reattempt"
  | "address"
  | "payment_mode"
  | "rto"
  | "opt_out"
  | "webhook"
  | "sandbox_ndr"
  | "any";

export type FakeFault =
  | { target?: FakeFaultTarget; kind: "http"; status: 500 | 502 | 503 | 504; message?: string }
  | { target?: FakeFaultTarget; kind: "rate_limit"; retryAfterSec: number }
  | { target?: FakeFaultTarget; kind: "timeout_before_apply" }
  | { target?: FakeFaultTarget; kind: "apply_then_drop_response" }
  | { target?: FakeFaultTarget; kind: "definitive"; status: 400 | 404 | 409 | 422; code: string; message: string }
  | { target?: FakeFaultTarget; kind: "auth"; status: 401 | 403 };

export interface FakeCallRecord {
  op: FakeFaultTarget;
  awb?: string;
  idempotencyKey?: string;
  outcome: "ok" | "replay" | "fault" | "applied_dropped";
}

function isSundayUtcDate(dateStr: string): boolean {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return false;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

function toWriteResponse(s: TmsShipment): TmsWriteResponse {
  return {
    awb: s.awb,
    status: s.status,
    next_attempt: s.next_attempt,
    address: { ...s.address },
    payment_mode: s.payment_mode,
    payment_link: s.payment_link ?? null,
    opted_out: s.opted_out,
  };
}

export class FakeTmsClient implements TmsClient {
  private shipments = new Map<string, TmsShipment>();
  private ndrs: TmsNdrItem[] = [];
  private pincodes = new Map<string, { valid: boolean; serviceable: boolean }>();
  private idempotencyStore = new Map<string, TmsWriteResponse>();
  private faults: FakeFault[] = [];
  private webhooks: Array<{ tenantId: string; url: string }> = [];
  public calls: FakeCallRecord[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  seedShipment(shipment: TmsShipment): void {
    this.shipments.set(shipment.awb, structuredClone(shipment));
  }

  seedNdrs(items: TmsNdrItem[]): void {
    this.ndrs = items.map((i) => structuredClone(i));
  }

  seedPincode(pincode: string, valid: boolean, serviceable: boolean): void {
    this.pincodes.set(pincode, { valid, serviceable });
  }

  queueFault(fault: FakeFault): void {
    this.faults.push(fault);
  }

  getStoredShipment(awb: string): TmsShipment | undefined {
    const s = this.shipments.get(awb);
    return s ? structuredClone(s) : undefined;
  }

  getRegisteredWebhooks(): Array<{ tenantId: string; url: string }> {
    return this.webhooks.map((w) => ({ ...w }));
  }

  private consumeFault(op: FakeFaultTarget): FakeFault | undefined {
    const idx = this.faults.findIndex((f) => !f.target || f.target === "any" || f.target === op);
    if (idx === -1) return undefined;
    const [fault] = this.faults.splice(idx, 1);
    return fault;
  }

  private throwPreApplyFaultIfQueued(op: FakeFaultTarget, awb?: string, idempotencyKey?: string): FakeFault | undefined {
    const fault = this.consumeFault(op);
    if (!fault) return undefined;

    if (fault.kind === "apply_then_drop_response") {
      return fault;
    }

    this.calls.push({ op, awb, idempotencyKey, outcome: "fault" });
    if (fault.kind === "http") {
      throw new TmsAmbiguousError(fault.status, fault.message ?? `Injected HTTP ${fault.status}`);
    }
    if (fault.kind === "rate_limit") {
      throw new TmsRateLimitError(fault.retryAfterSec);
    }
    if (fault.kind === "timeout_before_apply") {
      throw new TmsAmbiguousError(0, "Injected timeout before apply");
    }
    if (fault.kind === "definitive") {
      throw new TmsDefinitiveError(fault.status, fault.code, fault.message);
    }
    if (fault.kind === "auth") {
      throw new TmsAuthError(fault.status);
    }
    return undefined;
  }

  private okMeta(idempotentReplay = false): TmsCallMeta {
    return {
      status: 200,
      headers: idempotentReplay ? { "idempotent-replay": "true" } : {},
      ms: 5,
      idempotentReplay,
    };
  }

  async listNdrs(
    _ctx: TmsRequestContext,
    params: { status?: "open" | "closed"; page?: number; perPage?: number; awb?: string },
  ): Promise<{ data: TmsNdrListResponse; meta: TmsCallMeta }> {
    this.throwPreApplyFaultIfQueued("listNdrs", params.awb);
    this.calls.push({ op: "listNdrs", awb: params.awb, outcome: "ok" });

    if (params.awb) {
      const matched = this.ndrs
        .filter((n) => n.awb === params.awb)
        .map((n) => ({ ...structuredClone(n), status: n.status ?? "open" }));
      return {
        data: {
          data: matched,
          page: 1,
          per_page: 1,
          total: matched.length,
          next_page: null,
        },
        meta: this.okMeta(),
      };
    }

    const perPage = Math.min(params.perPage ?? 50, 50);
    const page = Math.max(params.page ?? 1, 1);
    const filtered = params.status
      ? this.ndrs.filter((n) => (n.status ?? "open") === params.status)
      : this.ndrs;
    const start = (page - 1) * perPage;
    const slice = filtered.slice(start, start + perPage).map((n) => {
      const clone = structuredClone(n);
      delete clone.status;
      return clone;
    });
    const hasMore = start + slice.length < filtered.length;
    return {
      data: {
        data: slice,
        page,
        per_page: perPage,
        total: filtered.length,
        next_page: hasMore ? page + 1 : null,
      },
      meta: this.okMeta(),
    };
  }

  async getShipment(
    _ctx: TmsRequestContext,
    awb: string,
  ): Promise<{ data: TmsShipment; meta: TmsCallMeta }> {
    this.throwPreApplyFaultIfQueued("getShipment", awb);
    const shipment = this.shipments.get(awb);
    if (!shipment) {
      this.calls.push({ op: "getShipment", awb, outcome: "fault" });
      throw new TmsDefinitiveError(404, "NOT_FOUND", `Shipment ${awb} not found`);
    }
    this.calls.push({ op: "getShipment", awb, outcome: "ok" });
    return { data: structuredClone(shipment), meta: this.okMeta() };
  }

  async checkPincode(
    _ctx: TmsRequestContext,
    pincode: string,
  ): Promise<{ data: TmsPincodeResponse; meta: TmsCallMeta }> {
    this.throwPreApplyFaultIfQueued("checkPincode");
    this.calls.push({ op: "checkPincode", outcome: "ok" });
    const entry = this.pincodes.get(pincode);
    if (entry) {
      return { data: { pincode, ...entry }, meta: this.okMeta() };
    }
    const valid = /^\d{6}$/.test(pincode);
    return { data: { pincode, valid, serviceable: false }, meta: this.okMeta() };
  }

  private runIdempotentWrite(
    op: FakeFaultTarget,
    awb: string,
    idempotencyKey: string,
    apply: (shipment: TmsShipment) => void,
  ): { data: TmsWriteResponse; meta: TmsCallMeta } {
    const postApplyFault = this.throwPreApplyFaultIfQueued(op, awb, idempotencyKey);

    const cacheKey = `${op}:${awb}:${idempotencyKey}`;
    const cached = this.idempotencyStore.get(cacheKey);
    if (cached) {
      if (postApplyFault?.kind === "apply_then_drop_response") {
        this.calls.push({ op, awb, idempotencyKey, outcome: "applied_dropped" });
        throw new TmsAmbiguousError(0, "Injected dropped response after replay");
      }
      this.calls.push({ op, awb, idempotencyKey, outcome: "replay" });
      return { data: structuredClone(cached), meta: this.okMeta(true) };
    }

    const shipment = this.shipments.get(awb);
    if (!shipment) {
      this.calls.push({ op, awb, idempotencyKey, outcome: "fault" });
      throw new TmsDefinitiveError(404, "NOT_FOUND", `Shipment ${awb} not found`);
    }

    try {
      apply(shipment);
    } catch (err) {
      this.calls.push({ op, awb, idempotencyKey, outcome: "fault" });
      throw err;
    }
    const response = toWriteResponse(shipment);
    this.idempotencyStore.set(cacheKey, structuredClone(response));

    if (postApplyFault?.kind === "apply_then_drop_response") {
      this.calls.push({ op, awb, idempotencyKey, outcome: "applied_dropped" });
      throw new TmsAmbiguousError(0, "Injected dropped response after apply");
    }

    this.calls.push({ op, awb, idempotencyKey, outcome: "ok" });
    return { data: response, meta: this.okMeta(false) };
  }

  async postReattempt(
    _ctx: TmsRequestContext,
    awb: string,
    payload: ReattemptPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    return this.runIdempotentWrite("reattempt", awb, idempotencyKey, (s) => {
      if (isSundayUtcDate(payload.date)) {
        throw new TmsDefinitiveError(422, "SUNDAY", "No deliveries on Sunday");
      }
      s.status = "REATTEMPT_SCHEDULED";
      s.next_attempt = { date: payload.date, slot: payload.slot };
      s.timeline.push({
        at: this.now().toISOString(),
        event: "REATTEMPT_SCHEDULED",
        detail: `${payload.date} ${payload.slot}: ${payload.note}`.trim(),
      });
    });
  }

  async postAddress(
    _ctx: TmsRequestContext,
    awb: string,
    payload: AddressPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    return this.runIdempotentWrite("address", awb, idempotencyKey, (s) => {
      s.address = {
        line1: payload.line1,
        ...(payload.landmark ? { landmark: payload.landmark } : {}),
        city: payload.city,
        pincode: payload.pincode,
      };
      s.timeline.push({
        at: this.now().toISOString(),
        event: "ADDRESS_UPDATED",
        detail: `${payload.line1}, ${payload.pincode}`,
      });
    });
  }

  async postPaymentMode(
    _ctx: TmsRequestContext,
    awb: string,
    _payload: PaymentModePayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    return this.runIdempotentWrite("payment_mode", awb, idempotencyKey, (s) => {
      const link = `https://pay.dellivery.example/${awb}`;
      s.payment_mode = "PREPAID_PENDING";
      s.payment_link = link;
      s.timeline.push({
        at: this.now().toISOString(),
        event: "PAYMENT_LINK_SENT",
        detail: link,
      });
    });
  }

  async postRto(
    _ctx: TmsRequestContext,
    awb: string,
    payload: RtoPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    return this.runIdempotentWrite("rto", awb, idempotencyKey, (s) => {
      s.status = "RTO_CONFIRMED";
      s.next_attempt = null;
      s.timeline.push({
        at: this.now().toISOString(),
        event: "RTO_CONFIRMED",
        detail: payload.reason,
      });
    });
  }

  async postOptOut(
    _ctx: TmsRequestContext,
    awb: string,
    _payload: OptOutPayload,
    idempotencyKey: string,
  ): Promise<{ data: TmsWriteResponse; meta: TmsCallMeta }> {
    return this.runIdempotentWrite("opt_out", awb, idempotencyKey, (s) => {
      s.opted_out = true;
      s.timeline.push({
        at: this.now().toISOString(),
        event: "CUSTOMER_OPTED_OUT",
        detail: "",
      });
    });
  }

  async registerWebhook(
    ctx: TmsRequestContext,
    url: string,
  ): Promise<{ data: TmsWebhookResponse; meta: TmsCallMeta }> {
    this.throwPreApplyFaultIfQueued("webhook");
    this.webhooks.push({ tenantId: ctx.tenantId, url });
    this.calls.push({ op: "webhook", outcome: "ok" });
    return { data: { ok: true, url }, meta: this.okMeta() };
  }

  async createSandboxNdr(
    _ctx: TmsRequestContext,
    payload: CreateSandboxNdrPayload,
  ): Promise<{ data: TmsNdrItem; meta: TmsCallMeta }> {
    this.throwPreApplyFaultIfQueued("sandbox_ndr");
    const seq = this.ndrs.length + 1;
    const suffix = String(seq).padStart(4, "0");
    const awb = `DLVS_DEMO_${suffix}`;
    const ndrId = `NDRS_DEMO_${suffix}`;
    const nowIso = this.now().toISOString();
    const remark =
      payload.reason_code === "ADDRESS_ISSUE"
        ? "Phone switched off, no answer at door"
        : "Phone switched off, no answer at door";

    const ndr: TmsNdrItem = {
      ndr_id: ndrId,
      awb,
      brand: "Wakefit",
      reason_code: payload.reason_code,
      courier_remark: remark,
      attempt_no: 2,
      attempted_at: nowIso,
      payment_mode: "COD",
      cod_amount: 499,
      status: "open",
      customer: {
        name: payload.customer_name,
        phone: `980000${suffix}`,
        preferred_language: payload.language,
      },
      address: { line1: "10 Demo Street", city: "Mumbai", pincode: "400013" },
      items: [{ sku: "SKU100", name: "Pillow", qty: 1 }],
    };

    const shipment: TmsShipment = {
      awb,
      brand: "Wakefit",
      status: "NDR",
      payment_mode: "COD",
      cod_amount: 499,
      address: { line1: "10 Demo Street", city: "Mumbai", pincode: "400013" },
      next_attempt: null,
      opted_out: false,
      timeline: [{ at: nowIso, event: "DELIVERY_FAILED", detail: payload.reason_code }],
    };

    this.ndrs.push(ndr);
    this.shipments.set(awb, shipment);
    this.calls.push({ op: "sandbox_ndr", awb, outcome: "ok" });
    return { data: structuredClone(ndr), meta: this.okMeta() };
  }
}
