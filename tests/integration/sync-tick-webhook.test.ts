import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import type { Sql } from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/server/auth";
import { hashPhone } from "@/server/crypto";
import {
  processConversationTurn,
  startConversationForNdr,
  startOrReuseEvalConversation,
  upsertNdrAndShipment,
} from "@/server/orchestrator";
import { runTick } from "@/server/tick";
import { FakeTmsClient } from "@/tms/fake";
import type { TmsNdrItem, TmsShipment } from "@/tms/schemas";
import { ensurePrimaryTenant, syncNdrPages } from "@/tms/sync";

const TEST_ENC_KEY = randomBytes(32).toString("hex");
const TEST_PEPPER = "test-pepper-dummy-value";
const TEST_SESSION_SECRET = "test-session-dummy-value";
const TEST_CRON_SECRET = "test-cron-dummy-value";
const TEST_PRIMARY_KEY = "tms_test_primary_dummy_key";

const mockState = {
  db: null as DbClient | null,
  tms: null as FakeTmsClient | null,
};

vi.mock("@/db/client", () => ({
  getDb: () => mockState.db,
  getPgClient: () => null,
}));

vi.mock("@/server/env", () => ({
  getEnv: () => ({
    DATABASE_URL: "postgresql://postgres:x@localhost:5432/test",
    DIRECT_URL: "",
    TMS_BASE_URL: "https://tms.example",
    TMS_API_KEY: TEST_PRIMARY_KEY,
    LLM_PROVIDER: "google",
    LLM_MODEL: "gemini-3.1-flash-lite",
    GEMINI_API_KEY: "",
    APP_ENC_KEY: TEST_ENC_KEY,
    HASH_PEPPER: TEST_PEPPER,
    SESSION_SECRET: TEST_SESSION_SECRET,
    CRON_SECRET: TEST_CRON_SECRET,
    WEBHOOK_SECRET: "test-webhook-dummy-value",
    APP_URL: "http://localhost:3000",
    EVAL_HOOKS_ENABLED: true,
    REMINDER_DELAY_MINUTES: 2,
    ESCALATE_AFTER_MINUTES: 4,
  }),
}));

vi.mock("@/tms/client", () => ({
  HttpTmsClient: class {
    listNdrs(...args: Parameters<FakeTmsClient["listNdrs"]>) {
      return mockState.tms!.listNdrs(...args);
    }
    getShipment(...args: Parameters<FakeTmsClient["getShipment"]>) {
      return mockState.tms!.getShipment(...args);
    }
    checkPincode(...args: Parameters<FakeTmsClient["checkPincode"]>) {
      return mockState.tms!.checkPincode(...args);
    }
    postReattempt(...args: Parameters<FakeTmsClient["postReattempt"]>) {
      return mockState.tms!.postReattempt(...args);
    }
    postAddress(...args: Parameters<FakeTmsClient["postAddress"]>) {
      return mockState.tms!.postAddress(...args);
    }
    postPaymentMode(...args: Parameters<FakeTmsClient["postPaymentMode"]>) {
      return mockState.tms!.postPaymentMode(...args);
    }
    postRto(...args: Parameters<FakeTmsClient["postRto"]>) {
      return mockState.tms!.postRto(...args);
    }
    postOptOut(...args: Parameters<FakeTmsClient["postOptOut"]>) {
      return mockState.tms!.postOptOut(...args);
    }
    registerWebhook(...args: Parameters<FakeTmsClient["registerWebhook"]>) {
      return mockState.tms!.registerWebhook(...args);
    }
  },
}));

import { POST as postTick } from "@/app/api/internal/tick/route";
import { POST as postSync } from "@/app/api/sync/route";
import { GET as getSyncStatus } from "@/app/api/sync/status/route";
import { POST as postWebhook } from "@/app/api/webhooks/tms/[secret]/route";

