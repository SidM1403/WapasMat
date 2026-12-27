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
import { FakeTmsClient } from "@/tms/fake";
import type { TmsNdrItem, TmsShipment } from "@/tms/schemas";

const TEST_ENC_KEY = randomBytes(32).toString("hex");
const TEST_PEPPER = "test-pepper-dummy-value";
const TEST_SESSION_SECRET = "test-session-dummy-value";
const TEST_PRIMARY_KEY = "tms_test_console_primary_key";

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
    CRON_SECRET: "test-cron-dummy-value",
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
import { GET as getMetrics } from "@/app/api/metrics/route";
import { POST as postOutreachBatch } from "@/app/api/outreach/batch/route";
import { POST as postShipmentOutreach } from "@/app/api/shipments/[id]/outreach/route";
import { GET as getShipmentDetail } from "@/app/api/shipments/[id]/route";
import { GET as getShipments } from "@/app/api/shipments/route";

function extractCookieHeader(resp: Response): string {
  const setCookie = resp.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  return match?.[1] ? `${SESSION_COOKIE_NAME}=${match[1]}` : "";
}

function nextNonSundayIso(): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  const d1 = new Date(ist.getTime() + 86_400_000);
  const target = d1.getUTCDay() === 0 ? new Date(ist.getTime() + 2 * 86_400_000) : d1;
  return target.toISOString().slice(0, 10);
}

