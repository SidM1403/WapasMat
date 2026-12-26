/**
 * Phase 0 TMS Sandbox Probe
 *
 * Probes both TMS base URLs listed in Blueprint.md Section 0:
 *   1. https://em6eedf3kv.ap-south-1.awsapprunner.com
 *   2. https://d2fx6o52qv8n2b.cloudfront.net
 *
 * Rate-limited under 30 req/min, honours Retry-After, redacts PII & removes keys
 * before saving fixtures to docs/tms-fixtures/.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

interface Target {
  id: string;
  baseUrl: string;
}

const TARGETS: Target[] = [
  { id: "apprunner", baseUrl: "https://em6eedf3kv.ap-south-1.awsapprunner.com" },
  { id: "cloudfront", baseUrl: "https://d2fx6o52qv8n2b.cloudfront.net" },
];

const FIXTURES_DIR = path.resolve(process.cwd(), "docs", "tms-fixtures");
const MIN_DELAY_MS = 2300; // <= ~26 req/min, safely under 30 req/min
const REQUEST_TIMEOUT_MS = 15000;

interface RecordedCall {
  seq: number;
  step: string;
  method: string;
  path: string;
  attempt: number;
  status: number;
  durationMs: number;
  timestamp: string;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  responseHeaders: Record<string, string>;
  responseBody: unknown;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getIstDateOffset(offsetDays: number): { dateStr: string; dayOfWeek: number } {
  const now = new Date();
  // Shift to IST (+05:30) and read UTC fields to avoid host-timezone drift
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return { dateStr: `${year}-${month}-${day}`, dayOfWeek: d.getUTCDay() };
}

function pickProbeDates(): { todayIst: string; sundayDate: string; validDate: string } {
  const todayIst = getIstDateOffset(0).dateStr;
  let sundayDate = "";
  let validDate = "";
  for (let offset = 1; offset <= 3; offset++) {
    const info = getIstDateOffset(offset);
    if (info.dayOfWeek === 0 && !sundayDate) {
      sundayDate = info.dateStr;
    } else if (info.dayOfWeek !== 0 && !validDate) {
      validDate = info.dateStr;
    }
  }
  if (!sundayDate) {
    // Fallback: look up to 7 days ahead for a Sunday if probe runs on Mon-Wed
    for (let offset = 0; offset <= 7; offset++) {
      const info = getIstDateOffset(offset);
      if (info.dayOfWeek === 0) {
        sundayDate = info.dateStr;
        break;
      }
    }
  }
  if (!validDate) {
    validDate = getIstDateOffset(1).dateStr;
  }
  return { todayIst, sundayDate, validDate };
}

const KEY_FIELD_NAMES = new Set([
  "api_key",
  "apikey",
  "key",
  "token",
  "secret",
  "webhook_secret",
  "tms_api_key",
  "access_token",
]);

const NAME_FIELD_NAMES = new Set(["customer_name", "recipient_name"]);
const PHONE_FIELD_NAMES = new Set(["phone", "customer_phone", "mobile", "contact"]);
const ADDRESS_FIELD_NAMES = new Set(["line1", "line2", "street", "landmark", "address_line1"]);

function redactString(value: string, knownStrings: Set<string>, knownKeys: Set<string>): string {
  let out = value;
  for (const key of knownKeys) {
    if (key.length >= 6) {
      out = out.split(key).join("[REMOVED_KEY]");
    }
  }
  for (const item of knownStrings) {
    if (item.length >= 3) {
      out = out.split(item).join("[REDACTED]");
    }
  }
  // Redact 10-digit Indian mobile numbers (optionally prefixed with +91 or 91)
  out = out.replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[REDACTED_PHONE]");
  return out;
}

function redactValue(
  val: unknown,
  knownNames: Set<string>,
  knownKeys: Set<string>,
  parentKey?: string,
): unknown {
  if (val === null || val === undefined) return val;

  if (typeof val === "string") {
    const lowerKey = parentKey?.toLowerCase() ?? "";
    if (KEY_FIELD_NAMES.has(lowerKey)) return "[REMOVED_KEY]";
    if (PHONE_FIELD_NAMES.has(lowerKey)) return "[REDACTED_PHONE]";
    if (NAME_FIELD_NAMES.has(lowerKey)) return "[REDACTED_NAME]";
    if (ADDRESS_FIELD_NAMES.has(lowerKey)) return "[REDACTED_ADDRESS]";
    return redactString(val, knownNames, knownKeys);
  }

  if (Array.isArray(val)) {
    return val.map((item) => redactValue(item, knownNames, knownKeys, parentKey));
  }

  if (typeof val === "object") {
    const record = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const isCustomerObj = parentKey?.toLowerCase() === "customer";

    // Collect customer names and street addresses if present so we can scrub them from timeline/remarks strings
    for (const [k, v] of Object.entries(record)) {
      const lower = k.toLowerCase();
      if (
        typeof v === "string" &&
        (NAME_FIELD_NAMES.has(lower) ||
          ADDRESS_FIELD_NAMES.has(lower) ||
          (isCustomerObj && lower === "name"))
      ) {
        knownNames.add(v);
      }
    }

    for (const [k, v] of Object.entries(record)) {
      const lower = k.toLowerCase();
      if (KEY_FIELD_NAMES.has(lower)) {
        // Omit key values completely
        out[k] = "[REMOVED_KEY]";
        continue;
      }
      if (isCustomerObj && lower === "name") {
        out[k] = "[REDACTED_NAME]";
        continue;
      }
      out[k] = redactValue(v, knownNames, knownKeys, k);
    }
    return out;
  }

  return val;
}

function redactHeaders(
  headers: Record<string, string>,
  knownKeys: Set<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (
      lower === "authorization" ||
      lower === "x-api-key" ||
      lower === "set-cookie" ||
      lower === "cookie"
    ) {
      continue; // remove auth/secret headers
    }
    out[k] = redactString(v, new Set(), knownKeys);
  }
  return out;
}

function extractApiKey(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  for (const candidate of ["api_key", "apiKey", "key", "token", "tms_api_key"]) {
    if (typeof obj[candidate] === "string" && obj[candidate]) {
      return obj[candidate] as string;
    }
  }
  for (const nested of ["tenant", "data", "result"]) {
    if (obj[nested] && typeof obj[nested] === "object") {
      const found = extractApiKey(obj[nested]);
      if (found) return found;
    }
  }
  return null;
}

function extractField(body: unknown, field: string): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  if (typeof obj[field] === "string" && obj[field]) {
    return obj[field] as string;
  }
  for (const nested of ["data", "ndr", "shipment", "result"]) {
    if (obj[nested] && typeof obj[nested] === "object") {
      const found = extractField(obj[nested], field);
      if (found) return found;
    }
  }
  return null;
}

function extractFirstNdr(body: unknown): {
  awb: string | null;
  pincode: string | null;
  city: string | null;
} {
  if (!body || typeof body !== "object") return { awb: null, pincode: null, city: null };
  const obj = body as Record<string, unknown>;
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.ndrs)
        ? obj.ndrs
        : Array.isArray(obj.results)
          ? obj.results
          : null;

  if (!list || list.length === 0) return { awb: null, pincode: null, city: null };
  const first = list[0] as Record<string, unknown>;
  const awb = typeof first.awb === "string" ? first.awb : null;
  const addr = first.address as Record<string, unknown> | undefined;
  const pincode = addr && typeof addr.pincode === "string" ? addr.pincode : null;
  const city = addr && typeof addr.city === "string" ? addr.city : null;
  return { awb, pincode, city };
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 5000;
  const seconds = Number(headerVal);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.max(seconds * 1000, 1000);
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.max(dateMs - Date.now(), 1000);
  }
  return 5000;
}

class ProbeClient {
  private lastRequestAt = 0;
  private seq = 0;
  public calls: RecordedCall[] = [];
  private apiKey: string | null = null;
  private knownKeys = new Set<string>();
  private knownNames = new Set<string>();

  constructor(private readonly target: Target) {}

  setApiKey(key: string): void {
    this.apiKey = key;
    this.knownKeys.add(key);
  }

  addKnownName(name: string): void {
    this.knownNames.add(name);
  }

  private async waitRateLimit(): Promise<void> {
    const elapsed = Date.now() - this.lastRequestAt;
    if (this.lastRequestAt > 0 && elapsed < MIN_DELAY_MS) {
      await sleep(MIN_DELAY_MS - elapsed);
    }
  }

  async call(
    step: string,
    method: string,
    reqPath: string,
    options: {
      body?: unknown;
      idempotencyKey?: string;
      withAuth?: boolean;
      retryOn5xx?: boolean;
    } = {},
  ): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
    const { body, idempotencyKey, withAuth = true, retryOn5xx = true } = options;
    const maxAttempts = 4;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.waitRateLimit();

      const rawHeaders: Record<string, string> = {};
      if (body !== undefined) {
        rawHeaders["Content-Type"] = "application/json";
      }
      if (withAuth && this.apiKey) {
        rawHeaders["Authorization"] = `Bearer ${this.apiKey}`;
      }
      if (idempotencyKey) {
        rawHeaders["Idempotency-Key"] = idempotencyKey;
      }

      const url = `${this.target.baseUrl}${reqPath}`;
      const started = Date.now();
      this.lastRequestAt = started;
      this.seq += 1;
      const seqNum = this.seq;

      let status = 0;
      const respHeaders: Record<string, string> = {};
      let parsedBody: unknown = null;
      let errMsg: string | undefined;

      try {
        const resp = await fetch(url, {
          method,
          headers: rawHeaders,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        status = resp.status;
        resp.headers.forEach((v, k) => {
          respHeaders[k] = v;
        });

        const text = await resp.text();
        if (text.length > 0) {
          try {
            parsedBody = JSON.parse(text);
          } catch {
            parsedBody = text.length > 40000 ? `${text.slice(0, 40000)}\n...[TRUNCATED]` : text;
          }
        }
      } catch (err) {
        errMsg = err instanceof Error ? err.message : String(err);
      }

      const durationMs = Date.now() - started;

      // Capture API key in memory before redacting
      if (step === "create_tenant" && status >= 200 && status < 300) {
        const key = extractApiKey(parsedBody);
        if (key) {
          this.setApiKey(key);
        }
      }

      const recorded: RecordedCall = {
        seq: seqNum,
        step,
        method,
        path: reqPath,
        attempt,
        status,
        durationMs,
        timestamp: new Date(started).toISOString(),
        requestHeaders: redactHeaders(rawHeaders, this.knownKeys),
        requestBody: redactValue(body ?? null, this.knownNames, this.knownKeys),
        responseHeaders: redactHeaders(respHeaders, this.knownKeys),
        responseBody: redactValue(parsedBody, this.knownNames, this.knownKeys),
        ...(errMsg ? { error: errMsg } : {}),
      };
      this.calls.push(recorded);

      console.log(
        `[${this.target.id}] #${seqNum} ${step} (try ${attempt}) ${method} ${reqPath} -> ${status || "ERR"} (${durationMs}ms)`,
      );

      if (status === 429 && attempt < maxAttempts) {
        const waitMs = parseRetryAfterMs(respHeaders["retry-after"] ?? null) + 400;
        console.log(`[${this.target.id}] 429 received, waiting ${waitMs}ms per Retry-After`);
        await sleep(waitMs);
        continue;
      }

      if ((status >= 500 || status === 0) && retryOn5xx && attempt < maxAttempts) {
        const backoff = 1000 * attempt;
        console.log(`[${this.target.id}] status=${status}, retrying after ${backoff}ms`);
        await sleep(backoff);
        continue;
      }

      return { status, body: parsedBody, headers: respHeaders };
    }

    throw new Error(`Exhausted retries for ${method} ${reqPath}`);
  }
}

async function probeTarget(target: Target): Promise<{
  target: Target;
  summary: Record<string, unknown>;
  calls: RecordedCall[];
}> {
  const client = new ProbeClient(target);
  const { todayIst, sundayDate, validDate } = pickProbeDates();
  const summary: Record<string, unknown> = {
    baseUrl: target.baseUrl,
    todayIst,
    sundayDate,
    validDate,
  };

  // 0. Check root path (docs)
  await client.call("get_root_docs", "GET", "/", { withAuth: false });

  // 1. Create sandbox tenant
  const tenantRes = await client.call("create_tenant", "POST", "/v1/sandbox/tenants", {
    withAuth: false,
    body: { name: `wapasmat-probe-${target.id}` },
  });
  summary.tenantStatus = tenantRes.status;
  if (tenantRes.status < 200 || tenantRes.status >= 300) {
    summary.aborted = "Failed to create sandbox tenant";
    return { target, summary, calls: client.calls };
  }

  // 2. GET /v1/ndr with per_page=50, per_page=100, and ?awb=
  const ndr50 = await client.call(
    "ndr_per_page_50",
    "GET",
    "/v1/ndr?status=open&page=1&per_page=50",
  );
  const firstNdr = extractFirstNdr(ndr50.body);
  summary.sampleNdrAwb = firstNdr.awb;

  await client.call("ndr_per_page_100", "GET", "/v1/ndr?status=open&page=1&per_page=100");

  if (firstNdr.awb) {
    await client.call("ndr_by_awb", "GET", `/v1/ndr?awb=${encodeURIComponent(firstNdr.awb)}`);
    await client.call("get_sample_shipment", "GET", `/v1/shipments/${encodeURIComponent(firstNdr.awb)}`);
  }

  // 3. Pincode checks: served, unserved 6-digit, 5-digit
  const servedPin = firstNdr.pincode ?? "400013";
  const servedCity = firstNdr.city ?? "Mumbai";
  await client.call("pincode_served", "GET", `/v1/pincodes/${servedPin}`);
  await client.call("pincode_unserved_6digit", "GET", "/v1/pincodes/999999");
  await client.call("pincode_5digit", "GET", "/v1/pincodes/56003");

  // Helper to create a fresh sandbox NDR
  async function createFreshNdr(
    tag: string,
    reasonCode: string,
    language: string,
    customerName: string,
  ): Promise<string | null> {
    client.addKnownName(customerName);
    const res = await client.call(`create_sandbox_ndr_${tag}`, "POST", "/v1/sandbox/ndr", {
      body: {
        reason_code: reasonCode,
        language,
        customer_name: customerName,
      },
    });
    return extractField(res.body, "awb");
  }

  // 4. Fresh NDR #1: reattempt idempotency tests
  const awbReattempt = await createFreshNdr(
    "reattempt",
    "CUSTOMER_NOT_REACHABLE",
    "en",
    "Probe Customer One",
  );
  summary.awbReattempt = awbReattempt;
  if (awbReattempt) {
    await client.call(
      "get_shipment_before_reattempt",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}`,
    );

    const idemKey = randomUUID();
    await client.call(
      "reattempt_1_initial",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}/reattempt`,
      {
        idempotencyKey: idemKey,
        body: { date: validDate, slot: "morning", note: "probe initial" },
      },
    );
    await client.call(
      "get_shipment_after_reattempt_1",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}`,
    );

    // Same key, same body
    await client.call(
      "reattempt_2_same_key_same_body",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}/reattempt`,
      {
        idempotencyKey: idemKey,
        body: { date: validDate, slot: "morning", note: "probe initial" },
      },
    );
    await client.call(
      "get_shipment_after_reattempt_2",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}`,
    );

    // Same key, different slot
    await client.call(
      "reattempt_3_same_key_diff_slot",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}/reattempt`,
      {
        idempotencyKey: idemKey,
        body: { date: validDate, slot: "afternoon", note: "probe initial" },
      },
    );
    await client.call(
      "get_shipment_after_reattempt_3",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbReattempt)}`,
    );
  }

  // 5. Fresh NDR #2: Sunday date & today-past-slot test
  const awbSunday = await createFreshNdr(
    "sunday",
    "FUTURE_DELIVERY_REQUESTED",
    "en",
    "Probe Customer Two",
  );
  if (awbSunday) {
    const sunRes = await client.call(
      "reattempt_sunday_date",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbSunday)}/reattempt`,
      {
        idempotencyKey: randomUUID(),
        body: { date: sundayDate, slot: "morning", note: "probe sunday" },
      },
    );
    await client.call(
      "get_shipment_after_sunday",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbSunday)}`,
    );

    // If Sunday was rejected (4xx), this AWB is still open to probe today+morning past-slot behaviour
    if (sunRes.status >= 400 && sunRes.status < 500) {
      await client.call(
        "reattempt_today_past_slot",
        "POST",
        `/v1/shipments/${encodeURIComponent(awbSunday)}/reattempt`,
        {
          idempotencyKey: randomUUID(),
          body: { date: todayIst, slot: "morning", note: "probe today morning" },
        },
      );
      await client.call(
        "get_shipment_after_today_past_slot",
        "GET",
        `/v1/shipments/${encodeURIComponent(awbSunday)}`,
      );
    }
  }

  // 6. Fresh NDR #3: address update
  const awbAddress = await createFreshNdr(
    "address",
    "ADDRESS_ISSUE",
    "en",
    "Probe Customer Three",
  );
  if (awbAddress) {
    await client.call(
      "get_shipment_before_address",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbAddress)}`,
    );
    client.addKnownName("Flat 42, Probe Residency");
    client.addKnownName("Near Test Gate");
    await client.call(
      "post_address",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbAddress)}/address`,
      {
        idempotencyKey: randomUUID(),
        body: {
          line1: "Flat 42, Probe Residency",
          landmark: "Near Test Gate",
          city: servedCity,
          pincode: servedPin,
        },
      },
    );
    await client.call(
      "get_shipment_after_address",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbAddress)}`,
    );
  }

  // 7. Fresh NDR #4: payment-mode
  const awbPrepaid = await createFreshNdr(
    "payment_mode",
    "COD_NOT_READY",
    "hi",
    "Probe Customer Four",
  );
  if (awbPrepaid) {
    await client.call(
      "post_payment_mode",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbPrepaid)}/payment-mode`,
      {
        idempotencyKey: randomUUID(),
        body: { mode: "prepaid" },
      },
    );
    await client.call(
      "get_shipment_after_payment_mode",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbPrepaid)}`,
    );
  }

  // 8. Fresh NDR #5: rto
  const awbRto = await createFreshNdr(
    "rto",
    "CUSTOMER_REFUSED",
    "ta",
    "Probe Customer Five",
  );
  if (awbRto) {
    await client.call(
      "post_rto",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbRto)}/rto`,
      {
        idempotencyKey: randomUUID(),
        body: { reason: "Customer refused delivery" },
      },
    );
    await client.call(
      "get_shipment_after_rto",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbRto)}`,
    );
  }

  // 9. Fresh NDR #6: opt-out
  const awbOptOut = await createFreshNdr(
    "opt_out",
    "CUSTOMER_NOT_REACHABLE",
    "en",
    "Probe Customer Six",
  );
  if (awbOptOut) {
    await client.call(
      "post_opt_out",
      "POST",
      `/v1/shipments/${encodeURIComponent(awbOptOut)}/opt-out`,
      {
        idempotencyKey: randomUUID(),
        body: {},
      },
    );
    await client.call(
      "get_shipment_after_opt_out",
      "GET",
      `/v1/shipments/${encodeURIComponent(awbOptOut)}`,
    );
  }

  summary.totalCalls = client.calls.length;
  return { target, summary, calls: client.calls };
}

async function main(): Promise<void> {
  await mkdir(FIXTURES_DIR, { recursive: true });

  for (const target of TARGETS) {
    console.log(`\n=== Probing ${target.id}: ${target.baseUrl} ===`);
    const result = await probeTarget(target);
    const outPath = path.join(FIXTURES_DIR, `${target.id}-calls.json`);
    await writeFile(
      outPath,
      JSON.stringify({ summary: result.summary, calls: result.calls }, null, 2),
      "utf8",
    );
    console.log(`Saved ${result.calls.length} redacted calls to ${outPath}`);
  }
}

main().catch((err) => {
  console.error("Probe failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
