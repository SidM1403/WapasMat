import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import { SESSION_COOKIE_NAME } from "@/server/auth";
import { log } from "@/server/log";
import { processConversationTurn } from "@/server/orchestrator";
import { FakeTmsClient } from "@/tms/fake";

const TEST_ENC_KEY = randomBytes(32).toString("hex");
const TEST_PEPPER = "test-pepper-p8-hardening-secret";
const TEST_SESSION_SECRET = "test-session-p8-secret-value";
const TEST_CRON_SECRET = "test-cron-p8-secret-value";
const TEST_PRIMARY_KEY = "tms_live_canary_primary_secret_key";

const mockState = {
  db: null as DbClient | null,
  tms: null as FakeTmsClient | null,
  evalEnabled: false,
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
    WEBHOOK_SECRET: "test-webhook-secret",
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
    createSandboxNdr(...args: Parameters<FakeTmsClient["createSandboxNdr"]>) {
      return mockState.tms!.createSandboxNdr(...args);
    }
  },
}));

import { POST as postLogin } from "@/app/api/auth/login/route";
import { POST as postLogout } from "@/app/api/auth/logout/route";
import { GET as getChat } from "@/app/api/chat/[token]/route";
import { POST as postChatMessage } from "@/app/api/chat/[token]/messages/route";
import { POST as postConvAction } from "@/app/api/conversations/[id]/actions/route";
import { POST as postConvClose } from "@/app/api/conversations/[id]/close/route";
import { POST as postConvMessage } from "@/app/api/conversations/[id]/messages/route";
import { POST as postConvRelease } from "@/app/api/conversations/[id]/release/route";
import { GET as getConvPoll } from "@/app/api/conversations/[id]/route";
import { POST as postConvTakeover } from "@/app/api/conversations/[id]/takeover/route";
import { POST as postDemoNdr } from "@/app/api/demo/ndr/route";
import { POST as postEvalConversations } from "@/app/api/eval/conversations/route";
import { POST as postEvalMessage } from "@/app/api/eval/conversations/[id]/messages/route";
import { POST as postInternalTick } from "@/app/api/internal/tick/route";
import { GET as getMetrics } from "@/app/api/metrics/route";
import { POST as postOutreachBatch } from "@/app/api/outreach/batch/route";
import { POST as postShipmentOutreach } from "@/app/api/shipments/[id]/outreach/route";
import { GET as getShipmentDetail } from "@/app/api/shipments/[id]/route";
import { GET as getShipments } from "@/app/api/shipments/route";
import { POST as postSync } from "@/app/api/sync/route";
import { GET as getSyncStatus } from "@/app/api/sync/status/route";
import { POST as postWebhook } from "@/app/api/webhooks/tms/[secret]/route";

function extractCookieHeader(resp: Response): string {
  const setCookie = resp.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  return match?.[1] ? `${SESSION_COOKIE_NAME}=${match[1]}` : "";
}

