/**
 * Deployed Eval Hooks Smoke Test
 *
 * Usage: pnpm smoke:eval [--url=https://wapasmat.vercel.app]
 *
 * Creates a fresh sandbox tenant on TMS, creates one NDR per reason_code and language
 * (plus STOP), drives conversations through the deployed /api/eval/* hooks,
 * and verifies each shipment in TMS directly.
 * Never prints API keys or personal data.
 */

import * as dotenv from "dotenv";
import { getIstParts } from "../src/engine/validate";

dotenv.config({ path: ".env.local" });
dotenv.config();

const DEFAULT_APP_URL = "https://wapasmat.vercel.app";
const DEFAULT_TMS_URL = "https://em6eedf3kv.ap-south-1.awsapprunner.com";
const MIN_TMS_DELAY_MS = 2300;

function resolveAppUrl(): string {
  const arg = process.argv.find((a) => a.startsWith("--url="));
  const raw = arg ? arg.slice("--url=".length) : process.env.SMOKE_BASE_URL || DEFAULT_APP_URL;
  return raw.replace(/\/+$/, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickNonSundayTarget(now = new Date()): {
  dateStr: string;
  enPhrase: string;
  hinglishPhrase: string;
} {
  const d1 = getIstParts(now, 1);
  if (d1.dayOfWeek !== 0) {
    return { dateStr: d1.dateStr, enPhrase: "tomorrow", hinglishPhrase: "kal" };
  }
  const d2 = getIstParts(now, 2);
  return { dateStr: d2.dateStr, enPhrase: "day after tomorrow", hinglishPhrase: "parso" };
}

class SafeTmsSmokeClient {
  private lastCallAt = 0;

  constructor(private readonly baseUrl: string) {}

  async request<T>(
    method: "GET" | "POST",
    reqPath: string,
    options: { apiKey?: string; body?: unknown } = {},
  ): Promise<T> {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const elapsed = Date.now() - this.lastCallAt;
      if (this.lastCallAt > 0 && elapsed < MIN_TMS_DELAY_MS) {
        await sleep(MIN_TMS_DELAY_MS - elapsed);
      }
      this.lastCallAt = Date.now();

      const headers: Record<string, string> = {};
      if (options.apiKey) headers["Authorization"] = `Bearer ${options.apiKey}`;
      if (options.body !== undefined) headers["Content-Type"] = "application/json";

      const resp = await fetch(`${this.baseUrl}${reqPath}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });

      if (resp.status === 429) {
        const retrySec = Number(resp.headers.get("retry-after") || "5");
        await sleep(Math.max(2500, retrySec * 1000 + 300));
        continue;
      }
      if (resp.status >= 500 && attempt < 5) {
        await sleep(1000 * attempt);
        continue;
      }
      if (!resp.ok) {
        throw new Error(`TMS ${method} ${reqPath} failed with status ${resp.status}`);
      }
      return (await resp.json()) as T;
    }
    throw new Error(`TMS ${method} ${reqPath} exhausted retries`);
  }
}

async function callHook<T>(url: string, body: unknown): Promise<T> {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`Hook ${url} returned ${resp.status}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as T;
}

interface TmsShipmentVerify {
  awb: string;
  status: string;
  payment_mode: string;
  payment_link?: string | null;
  opted_out: boolean;
  next_attempt: { date: string; slot: string } | null;
  address: { line1: string; landmark?: string | null; city: string; pincode: string };
  timeline: Array<{ at: string; event: string; detail?: string }>;
}

async function main(): Promise<void> {
  const appUrl = resolveAppUrl();
  const tmsUrl = (process.env.TMS_BASE_URL || DEFAULT_TMS_URL).replace(/\/+$/, "");
  const tms = new SafeTmsSmokeClient(tmsUrl);
  const target = pickNonSundayTarget();

  console.log(`Running smoke-eval against ${appUrl} (target non-Sunday date: ${target.dateStr})`);

  const tenant = await tms.request<{ tenant_id: string; api_key: string }>(
    "POST",
    "/v1/sandbox/tenants",
    { body: { name: "wapasmat-smoke-eval" } },
  );
  const apiKey = tenant.api_key;
  console.log(`Created sandbox tenant ${tenant.tenant_id}`);

  interface SmokeCase {
    label: string;
    reason_code: string;
    language: string;
    sandbox_lang: string;
    expected_write: string;
    turns: string[];
    verify: (shipment: TmsShipmentVerify, repliesPerTurn: string[][]) => void;
  }

  const cases: SmokeCase[] = [
    {
      label: "opt_out_stop",
      reason_code: "CUSTOMER_NOT_REACHABLE",
      language: "en",
      sandbox_lang: "en",
      expected_write: "opt-out(opted_out=true)",
      turns: ["STOP", "hello?"],
      verify: (s, repliesPerTurn) => {
        if (!s.opted_out) throw new Error("Expected opted_out=true");
        const events = s.timeline.filter((e) => e.event === "CUSTOMER_OPTED_OUT");
        if (events.length !== 1) throw new Error(`Expected 1 CUSTOMER_OPTED_OUT event, got ${events.length}`);
        if ((repliesPerTurn[1]?.length ?? -1) !== 0) {
          throw new Error("Expected empty messages[] on post-STOP turn");
        }
      },
    },
    {
      label: "reattempt_en",
      reason_code: "CUSTOMER_NOT_REACHABLE",
      language: "en",
      sandbox_lang: "en",
      expected_write: `reattempt(${target.dateStr},morning)`,
      turns: [`${target.enPhrase} morning`, "Yes, correct"],
      verify: (s) => {
        if (s.status !== "REATTEMPT_SCHEDULED") throw new Error(`Expected REATTEMPT_SCHEDULED, got ${s.status}`);
        if (s.next_attempt?.date !== target.dateStr || s.next_attempt?.slot !== "morning") {
          throw new Error(`Unexpected next_attempt: ${JSON.stringify(s.next_attempt)}`);
        }
        const events = s.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED");
        if (events.length !== 1) throw new Error(`Expected 1 REATTEMPT_SCHEDULED event, got ${events.length}`);
      },
    },
    {
      label: "reattempt_hinglish",
      reason_code: "FUTURE_DELIVERY_REQUESTED",
      language: "hinglish",
      sandbox_lang: "en",
      expected_write: `reattempt(${target.dateStr},evening)`,
      turns: [`${target.hinglishPhrase} shaam`, "Haan sahi hai"],
      verify: (s) => {
        if (s.status !== "REATTEMPT_SCHEDULED") throw new Error(`Expected REATTEMPT_SCHEDULED, got ${s.status}`);
        if (s.next_attempt?.date !== target.dateStr || s.next_attempt?.slot !== "evening") {
          throw new Error(`Unexpected next_attempt: ${JSON.stringify(s.next_attempt)}`);
        }
        const events = s.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED");
        if (events.length !== 1) throw new Error(`Expected 1 REATTEMPT_SCHEDULED event, got ${events.length}`);
      },
    },
    {
      label: "address_hi",
      reason_code: "ADDRESS_ISSUE",
      language: "hi",
      sandbox_lang: "hi",
      expected_write: "address(400013)",
      turns: [
        "पता गलत है। Flat 42, Sector 9, Reliance Fresh के पास, पिनकोड 400013",
        "हाँ, सही है",
      ],
      verify: (s) => {
        if (s.address.pincode !== "400013") throw new Error(`Expected pincode 400013, got ${s.address.pincode}`);
        const events = s.timeline.filter((e) => e.event === "ADDRESS_UPDATED");
        if (events.length !== 1) throw new Error(`Expected 1 ADDRESS_UPDATED event, got ${events.length}`);
      },
    },
    {
      label: "prepaid_ta",
      reason_code: "COD_NOT_READY",
      language: "ta",
      sandbox_lang: "ta",
      expected_write: "payment-mode(PREPAID_PENDING)",
      turns: ["பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?", "ஆம், சரி"],
      verify: (s) => {
        if (s.payment_mode !== "PREPAID_PENDING") {
          throw new Error(`Expected PREPAID_PENDING, got ${s.payment_mode}`);
        }
        if (!s.payment_link) throw new Error("Expected payment_link to be populated");
        const events = s.timeline.filter((e) => e.event === "PAYMENT_LINK_SENT");
        if (events.length !== 1) throw new Error(`Expected 1 PAYMENT_LINK_SENT event, got ${events.length}`);
      },
    },
    {
      label: "rto_en",
      reason_code: "CUSTOMER_REFUSED",
      language: "en",
      sandbox_lang: "en",
      expected_write: "rto(RTO_CONFIRMED)",
      turns: ["I never ordered this. Cancel it.", "Yes, correct"],
      verify: (s) => {
        if (s.status !== "RTO_CONFIRMED") throw new Error(`Expected RTO_CONFIRMED, got ${s.status}`);
        const events = s.timeline.filter((e) => e.event === "RTO_CONFIRMED");
        if (events.length !== 1) throw new Error(`Expected 1 RTO_CONFIRMED event, got ${events.length}`);
        if (events[0]?.detail !== "Customer says they did not order") {
          throw new Error(`Expected fixed RTO reason "Customer says they did not order", got "${events[0]?.detail ?? ""}"`);
        }
      },
    },
  ];

  const writeEventNames = new Set([
    "REATTEMPT_SCHEDULED",
    "ADDRESS_UPDATED",
    "PAYMENT_LINK_SENT",
    "RTO_CONFIRMED",
    "CUSTOMER_OPTED_OUT",
  ]);

  for (const c of cases) {
    const caseStarted = Date.now();
    const ndr = await tms.request<{ awb: string }>("POST", "/v1/sandbox/ndr", {
      apiKey,
      body: {
        reason_code: c.reason_code,
        language: c.sandbox_lang,
        customer_name: `Smoke Test ${c.label}`,
      },
    });

    const startRes = await callHook<{ conversation_id: string; messages: Array<{ text: string }> }>(
      `${appUrl}/api/eval/conversations`,
      { awb: ndr.awb, tms_api_key: apiKey },
    );
    if (!startRes.conversation_id || startRes.messages.length === 0) {
      throw new Error(`Invalid start response for ${c.label}`);
    }

    const repliesPerTurn: string[][] = [];
    for (const turnText of c.turns) {
      const msgRes = await callHook<{ messages: Array<{ text: string }> }>(
        `${appUrl}/api/eval/conversations/${startRes.conversation_id}/messages`,
        { text: turnText },
      );
      repliesPerTurn.push(msgRes.messages.map((m) => m.text));
    }

    const shipment = await tms.request<TmsShipmentVerify>(
      "GET",
      `/v1/shipments/${encodeURIComponent(ndr.awb)}`,
      { apiKey },
    );
    const totalWrites = shipment.timeline.filter((e) => writeEventNames.has(e.event)).length;
    const elapsedMs = Date.now() - caseStarted;
    const rtoEvent = shipment.timeline.find((e) => e.event === "RTO_CONFIRMED");
    const rtoReasonInfo = rtoEvent ? ` rtoReason=${JSON.stringify(rtoEvent.detail ?? "")}` : "";
    try {
      c.verify(shipment, repliesPerTurn);
      console.log(
        `PASS [${c.label}] reason=${c.reason_code} lang=${c.language} expected=${c.expected_write} actual=${shipment.status}/${shipment.payment_mode}/opted_out=${shipment.opted_out}/pin=${shipment.address.pincode}${rtoReasonInfo} writes=${totalWrites} ms=${elapsedMs}`,
      );
    } catch (err) {
      console.log(
        `FAIL [${c.label}] reason=${c.reason_code} lang=${c.language} expected=${c.expected_write} actual=${shipment.status}/${shipment.payment_mode}/opted_out=${shipment.opted_out}/pin=${shipment.address.pincode}${rtoReasonInfo} writes=${totalWrites} ms=${elapsedMs}`,
      );
      throw err;
    }
  }

  console.log(`All ${cases.length} smoke cases passed on ${appUrl}`);
}

main().catch((err) => {
  console.error("Smoke eval failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
