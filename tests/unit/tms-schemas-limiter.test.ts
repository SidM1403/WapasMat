import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import { HttpTmsClient, parseRetryAfterSeconds } from "@/tms/client";
import { effectPresent } from "@/tms/executor";
import { FakeTmsClient } from "@/tms/fake";
import {
  markTenantBlockedUntil,
  SYNC_RPM_CAP,
  TENANT_RPM_CAP,
  tryAcquireRateLimitSlot,
} from "@/tms/limiter";
import {
  TmsAmbiguousError,
  TmsAuthError,
  TmsDefinitiveError,
  TmsRateLimitError,
  type TmsShipment,
  tmsNdrListResponseSchema,
  tmsPincodeResponseSchema,
  tmsShipmentSchema,
  tmsWriteResponseSchema,
} from "@/tms/schemas";

function baseShipment(overrides: Partial<TmsShipment> = {}): TmsShipment {
  return {
    awb: "DLVS0001",
    brand: "Wakefit",
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 399,
    address: { line1: "108 Civil Lines", city: "Mumbai", pincode: "400013" },
    next_attempt: null,
    opted_out: false,
    timeline: [{ at: "2026-12-26T10:00:00.000Z", event: "DELIVERY_FAILED", detail: "ADDRESS_ISSUE" }],
    ...overrides,
  };
}

describe("TMS schemas & effectPresent", () => {
  it("parses real P0 fixture shapes including omitted optional fields", () => {
    const ndrRes = tmsNdrListResponseSchema.parse({
      data: [
        {
          ndr_id: "NDR282E00001",
          awb: "DLV282E100000",
          brand: "Wakefit",
          reason_code: "CUSTOMER_NOT_REACHABLE",
          courier_remark: "Phone switched off",
          attempt_no: 2,
          attempted_at: "2026-12-23T03:53:03.701Z",
          payment_mode: "COD",
          cod_amount: 399,
          customer: { name: "A", phone: "9000000000", preferred_language: null },
          address: { line1: "Line 1", city: "Mumbai", pincode: "400013" },
          items: [{ sku: "SKU1", name: "Kurta", qty: 1 }],
        },
      ],
      page: 1,
      per_page: 50,
      total: 2000,
      next_page: 2,
    });
    expect(ndrRes.data[0]?.awb).toBe("DLV282E100000");

    const shipment = tmsShipmentSchema.parse(baseShipment());
    expect(shipment.payment_link).toBeUndefined();

    const write = tmsWriteResponseSchema.parse({
      awb: "DLVS0001",
      status: "NDR",
      next_attempt: null,
      address: { line1: "Flat 42", landmark: "Near Gate", city: "Mumbai", pincode: "400013" },
      payment_mode: "PREPAID_PENDING",
      payment_link: "https://pay.dellivery.example/DLVS0001",
      opted_out: false,
    });
    expect(write.payment_mode).toBe("PREPAID_PENDING");

    const pin = tmsPincodeResponseSchema.parse({ pincode: "56003", valid: false, serviceable: false });
    expect(pin.valid).toBe(false);
  });

  it("compares fields in effectPresent because address, payment_mode, and opt_out leave status as NDR", () => {
    const initial = baseShipment();
    expect(
      effectPresent("address", { line1: "Flat 42", landmark: "Gate", city: "Mumbai", pincode: "400013" }, initial),
    ).toBe(false);

    const afterAddress = baseShipment({
      status: "NDR",
      address: { line1: "Flat 42", landmark: "Gate", city: "Mumbai", pincode: "400013" },
      timeline: [
        ...initial.timeline,
        { at: "2026-12-26T11:00:00.000Z", event: "ADDRESS_UPDATED", detail: "Flat 42, 400013" },
      ],
    });
    expect(
      effectPresent("address", { line1: "Flat 42", landmark: "Gate", city: "Mumbai", pincode: "400013" }, afterAddress),
    ).toBe(true);

    const afterPrepaid = baseShipment({
      status: "NDR",
      payment_mode: "PREPAID_PENDING",
      payment_link: "https://pay.dellivery.example/DLVS0001",
    });
    expect(effectPresent("payment_mode", { mode: "prepaid" }, afterPrepaid)).toBe(true);

    const afterOptOut = baseShipment({ status: "NDR", opted_out: true });
    expect(effectPresent("opt_out", {}, afterOptOut)).toBe(true);

    const afterReattempt = baseShipment({
      status: "REATTEMPT_SCHEDULED",
      next_attempt: { date: "2026-12-28", slot: "morning" },
    });
    expect(
      effectPresent("reattempt", { date: "2026-12-28", slot: "morning", note: "" }, afterReattempt),
    ).toBe(true);
    expect(
      effectPresent("reattempt", { date: "2026-12-28", slot: "evening", note: "" }, afterReattempt),
    ).toBe(false);

    const afterRto = baseShipment({ status: "RTO_CONFIRMED" });
    expect(effectPresent("rto", { reason: "Refused" }, afterRto)).toBe(true);
  });
});

describe("FakeTmsClient idempotency & faults", () => {
  it("replays cached original response even if slot changes under the same Idempotency-Key", async () => {
    const fake = new FakeTmsClient();
    fake.seedShipment(baseShipment());
    const ctx = { tenantId: "t1", apiKey: "k1" };

    const r1 = await fake.postReattempt(ctx, "DLVS0001", { date: "2026-12-28", slot: "morning", note: "" }, "key-1");
    expect(r1.meta.idempotentReplay).toBe(false);
    expect(r1.data.next_attempt?.slot).toBe("morning");

    const r2 = await fake.postReattempt(ctx, "DLVS0001", { date: "2026-12-28", slot: "afternoon", note: "" }, "key-1");
    expect(r2.meta.idempotentReplay).toBe(true);
    expect(r2.data.next_attempt?.slot).toBe("morning");
  });
});

