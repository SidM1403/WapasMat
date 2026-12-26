import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLlmClassifier } from "@/ai/llm";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import {
  LeaseBusyError,
  processConversationTurn,
  startOrReuseEvalConversation,
} from "@/server/orchestrator";
import { FakeTmsClient } from "@/tms/fake";
import { TmsAuthError, type TmsNdrItem, type TmsShipment } from "@/tms/schemas";

const TEST_ENC_KEY = randomBytes(32).toString("hex");
const TEST_PEPPER = "test-pepper-0123456789";

const mockState = {
  db: null as DbClient | null,
  tms: null as FakeTmsClient | null,
  evalEnabled: true,
};

vi.mock("@/db/client", () => ({
  getDb: () => mockState.db,
}));

vi.mock("@/server/env", () => ({
  getEnv: () => ({
    DATABASE_URL: "postgresql://postgres:x@localhost:5432/test",
    DIRECT_URL: "",
    TMS_BASE_URL: "https://tms.example",
    TMS_API_KEY: "",
    LLM_PROVIDER: "google",
    LLM_MODEL: "gemini-3.1-flash-lite",
    GEMINI_API_KEY: "",
    APP_ENC_KEY: TEST_ENC_KEY,
    HASH_PEPPER: TEST_PEPPER,
    SESSION_SECRET: "test-session-dummy-value",
    CRON_SECRET: "test-cron-dummy-value",
    WEBHOOK_SECRET: "test-webhook-dummy-value",
    APP_URL: "http://localhost:3000",
    EVAL_HOOKS_ENABLED: mockState.evalEnabled,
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
  },
}));

import { POST as postEvalConversations } from "@/app/api/eval/conversations/route";
import { POST as postEvalMessage } from "@/app/api/eval/conversations/[id]/messages/route";

function seedNdrAndShipment(
  fake: FakeTmsClient,
  awb: string,
  reasonCode: string,
  phone: string,
  preferredLanguage: string | null = "en",
  courierRemark: string | null = null,
) {
  const ndr: TmsNdrItem = {
    ndr_id: `NDR_${awb}`,
    awb,
    brand: "Wakefit",
    reason_code: reasonCode,
    courier_remark: courierRemark,
    attempt_no: 1,
    attempted_at: "2026-12-28T09:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    customer: { name: "Test User", phone, preferred_language: preferredLanguage },
    address: { line1: "108 Civil Lines", city: "Mumbai", pincode: "400013" },
    items: [{ sku: "SKU1", name: "Kurta", qty: 1 }],
  };
  const ship: TmsShipment = {
    awb,
    brand: "Wakefit",
    status: "NDR",
    payment_mode: "COD",
    cod_amount: 499,
    address: { line1: "108 Civil Lines", city: "Mumbai", pincode: "400013" },
    next_attempt: null,
    opted_out: false,
    timeline: [{ at: "2026-12-28T09:00:00.000Z", event: "DELIVERY_FAILED", detail: reasonCode }],
  };
  fake.seedNdrs([ndr]);
  fake.seedShipment(ship);
  fake.seedPincode("400013", true, true);
}

describe("eval hooks & orchestrator integration (PGlite + FakeTmsClient)", () => {
  let pg: PGlite;
  let db: DbClient;
  let fake: FakeTmsClient;

  beforeEach(async () => {
    pg = new PGlite();
    const pgliteDb = drizzle(pg, { schema });
    await migrate(pgliteDb, { migrationsFolder: "./drizzle" });
    db = pgliteDb as unknown as DbClient;
    fake = new FakeTmsClient(() => new Date("2026-12-28T10:00:00+05:30"));
    mockState.db = db;
    mockState.tms = fake;
    mockState.evalEnabled = true;
  });

  afterEach(async () => {
    await pg.close();
  });

  it("returns 404 when EVAL_HOOKS_ENABLED is false and enforces request validation", async () => {
    mockState.evalEnabled = false;
    const reqOff = new NextRequest("http://localhost/api/eval/conversations", {
      method: "POST",
      body: JSON.stringify({ awb: "DLV1", tms_api_key: "key-1" }),
    });
    const resOff = await postEvalConversations(reqOff);
    expect(resOff.status).toBe(404);

    mockState.evalEnabled = true;
    const badReq = new NextRequest("http://localhost/api/eval/conversations", {
      method: "POST",
      body: JSON.stringify({ awb: "" }),
    });
    expect((await postEvalConversations(badReq)).status).toBe(400);

    const missingAwbReq = new NextRequest("http://localhost/api/eval/conversations", {
      method: "POST",
      body: JSON.stringify({ awb: "MISSING_AWB", tms_api_key: "key-1" }),
    });
    expect((await postEvalConversations(missingAwbReq)).status).toBe(404);
  });

  it("runs reattempt turn through HTTP routes and finishes verified TMS write before returning", async () => {
    seedNdrAndShipment(fake, "DLV_HOOK_1", "CUSTOMER_NOT_REACHABLE", "9100000001", "en");
    fake.queueFault({ target: "reattempt", kind: "apply_then_drop_response" });

    const startReq = new NextRequest("http://localhost/api/eval/conversations", {
      method: "POST",
      body: JSON.stringify({ awb: "DLV_HOOK_1", tms_api_key: "tenant-key-1" }),
    });
    const startRes = await postEvalConversations(startReq);
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as {
      conversation_id: string;
      messages: Array<{ text: string }>;
    };
    expect(startBody.conversation_id).toBeTruthy();
    expect(startBody.messages).toHaveLength(1);

    // Calling start again reuses the same active conversation
    const startRes2 = await postEvalConversations(
      new NextRequest("http://localhost/api/eval/conversations", {
        method: "POST",
        body: JSON.stringify({ awb: "DLV_HOOK_1", tms_api_key: "tenant-key-1" }),
      }),
    );
    const startBody2 = (await startRes2.json()) as { conversation_id: string };
    expect(startBody2.conversation_id).toBe(startBody.conversation_id);

    const t1 = await postEvalMessage(
      new NextRequest(`http://localhost/api/eval/conversations/${startBody.conversation_id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "Deliver day after tomorrow morning" }),
      }),
      { params: Promise.resolve({ id: startBody.conversation_id }) },
    );
    expect(t1.status).toBe(200);

    const t2 = await postEvalMessage(
      new NextRequest(`http://localhost/api/eval/conversations/${startBody.conversation_id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "Yes, correct" }),
      }),
      { params: Promise.resolve({ id: startBody.conversation_id }) },
    );
    expect(t2.status).toBe(200);
    const t2Body = (await t2.json()) as { messages: Array<{ text: string }> };
    expect(t2Body.messages[0]?.text).toContain("Done.");

    const stored = fake.getStoredShipment("DLV_HOOK_1")!;
    expect(stored.status).toBe("REATTEMPT_SCHEDULED");
    expect(stored.timeline.filter((e) => e.event === "REATTEMPT_SCHEDULED")).toHaveLength(1);
  });

  it("blocks STOP locally first even if TMS opt-out drops, then silences future messages", async () => {
    seedNdrAndShipment(fake, "DLV_STOP_1", "CUSTOMER_NOT_REACHABLE", "9200000002", "en");
    fake.queueFault({ target: "opt_out", kind: "http", status: 500 });
    fake.queueFault({ target: "opt_out", kind: "http", status: 500 });
    fake.queueFault({ target: "opt_out", kind: "http", status: 500 });
    fake.queueFault({ target: "opt_out", kind: "http", status: 500 });

    const started = await startOrReuseEvalConversation(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { awb: "DLV_STOP_1", tmsApiKey: "tenant-key-stop" },
    );

    const stopRes = await processConversationTurn(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
        sleep: async () => {},
      },
      { conversationId: started.conversation_id, text: "STOP" },
    );
    expect(stopRes.messages).toHaveLength(1);

    // Local opt_outs block MUST hold even though TMS opt-out stayed unknown
    const optOutRows = await db.select().from(schema.optOuts);
    expect(optOutRows).toHaveLength(1);

    // Any subsequent inbound message gets []
    const followUp = await postEvalMessage(
      new NextRequest(`http://localhost/api/eval/conversations/${started.conversation_id}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "Deliver tomorrow" }),
      }),
      { params: Promise.resolve({ id: started.conversation_id }) },
    );
    expect(followUp.status).toBe(200);
    expect(await followUp.json()).toEqual({ messages: [] });
  });

  it("maps 401 from TMS and 409 when conversation lease is busy", async () => {
    fake.queueFault({ target: "listNdrs", kind: "auth", status: 401 });
    const authRes = await postEvalConversations(
      new NextRequest("http://localhost/api/eval/conversations", {
        method: "POST",
        body: JSON.stringify({ awb: "DLV_AUTH", tms_api_key: "bad-key" }),
      }),
    );
    expect(authRes.status).toBe(401);

    seedNdrAndShipment(fake, "DLV_LEASE", "CUSTOMER_NOT_REACHABLE", "9300000003", "en");
    const started = await startOrReuseEvalConversation(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { awb: "DLV_LEASE", tmsApiKey: "tenant-key-lease" },
    );

    // Hold lease artificially in the future
    await db
      .update(schema.conversations)
      .set({ leaseUntil: new Date(Date.now() + 60_000) })
      .where(eq(schema.conversations.id, started.conversation_id));

    await expect(
      processConversationTurn(
        {
          db,
          tms: fake,
          appEncKey: TEST_ENC_KEY,
          hashPepper: TEST_PEPPER,
          reminderDelayMinutes: 2,
          escalateAfterMinutes: 4,
          leaseWaitTimeoutMs: 50,
          sleep: async (ms) => new Promise((r) => setTimeout(r, ms)),
        },
        { conversationId: started.conversation_id, text: "tomorrow morning" },
      ),
    ).rejects.toBeInstanceOf(LeaseBusyError);

    expect(new TmsAuthError(401).status).toBe(401);
  });

  it("continues chat cleanly on rules when the LLM fails or hits 429 quota", async () => {
    const fixedNow = () => new Date("2026-12-28T10:00:00+05:30");
    seedNdrAndShipment(fake, "DLV_LLM_FAIL", "CUSTOMER_NOT_REACHABLE", "9300000004", "en");
    const started = await startOrReuseEvalConversation(
      {
        db,
        tms: fake,
        now: fixedNow,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { awb: "DLV_LLM_FAIL", tmsApiKey: "tenant-key-llm-fail" },
    );

    const failingClassifier = createLlmClassifier({
      db,
      conversationId: started.conversation_id,
      apiKey: "k",
      model: "gemini-3.1-flash-lite",
      client: {
        generateContent: async () => {
          throw Object.assign(new Error("Quota exceeded"), { status: 429 });
        },
      },
    });

    const t1 = await processConversationTurn(
      {
        db,
        tms: fake,
        now: fixedNow,
        classify: failingClassifier,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { conversationId: started.conversation_id, text: "hmm maybe later" },
    );
    expect(t1.messages).toHaveLength(1);

    const llmCallRows = await db.select().from(schema.llmCalls);
    expect(llmCallRows).toHaveLength(1);
    expect(llmCallRows[0]!.ok).toBe(false);

    const t2 = await processConversationTurn(
      {
        db,
        tms: fake,
        now: fixedNow,
        classify: failingClassifier,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { conversationId: started.conversation_id, text: "tomorrow morning" },
    );
    expect(t2.messages).toHaveLength(1);

    const t3 = await processConversationTurn(
      {
        db,
        tms: fake,
        now: fixedNow,
        classify: failingClassifier,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
      },
      { conversationId: started.conversation_id, text: "Yes, confirm" },
    );
    expect(t3.messages).toHaveLength(1);
    expect(fake.getStoredShipment("DLV_LLM_FAIL")!.status).toBe("REATTEMPT_SCHEDULED");
  });
});