function makeNdr(
  awb: string,
  phone: string,
  reasonCode = "CUSTOMER_NOT_REACHABLE",
  preferredLanguage: string | null = "en",
  attemptedAt = "2026-12-28T09:00:00.000Z",
): { ndr: TmsNdrItem; shipment: TmsShipment } {
  const ndr: TmsNdrItem = {
    ndr_id: `NDR_${awb}`,
    awb,
    brand: "Wakefit",
    reason_code: reasonCode,
    courier_remark: "Phone switched off",
    attempt_no: 1,
    attempted_at: attemptedAt,
    payment_mode: "COD",
    cod_amount: 499,
    status: "open",
    customer: {
      name: "Test User",
      phone,
      preferred_language: preferredLanguage,
    },
    address: { line1: "10 Road", city: "Mumbai", pincode: "400013" },
    items: [{ sku: "SKU1", name: "Item", qty: 1 }],
  };
  const shipment: TmsShipment = {
    awb,
    brand: "Wakefit",
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 499,
    address: { line1: "10 Road", city: "Mumbai", pincode: "400013" },
    next_attempt: null,
    opted_out: false,
    timeline: [{ at: "2026-12-28T09:00:00.000Z", event: "DELIVERY_FAILED", detail: reasonCode }],
  };
  return { ndr, shipment };
}

