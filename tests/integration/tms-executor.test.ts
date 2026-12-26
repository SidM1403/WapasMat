import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import {
  executeOperation,
  OperationPayloadConflictError,
  reconcileOperation,
} from "@/tms/executor";
import { FakeTmsClient } from "@/tms/fake";
import type { TmsShipment } from "@/tms/schemas";

interface SeededContext {
  tenantId: string;
  shipmentId: string;
  ndrEventId: string;
  awb: string;
}

function makeShipment(awb: string, overrides: Partial<TmsShipment> = {}): TmsShipment {
  return {
    awb,
    brand: "Wakefit",
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 499,
    address: { line1: "108 Civil Lines", city: "Mumbai", pincode: "400013" },
    next_attempt: null,
    opted_out: false,
    timeline: [{ at: "2026-12-26T09:00:00.000Z", event: "DELIVERY_FAILED", detail: "CUSTOMER_NOT_REACHABLE" }],
    ...overrides,
  };
}

describe("TMS executor integration (PGlite + FakeTmsClient)", () => {
  let pg: PGlite;
  let db: DbClient;
  let fake: FakeTmsClient;
  let nowMs: number;
  let sleepCalls: number[];
  let ctx: SeededContext;

  const advanceClock = () => new Date(nowMs);
  const fakeSleep = async (ms: number) => {
    sleepCalls.push(ms);
    nowMs += ms;
  };

  beforeEach(async () => {
    pg = new PGlite();
    const pgliteDb = drizzle(pg, { schema });
    await migrate(pgliteDb, { migrationsFolder: "./drizzle" });
    db = pgliteDb as unknown as DbClient;

    nowMs = Date.parse("2026-12-26T12:00:00.000Z");
    sleepCalls = [];
    fake = new FakeTmsClient(() => new Date(nowMs));

    const [tenant] = await db
      .insert(schema.tenants)
      .values({ name: "test-tenant", apiKeyHash: "hash-t1", apiKeyEnc: "enc-t1" })
      .returning();
    const [shipment] = await db
      .insert(schema.shipments)
      .values({ tenantId: tenant!.id, awb: "DLVS1001", brand: "Wakefit" })
      .returning();
    const [ndr] = await db
      .insert(schema.ndrEvents)
      .values({
        tenantId: tenant!.id,
        shipmentId: shipment!.id,
        ndrId: "NDRS1001",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
      })
      .returning();

    ctx = {
      tenantId: tenant!.id,
      shipmentId: shipment!.id,
      ndrEventId: ndr!.id,
      awb: "DLVS1001",
    };
    fake.seedShipment(makeShipment("DLVS1001"));
  });

  afterEach(async () => {
    await pg.close();
  });

  it("achieves exactly one effect when response is dropped after TMS apply (GET before resend)", async () => {
    fake.queueFault({ target: "reattempt", kind: "apply_then_drop_response" });

    const res = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "reattempt",
        payload: { date: "2026-12-28", slot: "morning", note: "retry" },
        requestedBy: "bot",
      },
    );

    expect(res.status).toBe("succeeded");
    expect(res.verified).toBe(true);
    expect(res.operation.attempts).toBe(1);

    const postCalls = fake.calls.filter((c) => c.op === "reattempt");
    const getCalls = fake.calls.filter((c) => c.op === "getShipment");
    expect(postCalls).toHaveLength(1);
    expect(getCalls).toHaveLength(1);

    const stored = fake.getStoredShipment("DLVS1001")!;
    expect(stored.status).toBe("REATTEMPT_SCHEDULED");
    expect(stored.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")).toHaveLength(1);
  });

  it("recovers from 500x2 and timeout_before_apply using the exact same Idempotency-Key", async () => {
    fake.queueFault({ target: "reattempt", kind: "http", status: 500 });
    fake.queueFault({ target: "reattempt", kind: "timeout_before_apply" });

    const res = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "reattempt",
        payload: { date: "2026-12-28", slot: "evening", note: "evening ok" },
        requestedBy: "bot",
      },
    );

    expect(res.status).toBe("succeeded");
    expect(res.operation.attempts).toBe(3);

    const keys = new Set(fake.calls.filter((c) => c.op === "reattempt").map((c) => c.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(fake.getStoredShipment("DLVS1001")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")).toHaveLength(1);
  });

  it("produces exactly one operation and one TMS effect under 10 concurrent identical requests", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        executeOperation(
          {
            db,
            tms: fake,
            now: () => new Date(),
            pollIntervalMs: 5,
          },
          {
            ...ctx,
            apiKey: "test-key",
            opType: "reattempt",
            payload: { date: "2026-12-28", slot: "afternoon", note: "concurrent" },
            requestedBy: "bot",
          },
        ),
      ),
    );

    for (const r of results) {
      expect(r.status).toBe("succeeded");
      expect(r.verified).toBe(true);
    }

    const opRows = await db.select().from(schema.tmsOperations);
    expect(opRows).toHaveLength(1);
    expect(fake.calls.filter((c) => c.op === "reattempt")).toHaveLength(1);
    expect(fake.getStoredShipment("DLVS1001")?.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")).toHaveLength(1);
  });

  it("reconciles an in_flight row older than 60 s via GET first without resending if already applied", async () => {
    const staleAt = new Date(nowMs - 90_000);
    const idempotencyKey = "stale-key-123";

    // Simulate crashed function: applied in TMS before process died, DB stuck in_flight > 60s
    await fake.postReattempt(
      { tenantId: ctx.tenantId, apiKey: "test-key" },
      ctx.awb,
      { date: "2026-12-28", slot: "morning", note: "crashed" },
      idempotencyKey,
    );
    fake.calls = []; // reset call counter to observe reconciliation behavior

    const [staleOp] = await db
      .insert(schema.tmsOperations)
      .values({
        tenantId: ctx.tenantId,
        shipmentId: ctx.shipmentId,
        ndrEventId: ctx.ndrEventId,
        opType: "reattempt",
        opClass: "disposition",
        payload: { date: "2026-12-28", slot: "morning", note: "crashed" },
        idempotencyKey,
        status: "in_flight",
        attempts: 1,
        attemptLog: [],
        requestedBy: "bot",
        createdAt: staleAt,
        updatedAt: staleAt,
      })
      .returning();

    const reconciled = await reconcileOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      staleOp!.id,
      ctx.awb,
      "test-key",
    );

    expect(reconciled.status).toBe("succeeded");
    expect(reconciled.verified).toBe(true);
    expect(fake.calls.filter((c) => c.op === "getShipment")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.op === "reattempt")).toHaveLength(0);
  });

  it("honours 429 Retry-After, updates blocked_until, and resends with the same key", async () => {
    fake.queueFault({ target: "reattempt", kind: "rate_limit", retryAfterSec: 3 });

    const res = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "reattempt",
        payload: { date: "2026-12-28", slot: "morning", note: "after 429" },
        requestedBy: "bot",
      },
    );

    expect(res.status).toBe("succeeded");
    expect(sleepCalls).toContain(3000);
    const [tenant] = await db
      .select()
      .from(schema.tenants)
      .where(eq(schema.tenants.id, ctx.tenantId));
    expect(tenant?.blockedUntil).not.toBeNull();
    const keys = new Set(fake.calls.filter((c) => c.op === "reattempt").map((c) => c.idempotencyKey));
    expect(keys.size).toBe(1);
  });

  it("marks 422 failed, allows a corrected payload with a new key, and blocks reusing an active key for a different payload", async () => {
    // Attempt Sunday -> 422 SUNDAY
    const failed = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "reattempt",
        payload: { date: "2026-12-27", slot: "morning", note: "sunday" },
        requestedBy: "bot",
      },
    );
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("SUNDAY");

    // Corrected payload (Monday) succeeds with a brand-new idempotency key
    const fixed = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "reattempt",
        payload: { date: "2026-12-28", slot: "morning", note: "monday" },
        requestedBy: "bot",
      },
    );
    expect(fixed.status).toBe("succeeded");
    expect(fixed.operation.id).not.toBe(failed.operation.id);
    expect(fixed.operation.idempotencyKey).not.toBe(failed.operation.idempotencyKey);

    // Attempting a different disposition payload on the same non-failed NDR must be refused
    await expect(
      executeOperation(
        { db, tms: fake, now: advanceClock, sleep: fakeSleep },
        {
          ...ctx,
          apiKey: "test-key",
          opType: "reattempt",
          payload: { date: "2026-12-28", slot: "afternoon", note: "change" },
          requestedBy: "bot",
        },
      ),
    ).rejects.toBeInstanceOf(OperationPayloadConflictError);
  });

  it("verifies address, payment_mode (PREPAID_PENDING), and opt_out despite status remaining NDR", async () => {
    const addrRes = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "address",
        payload: { line1: "Flat 42, Residency", landmark: "Gate", city: "Mumbai", pincode: "400013" },
        requestedBy: "bot",
      },
    );
    expect(addrRes.status).toBe("succeeded");
    expect(fake.getStoredShipment("DLVS1001")?.status).toBe("NDR");

    const payRes = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "payment_mode",
        payload: { mode: "prepaid" },
        requestedBy: "bot",
      },
    );
    expect(payRes.status).toBe("succeeded");
    expect(fake.getStoredShipment("DLVS1001")?.payment_mode).toBe("PREPAID_PENDING");
    expect(fake.getStoredShipment("DLVS1001")?.status).toBe("NDR");

    const optRes = await executeOperation(
      { db, tms: fake, now: advanceClock, sleep: fakeSleep },
      {
        ...ctx,
        apiKey: "test-key",
        opType: "opt_out",
        payload: {},
        requestedBy: "bot",
      },
    );
    expect(optRes.status).toBe("succeeded");
    expect(fake.getStoredShipment("DLVS1001")?.opted_out).toBe(true);
    expect(fake.getStoredShipment("DLVS1001")?.status).toBe("NDR");
  });
});