describe("Phase P7: Console API, customer chat, takeover, simulation & metrics", () => {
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

    const hash = await bcrypt.hash("DemoPass!123", 6);
    await db.insert(schema.agents).values({
      email: "ops@wapasmat.local",
      name: "Fatima",
      passwordHash: hash,
    });

    const badLogin = await postLogin(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "ops@wapasmat.local", password: "wrong" }),
      }),
    );
    expect(badLogin.status).toBe(401);

    const okLogin = await postLogin(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "ops@wapasmat.local", password: "DemoPass!123" }),
      }),
    );
    expect(okLogin.status).toBe(200);
    sessionCookie = extractCookieHeader(okLogin);
    expect(sessionCookie).toContain(`${SESSION_COOKIE_NAME}=`);
  });

  afterEach(async () => {
    mockState.db = null;
    mockState.tms = null;
    await pg.close();
  });

  it("enforces auth on private routes, filters shipments server-side, and masks phones", async () => {
    const unauth = await getShipments(new NextRequest("http://localhost:3000/api/shipments"));
    expect(unauth.status).toBe(401);

    // Create two demo NDRs via POST /api/demo/ndr
    const d1 = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "hinglish",
          customer_name: "Aarav",
        }),
      }),
    );
    expect(d1.status).toBe(201);
    const body1 = (await d1.json()) as { awb: string; shipmentId: string; chatUrl: string };

    const d2 = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "ADDRESS_ISSUE",
          language: "ta",
          customer_name: "Karthik",
        }),
      }),
    );
    expect(d2.status).toBe(201);

    // Filter by reason & search
    const filtered = await getShipments(
      new NextRequest(
        `http://localhost:3000/api/shipments?reason=CUSTOMER_NOT_REACHABLE&q=${encodeURIComponent(body1.awb)}`,
        { headers: { cookie: sessionCookie } },
      ),
    );
    expect(filtered.status).toBe(200);
    const listJson = (await filtered.json()) as { items: Array<{ awb: string; phoneMasked: string }> };
    expect(listJson.items).toHaveLength(1);
    expect(listJson.items[0]?.awb).toBe(body1.awb);
    expect(listJson.items[0]?.phoneMasked).toMatch(/^••••••\d{4}$/);
    expect(JSON.stringify(listJson)).not.toContain("980000");

    // Batch & single outreach guardrails
    const detail = await getShipmentDetail(
      new NextRequest(`http://localhost:3000/api/shipments/${body1.shipmentId}`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: body1.shipmentId }) },
    );
    expect(detail.status).toBe(200);
    const detailJson = await detail.json();
    expect(detailJson.conversation.chatUrl).toBe(body1.chatUrl);

    // Active conversation already exists -> 409 on single outreach, skipped on batch
    const conflictOut = await postShipmentOutreach(
      new NextRequest(`http://localhost:3000/api/shipments/${body1.shipmentId}/outreach`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
      }),
      { params: Promise.resolve({ id: body1.shipmentId }) },
    );
    expect(conflictOut.status).toBe(409);

    const batchRes = await postOutreachBatch(
      new NextRequest("http://localhost:3000/api/outreach/batch", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ ids: [body1.shipmentId] }),
      }),
    );
    expect(batchRes.status).toBe(200);
    expect(await batchRes.json()).toEqual({ started: 0, skipped: 1 });

    // Logout clears cookie
    const logoutRes = await postLogout(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
      }),
    );
    expect(logoutRes.status).toBe(204);
  });

  it("simulates lost response only for the flagged demo conversation and records simulation timeline + 1 write", async () => {
    const createRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "hinglish",
          customer_name: "Sim Customer",
          simulate_lost_response: true,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      awb: string;
      shipmentId: string;
      conversationId: string;
      chatUrl: string;
    };
    const token = created.chatUrl.replace("/c/", "");

    const targetDate = nextNonSundayIso();
    const datePhrase = targetDate === new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10)
      ? "kal shaam"
      : "parso shaam";

    // Turn 1: Hinglish schedule + clientMsgId retry dedupe
    const msgId1 = "client-msg-turn-1";
    const t1 = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: datePhrase, clientMsgId: msgId1 }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(t1.status).toBe(200);
    const t1Dup = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: datePhrase, clientMsgId: msgId1 }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(t1Dup.status).toBe(200);
    expect(await t1Dup.json()).toEqual({ messages: [] });

    // Turn 2: confirm -> simulated dropped response -> GET verifies -> 1 TMS write!
    const t2 = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "haan sahi hai", clientMsgId: "client-msg-turn-2" }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(t2.status).toBe(200);

    const detailResp = await getShipmentDetail(
      new NextRequest(`http://localhost:3000/api/shipments/${created.shipmentId}`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: created.shipmentId }) },
    );
    const detail = (await detailResp.json()) as {
      operations: Array<{ status: string; attemptLog: Array<{ outcome: string }> }>;
      timeline: Array<{ type: string; actor: string }>;
    };
    expect(detail.operations).toHaveLength(1);
    expect(detail.operations[0]?.status).toBe("succeeded");
    expect(detail.operations[0]?.attemptLog.some((a) => a.outcome === "ambiguous")).toBe(true);
    expect(detail.operations[0]?.attemptLog.some((a) => a.outcome === "verified_get")).toBe(true);
    expect(detail.timeline.some((ev) => ev.type === "simulation_armed" && ev.actor === "simulation")).toBe(
      true,
    );
    expect(detail.timeline.some((ev) => ev.type === "tms_op_simulated_drop" && ev.actor === "simulation")).toBe(
      true,
    );
    expect(fake.getStoredShipment(created.awb)?.status).toBe("REATTEMPT_SCHEDULED");

    // Check customer chat GET payload hides phone & address
    const chatGet = await getChat(
      new NextRequest(`http://localhost:3000/api/chat/${token}`),
      { params: Promise.resolve({ token }) },
    );
    expect(chatGet.status).toBe(200);
    const chatBody = await chatGet.json();
    expect(chatBody.brand).toBe("Wakefit");
    expect(JSON.stringify(chatBody)).not.toContain("980000");
    expect(JSON.stringify(chatBody)).not.toContain("10 Demo Street");
  });

  it("handles human takeover version checks, promise-word 422, validated actions, close 410, and real SQL metrics", async () => {
    const createRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "COD_NOT_READY",
          language: "en",
          customer_name: "Priya",
        }),
      }),
    );
    const created = (await createRes.json()) as {
      awb: string;
      shipmentId: string;
      conversationId: string;
      chatUrl: string;
    };
    const token = created.chatUrl.replace("/c/", "");

    // Takeover with wrong version -> 409
    const badTake = await postConvTakeover(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/takeover`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ version: 99 }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(badTake.status).toBe(409);

    // Takeover with version 0 -> 200, v1
    const okTake = await postConvTakeover(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/takeover`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ version: 0 }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(okTake.status).toBe(200);

    // Customer reply while in human mode -> [] (AI muted!)
    const custInHuman = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "hello?", clientMsgId: "cust-human-1" }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(custInHuman.status).toBe(200);
    expect(await custInHuman.json()).toEqual({ messages: [] });

    // Promise word blocked -> 422
    const promiseRes = await postConvMessage(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/messages`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ text: "I will give you 20% off discount" }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(promiseRes.status).toBe(422);

    // Clean agent reply -> 200
    const agentOk = await postConvMessage(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/messages`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ text: "We can switch your order to online payment." }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(agentOk.status).toBe(200);

    // Poll conversation to get latest version
    const pollResp = await getConvPoll(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    const pollData = (await pollResp.json()) as { version: number; mode: string };
    expect(pollData.mode).toBe("human");

    // Release and re-take to test release endpoint
    const relRes = await postConvRelease(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/release`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ version: pollData.version }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(relRes.status).toBe(200);
    const relJson = (await relRes.json()) as { version: number };

    // Validated agent action: Sunday blocked with 422
    const sunRes = await postConvAction(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/actions`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          type: "reattempt",
          params: { date: "2026-12-27", slot: "morning", note: "" },
          version: relJson.version,
        }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(sunRes.status).toBe(422);

    // Validated prepaid action succeeds & resolves
    const prepaidRes = await postConvAction(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/actions`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          type: "payment_mode",
          params: { mode: "prepaid" },
          version: relJson.version,
        }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(prepaidRes.status).toBe(200);
    const prepaidJson = (await prepaidRes.json()) as { conversationState: string; version: number };
    expect(prepaidJson.conversationState).toBe("RESOLVED");
    expect(fake.getStoredShipment(created.awb)?.payment_mode).toBe("PREPAID_PENDING");

    // Metrics SQL reflects real contacted / resolved / rescued counts
    const mRes = await getMetrics(
      new NextRequest("http://localhost:3000/api/metrics", {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(mRes.status).toBe(200);
    const metrics = (await mRes.json()) as {
      contacted: number;
      resolved: number;
      rescued: number;
      rescuedPct: number;
      byReason: Array<{ reasonCode: string; rescued: number }>;
    };
    expect(metrics.contacted).toBe(1);
    expect(metrics.resolved).toBe(1);
    expect(metrics.rescued).toBe(1);
    expect(metrics.rescuedPct).toBe(100);

    // Close conversation -> customer chat POST returns 410
    const closeRes = await postConvClose(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/close`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ reason: "Done", version: prepaidJson.version }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(closeRes.status).toBe(200);

    const closedChatPost = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "hello again" }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(closedChatPost.status).toBe(410);
  });

  it("scopes STOP to the single shipment on shared sandbox placeholder phones so new sandbox NDRs still get an opener", async () => {
    const firstRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "en",
          customer_name: "Sandbox One",
        }),
      }),
    );
    expect(firstRes.status).toBe(201);
    const first = (await firstRes.json()) as { awb: string; conversationId: string; chatUrl: string };
    const token1 = first.chatUrl.split("/c/")[1]!;

    // Customer sends STOP on first sandbox NDR -> TMS opted_out + conversation silenced + no opt_outs row
    const stopPost = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token1}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "STOP" }),
      }),
      { params: Promise.resolve({ token: token1 }) },
    );
    expect(stopPost.status).toBe(200);
    expect(fake.getStoredShipment(first.awb)?.opted_out).toBe(true);

    const silencedPost = await postChatMessage(
      new NextRequest(`http://localhost:3000/api/chat/${token1}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: "hello?" }),
      }),
      { params: Promise.resolve({ token: token1 }) },
    );
    expect(silencedPost.status).toBe(200);
    expect(await silencedPost.json()).toEqual({ messages: [] });

    const chat1State = await getChat(
      new NextRequest(`http://localhost:3000/api/chat/${token1}`),
      { params: Promise.resolve({ token: token1 }) },
    );
    const chat1Json = (await chat1State.json()) as { optedOut: boolean; state: string };
    expect(chat1Json.optedOut).toBe(true);
    expect(chat1Json.state).toBe("OPTED_OUT");

    const optRows = await db.select().from(schema.optOuts);
    expect(optRows).toHaveLength(0);

    // Second sandbox NDR in the same tenant shares placeholder phone but MUST NOT start OPTED_OUT
    const secondRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "ADDRESS_ISSUE",
          language: "hinglish",
          customer_name: "Sandbox Two",
        }),
      }),
    );
    expect(secondRes.status).toBe(201);
    const second = (await secondRes.json()) as { awb: string; conversationId: string; chatUrl: string };
    const token2 = second.chatUrl.split("/c/")[1]!;

    const secondChat = await getChat(
      new NextRequest(`http://localhost:3000/api/chat/${token2}`),
      { params: Promise.resolve({ token: token2 }) },
    );
    expect(secondChat.status).toBe(200);
    const secondChatJson = (await secondChat.json()) as {
      optedOut: boolean;
      state: string;
      messages: Array<{ body: string }>;
    };
    expect(secondChatJson.optedOut).toBe(false);
    expect(secondChatJson.state).toBe("AWAITING_REPLY");
    expect(secondChatJson.messages).toHaveLength(1);
  });

  it("enforces fixed PII-free RTO reasons on agent actions and rejects courier remarks or free text with 422", async () => {
    const demoRes = await postDemoNdr(
      new NextRequest("http://localhost:3000/api/demo/ndr", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          reason_code: "CUSTOMER_REFUSED",
          language: "en",
          customer_name: "RTO Customer",
        }),
      }),
    );
    expect(demoRes.status).toBe(201);
    const created = (await demoRes.json()) as { awb: string; conversationId: string };

    // Take over conversation to perform agent action
    const takeRes = await postConvTakeover(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/takeover`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({ version: 0 }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(takeRes.status).toBe(200);
    const { version } = (await takeRes.json()) as { version: number };

    // Reject free-text / courier remark / PII in RTO reason with 422
    const badRto = await postConvAction(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/actions`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          type: "rto",
          params: { reason: "Phone switched off, Ramesh 9876543210 refused" },
          version,
        }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(badRto.status).toBe(422);
    expect(fake.getStoredShipment(created.awb)?.status).toBe("NDR");

    // Accept fixed standard reason -> TMS status becomes RTO_CONFIRMED with fixed reason in timeline
    const okRto = await postConvAction(
      new NextRequest(`http://localhost:3000/api/conversations/${created.conversationId}/actions`, {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "http://localhost:3000" },
        body: JSON.stringify({
          type: "rto",
          params: { reason: "Customer says they did not order" },
          version,
        }),
      }),
      { params: Promise.resolve({ id: created.conversationId }) },
    );
    expect(okRto.status).toBe(200);
    const stored = fake.getStoredShipment(created.awb);
    expect(stored?.status).toBe("RTO_CONFIRMED");
    expect(stored?.timeline.some((t) => t.event === "RTO_CONFIRMED" && t.detail === "Customer says they did not order")).toBe(true);
  });
});

// Keep imports referenced if needed
void eq;
type UnusedTms = TmsNdrItem | TmsShipment;
void (null as unknown as UnusedTms);