describe("Phase P6: sync, webhook, tick, advisory lock & STOP isolation", () => {
  let pg: PGlite;
  let db: DbClient;
  let fake: FakeTmsClient;

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as DbClient;
    await migrate(drizzle(pg, { schema }), { migrationsFolder: "./drizzle" });
    fake = new FakeTmsClient(() => new Date("2026-12-28T10:00:00+05:30"));
    mockState.db = db;
    mockState.tms = fake;
  });

  afterEach(async () => {
    mockState.db = null;
    mockState.tms = null;
    await pg.close();
  });

  it("two concurrent ticks send only one reminder via atomic reminder_sent_at update, then escalate when unanswered", async () => {
    const startAt = new Date("2026-12-28T10:00:00+05:30");
    const item = makeNdr("DLV_TICK_1", "9800000001");
    fake.seedNdrs([item.ndr]);
    fake.seedShipment(item.shipment);

    const primary = await ensurePrimaryTenant(db, {
      tmsApiKey: TEST_PRIMARY_KEY,
      appEncKey: TEST_ENC_KEY,
      now: () => startAt,
    });
    expect(primary).not.toBeNull();
    await db
      .update(schema.syncState)
      .set({ lastCompletedAt: startAt })
      .where(eq(schema.syncState.tenantId, primary!.id));

    const upserted = await upsertNdrAndShipment(db, {
      tenantId: primary!.id,
      ndrItem: item.ndr,
      tmsShipment: item.shipment,
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      now: startAt,
      source: "webhook",
    });

    const started = await startConversationForNdr(
      {
        db,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      {
        tenantId: primary!.id,
        shipment: upserted.shipment,
        ndrEvent: upserted.ndrEvent,
        channel: "web",
        actor: "webhook",
        now: startAt,
      },
    );

    // At +3 minutes (past reminderDueAt=2m, before escalateAt=4m), run two ticks concurrently!
    const reminderTime = new Date(startAt.getTime() + 3 * 60_000);
    const [r1, r2] = await Promise.all([
      runTick({
        db,
        tms: fake,
        pgSql: null,
        now: () => reminderTime,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        tmsApiKey: TEST_PRIMARY_KEY,
        maxSyncPages: 0,
      }),
      runTick({
        db,
        tms: fake,
        pgSql: null,
        now: () => reminderTime,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        tmsApiKey: TEST_PRIMARY_KEY,
        maxSyncPages: 0,
      }),
    ]);

    expect(r1.reminders + r2.reminders).toBe(1);

    const reminderMsgs = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, started.conversationId));
    expect(reminderMsgs).toHaveLength(2); // 1 opener + exactly 1 reminder

    // At +5 minutes (past escalateAt=4m), tick escalates unanswered conversation
    const escalateTime = new Date(startAt.getTime() + 5 * 60_000);
    const escRun = await runTick({
      db,
      tms: fake,
      pgSql: null,
      now: () => escalateTime,
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      tmsApiKey: TEST_PRIMARY_KEY,
      maxSyncPages: 0,
    });
    expect(escRun.escalations).toBe(1);

    const [conv] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, started.conversationId));
    expect(conv?.state).toBe("ESCALATED");
    expect(conv?.escalationReason).toBe("no_reply");
  });

  it("ignores eval tenants for background sync, reminders, and escalations except finishing their own pending writes", async () => {
    const startAt = new Date("2026-12-28T10:00:00+05:30");
    const primary = (await ensurePrimaryTenant(db, {
      tmsApiKey: TEST_PRIMARY_KEY,
      appEncKey: TEST_ENC_KEY,
      now: () => startAt,
    }))!;
    await db
      .update(schema.syncState)
      .set({ lastCompletedAt: startAt })
      .where(eq(schema.syncState.tenantId, primary.id));

    const evalItem = makeNdr("DLV_EVAL_ISOLATED", "9800000099");
    fake.seedNdrs([evalItem.ndr]);
    fake.seedShipment(evalItem.shipment);

    const evalConv = await startOrReuseEvalConversation(
      {
        db,
        tms: fake,
        now: () => startAt,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { awb: "DLV_EVAL_ISOLATED", tmsApiKey: "eval-sandbox-key-only" },
    );
    fake.calls = [];

    // Spy on which tenantIds hit TMS during tick
    const seenTmsTenantIds: string[] = [];
    const origListNdrs = fake.listNdrs.bind(fake);
    const listSpy = vi.spyOn(fake, "listNdrs").mockImplementation((ctx, params) => {
      seenTmsTenantIds.push(ctx.tenantId);
      return origListNdrs(ctx, params);
    });

    // Past both reminder (2m) and escalate (4m) windows: tick must send 0 reminders, 0 escalations, and sync only primary!
    const later = new Date(startAt.getTime() + 6 * 60_000);
    const res1 = await runTick({
      db,
      tms: fake,
      pgSql: null,
      now: () => later,
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      tmsApiKey: TEST_PRIMARY_KEY,
      maxSyncPages: 1,
    });
    expect(res1.reminders).toBe(0);
    expect(res1.escalations).toBe(0);
    expect(seenTmsTenantIds).toEqual([primary.id]);

    const evalMsgs = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, evalConv.conversation_id));
    expect(evalMsgs).toHaveLength(1); // Only initial opener, zero background reminders

    listSpy.mockRestore();

    // Now simulate an eval tenant having its own pending `unknown` TMS operation -> tick reconciles it!
    const [evalConvRow] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, evalConv.conversation_id));
    await db
      .update(schema.conversations)
      .set({
        state: "EXECUTING",
        pendingAction: { type: "reattempt", payload: { date: "2026-12-29", slot: "morning", note: "" } },
      })
      .where(eq(schema.conversations.id, evalConvRow!.id));

    const updatedShip = fake.getStoredShipment("DLV_EVAL_ISOLATED")!;
    updatedShip.status = "REATTEMPT_SCHEDULED";
    updatedShip.next_attempt = { date: "2026-12-29", slot: "morning" };
    fake.seedShipment(updatedShip);

    await db.insert(schema.tmsOperations).values({
      tenantId: evalConvRow!.tenantId,
      shipmentId: evalConvRow!.shipmentId,
      ndrEventId: evalConvRow!.ndrEventId,
      conversationId: evalConvRow!.id,
      opType: "reattempt",
      opClass: "disposition",
      payload: { date: "2026-12-29", slot: "morning", note: "" },
      idempotencyKey: "eval-pending-write-key",
      status: "unknown",
      attempts: 1,
      attemptLog: [],
      requestedBy: "bot",
      nextRetryAt: new Date(later.getTime() - 1000),
      createdAt: later,
      updatedAt: later,
    });

    const res2 = await runTick({
      db,
      tms: fake,
      pgSql: null,
      now: () => new Date(later.getTime() + 5000),
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      tmsApiKey: TEST_PRIMARY_KEY,
      maxSyncPages: 0,
    });
    expect(res2.reconciled).toBe(1);

    const [doneConv] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, evalConv.conversation_id));
    expect(doneConv?.state).toBe("RESOLVED");
  });

  it("skips tick execution immediately when advisory lock is already held", async () => {
    let released = false;
    const fakeReserved = Object.assign(
      async () => [{ acquired: false }],
      {
        release: () => {
          released = true;
        },
      },
    );
    const fakeSql = {
      reserve: async () => fakeReserved,
    } as unknown as Sql;

    const res = await runTick({
      db,
      tms: fake,
      pgSql: fakeSql,
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      tmsApiKey: TEST_PRIMARY_KEY,
    });
    expect(res.skipped).toBe(true);
    expect(released).toBe(true);
  });

  it("backfill never starts conversations (even if a historical item surfaces after backfill ends) while newly arrived NDRs do", async () => {
    const syncStart = new Date("2026-12-28T10:00:00+05:30");
    // Historical events created before primary tenant existed
    const backfillA = makeNdr("DLV_BF_1", "9800000011", "CUSTOMER_NOT_REACHABLE", "en", "2026-12-26T09:00:00.000Z");
    const backfillB = makeNdr("DLV_BF_2", "9800000012", "CUSTOMER_NOT_REACHABLE", "en", "2026-12-27T09:00:00.000Z");
    fake.seedNdrs([backfillA.ndr, backfillB.ndr]);
    fake.seedShipment(backfillA.shipment);
    fake.seedShipment(backfillB.shipment);

    const primary = await ensurePrimaryTenant(db, {
      tmsApiKey: TEST_PRIMARY_KEY,
      appEncKey: TEST_ENC_KEY,
      now: () => syncStart,
    });
    expect(primary).not.toBeNull();

    // First cycle is backfill (lastCompletedAt is null) -> 0 conversations started!
    const bfRes = await syncNdrPages(
      {
        db,
        tms: fake,
        now: () => syncStart,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
      },
      primary!,
      { maxPages: 5 },
    );
    expect(bfRes.pagesProcessed).toBe(1);
    expect(bfRes.upserted).toBe(2);
    expect(bfRes.outreachStarted).toBe(0);
    expect(bfRes.completedCycle).toBe(true);

    const convsAfterBackfill = await db.select().from(schema.conversations);
    expect(convsAfterBackfill).toHaveLength(0);

    // Cycle 2 (after backfill completed):
    // - lateBackfill has attempted_at BEFORE tenant creation (e.g. shifted across pages) -> must NOT start outreach
    // - newlyArrived has attempted_at AFTER tenant creation -> MUST start outreach
    const lateBackfill = makeNdr("DLV_BF_LATE", "9800000014", "CUSTOMER_NOT_REACHABLE", "en", "2026-12-27T18:00:00.000Z");
    const newlyArrived = makeNdr("DLV_NEW_3", "9800000013", "CUSTOMER_NOT_REACHABLE", "en", "2026-12-28T05:00:00.000Z");
    fake.seedNdrs([backfillA.ndr, backfillB.ndr, lateBackfill.ndr, newlyArrived.ndr]);
    fake.seedShipment(lateBackfill.shipment);
    fake.seedShipment(newlyArrived.shipment);

    const incRes = await syncNdrPages(
      {
        db,
        tms: fake,
        now: () => new Date("2026-12-28T10:35:00+05:30"),
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
      },
      primary!,
      { maxPages: 5 },
    );
    expect(incRes.upserted).toBe(4);
    expect(incRes.outreachStarted).toBe(1);

    const convsAfterInc = await db.select().from(schema.conversations);
    expect(convsAfterInc).toHaveLength(1);
  });

  it("duplicate webhook creates one event & one conversation, and STOP silences future NDRs", async () => {
    const primary = await ensurePrimaryTenant(db, {
      tmsApiKey: TEST_PRIMARY_KEY,
      appEncKey: TEST_ENC_KEY,
    });
    const secret = primary!.webhookSecret!;

    // Wrong secret -> 404
    const badRes = await postWebhook(
      new NextRequest("http://localhost/api/webhooks/tms/wrong-secret-value", {
        method: "POST",
        body: JSON.stringify({ awb: "DLV_WH_1" }),
      }),
      { params: Promise.resolve({ secret: "wrong-secret-value" }) },
    );
    expect(badRes.status).toBe(404);

    const item = makeNdr("DLV_WH_1", "9811111111");
    fake.seedNdrs([item.ndr]);
    fake.seedShipment(item.shipment);

    // First webhook + duplicate webhook for same NDR
    const r1 = await postWebhook(
      new NextRequest(`http://localhost/api/webhooks/tms/${secret}`, {
        method: "POST",
        body: JSON.stringify({ event: "ndr.created", awb: "DLV_WH_1" }),
      }),
      { params: Promise.resolve({ secret }) },
    );
    const r2 = await postWebhook(
      new NextRequest(`http://localhost/api/webhooks/tms/${secret}`, {
        method: "POST",
        body: JSON.stringify({ event: "ndr.created", awb: "DLV_WH_1" }),
      }),
      { params: Promise.resolve({ secret }) },
    );
    expect(r1.status).toBe(202);
    expect(r2.status).toBe(202);

    const ndrRows = await db.select().from(schema.ndrEvents);
    expect(ndrRows).toHaveLength(1);
    const convRows = await db.select().from(schema.conversations);
    expect(convRows).toHaveLength(1);
    const msgRows = await db.select().from(schema.messages);
    expect(msgRows).toHaveLength(1); // Only 1 opener sent

    // Customer says STOP -> blocks locally, calls TMS opt-out, future messages return []
    const stopRes = await processConversationTurn(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
      },
      { conversationId: convRows[0]!.id, text: "STOP" },
    );
    expect(stopRes.messages).toHaveLength(1);
    expect(fake.getStoredShipment("DLV_WH_1")?.opted_out).toBe(true);

    const followUp = await processConversationTurn(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
      },
      { conversationId: convRows[0]!.id, text: "Actually deliver tomorrow" },
    );
    expect(followUp.messages).toEqual([]);

    // Even a new NDR webhook for the same opted-out phone produces zero outbound messages
    const secondNdr = makeNdr("DLV_WH_2", "9811111111");
    fake.seedNdrs([item.ndr, secondNdr.ndr]);
    fake.seedShipment(secondNdr.shipment);

    const r3 = await postWebhook(
      new NextRequest(`http://localhost/api/webhooks/tms/${secret}`, {
        method: "POST",
        body: JSON.stringify({ event: "ndr.created", awb: "DLV_WH_2" }),
      }),
      { params: Promise.resolve({ secret }) },
    );
    expect(r3.status).toBe(202);

    const allMsgs = await db.select().from(schema.messages);
    expect(allMsgs.filter((m) => m.direction === "outbound")).toHaveLength(2); // initial opener + STOP ack only
  });

  it("reconciles lost-response operation on tick and sends verified done reply", async () => {
    const t0 = new Date("2026-12-28T10:00:00+05:30");
    const tenant = (await ensurePrimaryTenant(db, {
      tmsApiKey: TEST_PRIMARY_KEY,
      appEncKey: TEST_ENC_KEY,
    }))!;
    await db
      .update(schema.syncState)
      .set({ lastCompletedAt: t0 })
      .where(eq(schema.syncState.tenantId, tenant.id));

    const item = makeNdr("DLV_REC_1", "9822222222");
    // Simulate TMS ALREADY applied the reattempt before response dropped
    item.shipment.status = "REATTEMPT_SCHEDULED";
    item.shipment.next_attempt = { date: "2026-12-29", slot: "morning" };
    fake.seedNdrs([item.ndr]);
    fake.seedShipment(item.shipment);

    const phoneHash = hashPhone("9822222222", TEST_PEPPER);
    const [ship] = await db
      .insert(schema.shipments)
      .values({
        tenantId: tenant.id,
        awb: "DLV_REC_1",
        brand: "Wakefit",
        phoneHash,
        line1: "10 Road",
        city: "Mumbai",
        pincode: "400013",
      })
      .returning();
    const [ndr] = await db
      .insert(schema.ndrEvents)
      .values({
        tenantId: tenant.id,
        shipmentId: ship!.id,
        ndrId: "NDR_DLV_REC_1",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
        status: "open",
      })
      .returning();
    const [conv] = await db
      .insert(schema.conversations)
      .values({
        tenantId: tenant.id,
        shipmentId: ship!.id,
        ndrEventId: ndr!.id,
        channel: "web",
        state: "EXECUTING",
        language: "en",
        slots: { date: "2026-12-29", slot: "morning" },
        pendingAction: {
          type: "reattempt",
          payload: { date: "2026-12-29", slot: "morning", note: "" },
        },
        createdAt: t0,
      })
      .returning();

    const [op] = await db
      .insert(schema.tmsOperations)
      .values({
        tenantId: tenant.id,
        shipmentId: ship!.id,
        ndrEventId: ndr!.id,
        conversationId: conv!.id,
        opType: "reattempt",
        opClass: "disposition",
        payload: { date: "2026-12-29", slot: "morning", note: "" },
        idempotencyKey: "k-reconcile-1",
        status: "unknown",
        attempts: 1,
        attemptLog: [],
        requestedBy: "bot",
        nextRetryAt: new Date(t0.getTime() - 1000),
        createdAt: t0,
        updatedAt: t0,
      })
      .returning();

    const tickRes = await runTick({
      db,
      tms: fake,
      pgSql: null,
      now: () => new Date(t0.getTime() + 5000),
      appEncKey: TEST_ENC_KEY,
      hashPepper: TEST_PEPPER,
      tmsApiKey: TEST_PRIMARY_KEY,
      maxSyncPages: 0,
    });
    expect(tickRes.reconciled).toBe(1);

    const [updatedOp] = await db
      .select()
      .from(schema.tmsOperations)
      .where(eq(schema.tmsOperations.id, op!.id));
    expect(updatedOp?.status).toBe("succeeded");

    const [updatedConv] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, conv!.id));
    expect(updatedConv?.state).toBe("RESOLVED");

    const outMsgs = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conv!.id));
    expect(outMsgs).toHaveLength(1);
    expect(outMsgs[0]?.templateKey).toBe("done.reattempt");
  });

  it("enforces bearer auth on /api/internal/tick and session+Origin auth on /api/sync and /api/sync/status", async () => {
    const item = makeNdr("DLV_ROUTE_1", "9833333333");
    fake.seedNdrs([item.ndr]);
    fake.seedShipment(item.shipment);

    const tickUnauth = await postTick(
      new NextRequest("http://localhost:3000/api/internal/tick", { method: "POST" }),
    );
    expect(tickUnauth.status).toBe(401);

    const tickOk = await postTick(
      new NextRequest("http://localhost:3000/api/internal/tick", {
        method: "POST",
        headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
      }),
    );
    expect(tickOk.status).toBe(200);
    const tickBody = await tickOk.json();
    expect(tickBody).toEqual({ reminders: 0, escalations: 0, reconciled: 0, pages: 1 });

    const syncUnauth = await postSync(
      new NextRequest("http://localhost:3000/api/sync", { method: "POST" }),
    );
    expect(syncUnauth.status).toBe(401);

    const statusUnauth = await getSyncStatus(
      new NextRequest("http://localhost:3000/api/sync/status", { method: "GET" }),
    );
    expect(statusUnauth.status).toBe(401);

    const token = createSessionToken(
      { agentId: "agent-1", email: "ops@wapasmat.local" },
      TEST_SESSION_SECRET,
    );

    const syncCrossOrigin = await postSync(
      new NextRequest("http://localhost:3000/api/sync", {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          origin: "https://evil.example",
        },
      }),
    );
    expect(syncCrossOrigin.status).toBe(403);

    const syncOk = await postSync(
      new NextRequest("http://localhost:3000/api/sync", {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          origin: "http://localhost:3000",
        },
      }),
    );
    expect(syncOk.status).toBe(200);
    const syncJson = await syncOk.json();
    expect(syncJson.status).toBe("completed");

    const statusOk = await getSyncStatus(
      new NextRequest("http://localhost:3000/api/sync/status", {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    );
    expect(statusOk.status).toBe(200);
    const statusJson = await statusOk.json();
    expect(statusJson.nextPage).toBe(1);
    expect(statusJson.lastCompletedAt).not.toBeNull();
    expect(statusJson.lastError).toBeNull();
  });
});