describe("HttpTmsClient", () => {
  it("retries 500 and 429 on reads, parses Retry-After, and classifies write errors", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const client = new HttpTmsClient({
      baseUrl: "https://tms.example",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("err", { status: 500 });
        }
        if (calls === 2) {
          return new Response("slow down", { status: 429, headers: { "Retry-After": "2" } });
        }
        return new Response(
          JSON.stringify({ pincode: "400013", valid: true, serviceable: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const res = await client.checkPincode({ tenantId: "t1", apiKey: "secret-key" }, "400013");
    expect(res.data.serviceable).toBe(true);
    expect(calls).toBe(3);
    expect(sleeps.length).toBe(2);
    expect(sleeps[1]).toBe(2000);

    expect(parseRetryAfterSeconds("7")).toBe(7);

    const client422 = new HttpTmsClient({
      baseUrl: "https://tms.example",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ error: { code: "SUNDAY", message: "No deliveries on Sunday" } }),
          { status: 422 },
        )) as typeof fetch,
    });
    await expect(
      client422.postReattempt(
        { tenantId: "t1", apiKey: "secret-key" },
        "DLVS0001",
        { date: "2026-12-27", slot: "morning", note: "" },
        "k-sun",
      ),
    ).rejects.toBeInstanceOf(TmsDefinitiveError);

    const client401 = new HttpTmsClient({
      baseUrl: "https://tms.example",
      fetchImpl: (async () => new Response("nope", { status: 401 })) as typeof fetch,
    });
    await expect(
      client401.postOptOut({ tenantId: "t1", apiKey: "bad" }, "DLVS0001", {}, "k-auth"),
    ).rejects.toBeInstanceOf(TmsAuthError);

    const client503 = new HttpTmsClient({
      baseUrl: "https://tms.example",
      fetchImpl: (async () => new Response("down", { status: 503 })) as typeof fetch,
    });
    await expect(
      client503.postOptOut({ tenantId: "t1", apiKey: "k" }, "DLVS0001", {}, "k-503"),
    ).rejects.toBeInstanceOf(TmsAmbiguousError);

    const client429 = new HttpTmsClient({
      baseUrl: "https://tms.example",
      fetchImpl: (async () =>
        new Response("limit", { status: 429, headers: { "Retry-After": "4" } })) as typeof fetch,
    });
    await expect(
      client429.postOptOut({ tenantId: "t1", apiKey: "k" }, "DLVS0001", {}, "k-429"),
    ).rejects.toBeInstanceOf(TmsRateLimitError);
  });
});

describe("Postgres rate limiter (PGlite)", () => {
  let pg: PGlite;
  let db: DbClient;
  let tenantId: string;

  beforeEach(async () => {
    pg = new PGlite();
    const pgliteDb = drizzle(pg, { schema });
    await migrate(pgliteDb, { migrationsFolder: "./drizzle" });
    db = pgliteDb as unknown as DbClient;

    const [t] = await db
      .insert(schema.tenants)
      .values({ name: "probe", apiKeyHash: "hash1", apiKeyEnc: "enc1" })
      .returning();
    tenantId = t!.id;
  });

  afterEach(async () => {
    await pg.close();
  });

  it("caps sync at 12/min, total at 28/min, and honours blocked_until", async () => {
    const base = new Date("2026-12-26T12:00:00.000Z");

    for (let i = 0; i < SYNC_RPM_CAP; i++) {
      const res = await tryAcquireRateLimitSlot(db, tenantId, "sync", new Date(base.getTime() + i * 100));
      expect(res.allowed).toBe(true);
    }

    const syncBlocked = await tryAcquireRateLimitSlot(
      db,
      tenantId,
      "sync",
      new Date(base.getTime() + 5_000),
    );
    expect(syncBlocked.allowed).toBe(false);
    if (!syncBlocked.allowed) {
      expect(syncBlocked.reason).toBe("sync_cap");
    }

    // Interactive reads/writes can still use remaining slots up to 28/min
    for (let i = SYNC_RPM_CAP; i < TENANT_RPM_CAP; i++) {
      const res = await tryAcquireRateLimitSlot(db, tenantId, "write", new Date(base.getTime() + i * 100));
      expect(res.allowed).toBe(true);
    }

    const totalBlocked = await tryAcquireRateLimitSlot(
      db,
      tenantId,
      "write",
      new Date(base.getTime() + 10_000),
    );
    expect(totalBlocked.allowed).toBe(false);
    if (!totalBlocked.allowed) {
      expect(totalBlocked.reason).toBe("tenant_cap");
    }

    // After 61s window slides, slots reopen unless blocked_until is set
    await markTenantBlockedUntil(db, tenantId, 5, new Date(base.getTime() + 61_000));
    const retryBlocked = await tryAcquireRateLimitSlot(
      db,
      tenantId,
      "read",
      new Date(base.getTime() + 62_000),
    );
    expect(retryBlocked.allowed).toBe(false);
    if (!retryBlocked.allowed) {
      expect(retryBlocked.reason).toBe("blocked_until");
    }
  });
});