describe("Phase P8: Security, Private 401s, Logging Redaction, STOP & Takeover Hardening", () => {
  let pg: PGlite;
  let db: DbClient;
  let fake: FakeTmsClient;
  let sessionCookie: string;

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as DbClient;
    await migrate(drizzle(pg, { schema }), { migrationsFolder: "./drizzle" });
    fake = new FakeTmsClient();
    mockState.db = db;
    mockState.tms = fake;
    mockState.evalEnabled = false;

    const hash = await bcrypt.hash("P8Pass!123", 6);
    await db.insert(schema.agents).values({
      email: "p8@wapasmat.local",
      passwordHash: hash,
      name: "Fatima",
    });

    const loginResp = await postLogin(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.8.1" },
        body: JSON.stringify({ email: "p8@wapasmat.local", password: "P8Pass!123" }),
      }),
    );
    expect(loginResp.status).toBe(200);
    sessionCookie = extractCookieHeader(loginResp);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await pg.close();
  });

  it("returns 401 on every private route without login, 401 on tick without CRON_SECRET, and 404 on disabled eval & bad webhook", async () => {
    const sampleId = "00000000-0000-4000-8000-000000000001";
    const dummyCtx = { params: Promise.resolve({ id: sampleId }) };

    const checks = [
      postLogout(new NextRequest("http://localhost:3000/api/auth/logout", { method: "POST" })),
      getShipments(new NextRequest("http://localhost:3000/api/shipments")),
      getShipmentDetail(new NextRequest(`http://localhost:3000/api/shipments/${sampleId}`), dummyCtx),
      postShipmentOutreach(
        new NextRequest(`http://localhost:3000/api/shipments/${sampleId}/outreach`, { method: "POST" }),
        dummyCtx,
      ),
      postOutreachBatch(
        new NextRequest("http://localhost:3000/api/outreach/batch", {
          method: "POST",
          body: JSON.stringify({ ids: [sampleId] }),
        }),
      ),
      getConvPoll(new NextRequest(`http://localhost:3000/api/conversations/${sampleId}`), dummyCtx),
      postConvTakeover(
        new NextRequest(`http://localhost:3000/api/conversations/${sampleId}/takeover`, {
          method: "POST",
          body: JSON.stringify({ version: 0 }),
        }),
        dummyCtx,
      ),
      postConvRelease(
        new NextRequest(`http://localhost:3000/api/conversations/${sampleId}/release`, {
          method: "POST",
          body: JSON.stringify({ version: 0 }),
        }),
        dummyCtx,
      ),
      postConvMessage(
        new NextRequest(`http://localhost:3000/api/conversations/${sampleId}/messages`, {
          method: "POST",
          body: JSON.stringify({ text: "hello" }),
        }),
        dummyCtx,
      ),
      postConvAction(
        new NextRequest(`http://localhost:3000/api/conversations/${sampleId}/actions`, {
          method: "POST",
          body: JSON.stringify({ type: "rto", params: { reason: "test" }, version: 0 }),
        }),
        dummyCtx,
      ),
      postConvClose(
        new NextRequest(`http://localhost:3000/api/conversations/${sampleId}/close`, {
          method: "POST",
          body: JSON.stringify({ reason: "done", version: 0 }),
        }),
        dummyCtx,
      ),
      getMetrics(new NextRequest("http://localhost:3000/api/metrics")),
      postSync(new NextRequest("http://localhost:3000/api/sync", { method: "POST" })),
      getSyncStatus(new NextRequest("http://localhost:3000/api/sync/status")),
      postDemoNdr(
        new NextRequest("http://localhost:3000/api/demo/ndr", {
          method: "POST",
          body: JSON.stringify({ reason_code: "CUSTOMER_NOT_REACHABLE" }),
        }),
      ),
      postInternalTick(
        new NextRequest("http://localhost:3000/api/internal/tick", {
          method: "POST",
          headers: { authorization: "Bearer wrong-cron-secret" },
        }),
      ),
    ];

    const responses = await Promise.all(checks);
    for (const resp of responses) {
      expect(resp.status).toBe(401);
    }

    // Eval hooks disabled -> 404
    const eval1 = await postEvalConversations(
      new NextRequest("http://localhost:3000/api/eval/conversations", {
        method: "POST",
        body: JSON.stringify({ awb: "X", tms_api_key: "Y" }),
      }),
    );
    const eval2 = await postEvalMessage(
      new NextRequest(`http://localhost:3000/api/eval/conversations/${sampleId}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "hi" }),
      }),
      dummyCtx,
    );
    expect(eval1.status).toBe(404);
    expect(eval2.status).toBe(404);

    // Unknown webhook secret -> 404
    const badWh = await postWebhook(
      new NextRequest("http://localhost:3000/api/webhooks/tms/invalid-secret-1234", {
        method: "POST",
        body: JSON.stringify({ awb: "DLV1" }),
      }),
      { params: Promise.resolve({ secret: "invalid-secret-1234" }) },
    );
    expect(badWh.status).toBe(404);
  });

  it("never logs secrets, keys, message bodies, customer names, phones, or addresses", async () => {
    const capturedLogs: string[] = [];
    vi.spyOn(console, "info").mockImplementation((msg) => {
      capturedLogs.push(String(msg));
    });
    vi.spyOn(console, "warn").mockImplementation((msg) => {
      capturedLogs.push(String(msg));
    });
    vi.spyOn(console, "error").mockImplementation((msg) => {
      capturedLogs.push(String(msg));
    });

    const canaryName = "CanaryRameshKumar";
    const canaryPhone = "9811223344";
    const canaryAddress = "Plot 99 Canary Jubilee Hills";
    const canaryBody = "SECRET_CANARY_CUSTOMER_TEXT_BODY";

    // Direct logger field firewall check
    log.info("audit_canary", {
      awb: "DLV_AUDIT_1",
      name: canaryName,
      phone: canaryPhone,
      address: canaryAddress,
      body: canaryBody,
      apiKey: TEST_PRIMARY_KEY,
      secret: TEST_CRON_SECRET,
      payload: { nestedSecret: TEST_SESSION_SECRET },
      ok: true,
    } as Record<string, unknown>);

    // Live route flows with canary data
    fake.seedPincode("400013", true, true);
    const createdRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "en",
          customer_name: canaryName,
        }),
      }),
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { chatUrl: string };
    const token = created.chatUrl.split("/c/")[1]!;

    const msgRes = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: canaryBody }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(msgRes.status).toBe(200);

    const joined = capturedLogs.join("\n");
    for (const secretOrPii of [
      canaryName,
      canaryPhone,
      canaryAddress,
      canaryBody,
      TEST_PRIMARY_KEY,
      TEST_CRON_SECRET,
      TEST_SESSION_SECRET,
      TEST_PEPPER,
      TEST_ENC_KEY,
      "10 Demo Street",
    ]) {
      expect(joined).not.toContain(secretOrPii);
    }
  });

  it("honours STOP even after human takeover (opts out locally + TMS and blocks agent replies) and mutes bot during concurrent takeover", async () => {
    const demoRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "en",
          customer_name: "Priya Takeover",
        }),
      }),
    );
    expect(demoRes.status).toBe(201);
    const demo = (await demoRes.json()) as {
      awb: string;
      conversationId: string;
      chatUrl: string;
    };
    const token = demo.chatUrl.split("/c/")[1]!;

    // Test (1): concurrent takeover while a bot turn is in flight -> 0 bot sends, 0 TMS writes
    const convBeforeRes = await getConvPoll(
      new NextRequest(`http://localhost:3000/api/conversations/${demo.conversationId}`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: demo.conversationId }) },
    );
    const convBefore = (await convBeforeRes.json()) as { version: number };

    let classifyRan = false;
    const turnResult = await processConversationTurn(
      {
        db,
        tms: fake,
        appEncKey: TEST_ENC_KEY,
        hashPepper: TEST_PEPPER,
        reminderDelayMinutes: 2,
        escalateAfterMinutes: 4,
        classify: async () => {
          classifyRan = true;
          // Simulate agent taking over while turn is processing
          const tk = await postConvTakeover(
            new NextRequest(`http://localhost:3000/api/conversations/${demo.conversationId}/takeover`, {
              method: "POST",
              headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
              body: JSON.stringify({ version: convBefore.version }),
            }),
            { params: Promise.resolve({ id: demo.conversationId }) },
          );
          expect(tk.status).toBe(200);
          return {
            intent: "reschedule",
            date_ref: { type: "tomorrow", value: null },
            slot: "morning",
            negated_values: [],
            confidence: 0.9,
            source: "llm",
          };
        },
      },
      { conversationId: demo.conversationId, text: "hmmm not sure yet" },
    );
    expect(classifyRan).toBe(true);
    expect(turnResult.messages).toEqual([]);
    expect(fake.getStoredShipment(demo.awb)?.status).toBe("NDR");

    // Non-STOP message while in human mode -> still muted (0 bot replies)
    const quietInHuman = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "hello agent" }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(quietInHuman.status).toBe(200);
    expect(await quietInHuman.json()).toEqual({ messages: [] });

    // Test (2): Customer types STOP during human takeover -> transitions to OPTED_OUT + writes TMS opt-out + blocks agent sends
    const stopInHuman = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "STOP" }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(stopInHuman.status).toBe(200);
    const stopJson = (await stopInHuman.json()) as { messages: Array<{ text: string }> };
    expect(stopJson.messages).toHaveLength(1);
    expect(fake.getStoredShipment(demo.awb)?.opted_out).toBe(true);

    const [convAfterStop] = await db
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, demo.conversationId))
      .limit(1);
    expect(convAfterStop?.state).toBe("OPTED_OUT");

    const chatAfterStop = await getChat(
      new NextRequest(`http://localhost:3000/api/chat/${token}`),
      { params: Promise.resolve({ token }) },
    );
    const chatAfterJson = (await chatAfterStop.json()) as { closed: boolean; optedOut: boolean };
    expect(chatAfterJson.closed).toBe(true);
    expect(chatAfterJson.optedOut).toBe(true);

    // Agent attempt to message an opted-out conversation returns 403
    const agentAttempt = await postConvMessage(
      new NextRequest(`http://localhost:3000/api/conversations/${demo.conversationId}/messages`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ text: "Following up with you" }),
      }),
      { params: Promise.resolve({ id: demo.conversationId }) },
    );
    expect(agentAttempt.status).toBe(403);
  });
});
