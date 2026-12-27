import { randomBytes } from "node:crypto";
import { and, eq, isNull, lt, notInArray, or } from "drizzle-orm";
import { createLlmClassifier } from "@/ai/llm";
import type { DbClient } from "@/db/client";
import {
  brandConfigs,
  conversations,
  messages,
  ndrEvents,
  optOuts,
  shipments,
  tenants,
  timelineEvents,
} from "@/db/schema";
import { createInitialEngineState, handleTurn, renderVerifiedReply } from "@/engine/machine";
import { renderTemplate } from "@/engine/messages";
import { normalizeText } from "@/engine/normalize";
import { parseOptOut } from "@/engine/parsers";
import type {
  BrandConfig,
  EngineContext,
  EngineState,
  Language,
  ShipmentFacts,
} from "@/engine/types";
import { formatDateLabel, getIstParts, validRangeLabel } from "@/engine/validate";
import {
  executeOperation,
  OperationPayloadConflictError,
} from "@/tms/executor";
import {
  TmsAmbiguousError,
  TmsAuthError,
  type TmsClient,
  TmsDefinitiveError,
  type TmsNdrItem,
  TmsRateLimitError,
  type TmsShipment,
} from "@/tms/schemas";
import {
  decryptSecret,
  effectivePhoneHashForShipment,
  encryptSecret,
  hashPhone,
  isSharedPlaceholderPhone,
  normalizePhoneForHash,
  sha256Hex,
} from "./crypto";
import { getEnv } from "./env";
import { log } from "./log";
import { sendOutbound } from "./outbound";

const LEASE_DURATION_MS = 90_000;
const LEASE_WAIT_TIMEOUT_MS = 10_000;
const LEASE_POLL_INTERVAL_MS = 50;

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class LeaseBusyError extends Error {
  constructor(message = "Conversation is currently busy; retry shortly") {
    super(message);
    this.name = "LeaseBusyError";
  }
}

export class UpstreamTmsError extends Error {
  constructor(
    public readonly status: 401 | 502,
    message: string,
  ) {
    super(message);
    this.name = "UpstreamTmsError";
  }
}

export interface OrchestratorDeps {
  db: DbClient;
  tms: TmsClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  classify?: EngineContext["classify"];
  appEncKey?: string;
  hashPepper?: string;
  reminderDelayMinutes?: number;
  escalateAfterMinutes?: number;
  leaseWaitTimeoutMs?: number;
}

const DEFAULT_BRAND_CONFIG: BrandConfig = {
  brand: "Default",
  tone: "friendly",
  allowed_actions: ["reattempt", "address", "payment_mode", "rto"],
  languages: ["en", "hinglish", "hi", "ta"],
};

export function getCryptoAndTiming(
  deps: Pick<
    OrchestratorDeps,
    "appEncKey" | "hashPepper" | "reminderDelayMinutes" | "escalateAfterMinutes"
  >,
) {
  const needsEnv =
    !deps.appEncKey ||
    !deps.hashPepper ||
    deps.reminderDelayMinutes === undefined ||
    deps.escalateAfterMinutes === undefined;
  const env = needsEnv ? getEnv() : null;
  return {
    appEncKey: deps.appEncKey ?? env!.APP_ENC_KEY,
    hashPepper: deps.hashPepper ?? env!.HASH_PEPPER,
    reminderDelayMinutes: deps.reminderDelayMinutes ?? env!.REMINDER_DELAY_MINUTES,
    escalateAfterMinutes: deps.escalateAfterMinutes ?? env!.ESCALATE_AFTER_MINUTES,
  };
}

export async function ensureTenantForApiKey(
  db: DbClient,
  apiKey: string,
  appEncKey: string,
): Promise<typeof tenants.$inferSelect> {
  const apiKeyHash = sha256Hex(apiKey);
  const [existing] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.apiKeyHash, apiKeyHash))
    .limit(1);
  if (existing) return existing;

  const apiKeyEnc = encryptSecret(apiKey, appEncKey);
  const [created] = await db
    .insert(tenants)
    .values({
      name: `tenant-${apiKeyHash.slice(0, 8)}`,
      apiKeyHash,
      apiKeyEnc,
      isPrimary: false,
    })
    .onConflictDoNothing({ target: tenants.apiKeyHash })
    .returning();

  if (created) return created;

  const [retried] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.apiKeyHash, apiKeyHash))
    .limit(1);
  if (!retried) {
    throw new Error("Failed to register tenant for API key");
  }
  return retried;
}

export async function upsertNdrAndShipment(
  db: DbClient,
  params: {
    tenantId: string;
    ndrItem: TmsNdrItem;
    tmsShipment?: TmsShipment;
    appEncKey: string;
    hashPepper: string;
    now: Date;
    source: string;
  },
): Promise<{
  shipment: typeof shipments.$inferSelect;
  ndrEvent: typeof ndrEvents.$inferSelect;
  ndrInserted: boolean;
}> {
  const { tenantId, ndrItem, tmsShipment, appEncKey, hashPepper, now, source } = params;
  const rawPhone = ndrItem.customer.phone ?? "";
  const phoneEnc = rawPhone ? encryptSecret(rawPhone, appEncKey) : null;
  const phoneHash =
    rawPhone && !isSharedPlaceholderPhone(rawPhone) ? hashPhone(rawPhone, hashPepper) : null;
  const phoneLast4 = rawPhone ? normalizePhoneForHash(rawPhone).slice(-4) : null;

  const line1 = tmsShipment?.address.line1 ?? ndrItem.address.line1;
  const landmark = tmsShipment?.address.landmark ?? null;
  const city = tmsShipment?.address.city ?? ndrItem.address.city;
  const pincode = tmsShipment?.address.pincode ?? ndrItem.address.pincode;
  const paymentMode = tmsShipment?.payment_mode ?? ndrItem.payment_mode;
  const tmsStatus = tmsShipment?.status ?? "NDR";

  const [shipment] = await db
    .insert(shipments)
    .values({
      tenantId,
      awb: ndrItem.awb,
      brand: ndrItem.brand,
      customerName: ndrItem.customer.name ?? null,
      phoneEnc,
      phoneHash,
      phoneLast4,
      preferredLanguage: ndrItem.customer.preferred_language ?? null,
      line1,
      landmark,
      city,
      pincode,
      paymentMode,
      codAmount: Math.round(ndrItem.cod_amount),
      items: ndrItem.items,
      tmsStatus,
      syncedAt: now,
    })
    .onConflictDoUpdate({
      target: [shipments.tenantId, shipments.awb],
      set: tmsShipment
        ? {
            brand: ndrItem.brand,
            preferredLanguage: ndrItem.customer.preferred_language ?? null,
            phoneEnc,
            phoneHash,
            phoneLast4,
            line1,
            landmark,
            city,
            pincode,
            paymentMode,
            codAmount: Math.round(ndrItem.cod_amount),
            tmsStatus,
            syncedAt: now,
          }
        : {
            brand: ndrItem.brand,
            preferredLanguage: ndrItem.customer.preferred_language ?? null,
            phoneEnc,
            phoneHash,
            phoneLast4,
            codAmount: Math.round(ndrItem.cod_amount),
            syncedAt: now,
          },
    })
    .returning();

  const ndrStatus = ndrItem.status ?? "open";
  const attemptedAt = ndrItem.attempted_at ? new Date(ndrItem.attempted_at) : now;

  const [createdNdr] = await db
    .insert(ndrEvents)
    .values({
      tenantId,
      shipmentId: shipment!.id,
      ndrId: ndrItem.ndr_id,
      reasonCode: ndrItem.reason_code,
      courierRemark: ndrItem.courier_remark ?? null,
      attemptNo: ndrItem.attempt_no,
      attemptedAt,
      status: ndrStatus,
      source,
      createdAt: now,
    })
    .onConflictDoNothing({ target: [ndrEvents.tenantId, ndrEvents.ndrId] })
    .returning();

  let ndrEvent = createdNdr;
  const ndrInserted = Boolean(createdNdr);

  if (!ndrEvent) {
    const [updatedNdr] = await db
      .update(ndrEvents)
      .set({
        reasonCode: ndrItem.reason_code,
        courierRemark: ndrItem.courier_remark ?? null,
        attemptNo: ndrItem.attempt_no,
        attemptedAt,
        status: ndrStatus,
      })
      .where(and(eq(ndrEvents.tenantId, tenantId), eq(ndrEvents.ndrId, ndrItem.ndr_id)))
      .returning();
    ndrEvent = updatedNdr;
  }

  await db
    .insert(timelineEvents)
    .values({
      tenantId,
      shipmentId: shipment!.id,
      type: "ndr_synced",
      actor: source,
      summary: `NDR ${ndrItem.ndr_id} synced (${ndrItem.reason_code})`,
      data: { ndrId: ndrItem.ndr_id, reasonCode: ndrItem.reason_code },
      dedupeKey: `ndr_synced:${ndrEvent!.id}`,
      createdAt: now,
    })
    .onConflictDoNothing({ target: timelineEvents.dedupeKey });

  return { shipment: shipment!, ndrEvent: ndrEvent!, ndrInserted };
}

export async function loadBrandConfig(db: DbClient, brand: string): Promise<BrandConfig> {
  const [row] = await db
    .select()
    .from(brandConfigs)
    .where(eq(brandConfigs.brand, brand))
    .limit(1);
  if (!row) {
    return { ...DEFAULT_BRAND_CONFIG, brand };
  }
  return {
    brand: row.brand,
    tone: row.tone,
    allowed_actions: row.allowedActions as BrandConfig["allowed_actions"],
    languages: row.languages as BrandConfig["languages"],
  };
}

export function toShipmentFacts(
  shipment: typeof shipments.$inferSelect,
  ndr: typeof ndrEvents.$inferSelect,
): ShipmentFacts {
  return {
    awb: shipment.awb,
    brand: shipment.brand,
    customer_name: shipment.customerName,
    reason_code: ndr.reasonCode,
    courier_remark: ndr.courierRemark,
    preferred_language: shipment.preferredLanguage,
    payment_mode: shipment.paymentMode ?? "COD",
    cod_amount: shipment.codAmount ?? 0,
    address: {
      line1: shipment.line1 ?? "",
      landmark: shipment.landmark,
      city: shipment.city ?? "",
      pincode: shipment.pincode ?? "",
    },
    items: Array.isArray(shipment.items)
      ? (shipment.items as ShipmentFacts["items"])
      : [],
  };
}

function mapTmsFailure(err: unknown): never {
  if (err instanceof TmsAuthError) {
    throw new UpstreamTmsError(401, "TMS rejected the API key");
  }
  if (err instanceof TmsDefinitiveError && err.status === 404) {
    throw new NotFoundError("Shipment or NDR not found in TMS");
  }
  if (err instanceof TmsAmbiguousError || err instanceof TmsRateLimitError) {
    throw new UpstreamTmsError(502, "TMS unavailable after retries");
  }
  throw err;
}

export async function startConversationForNdr(
  deps: Pick<OrchestratorDeps, "db" | "reminderDelayMinutes" | "escalateAfterMinutes" | "appEncKey" | "hashPepper">,
  input: {
    tenantId: string;
    shipment: typeof shipments.$inferSelect;
    ndrEvent: typeof ndrEvents.$inferSelect;
    tmsOptedOut?: boolean;
    channel: "web" | "eval";
    actor: string;
    reuseActiveOnly?: boolean;
    simulateLostResponseOnce?: boolean;
    now: Date;
  },
): Promise<{
  conversationId: string;
  created: boolean;
  optedOut: boolean;
  chatUrl?: string;
  messages: Array<{ text: string }>;
}> {
  const { appEncKey, reminderDelayMinutes, escalateAfterMinutes } = getCryptoAndTiming(deps);
  const { tenantId, shipment, ndrEvent, channel, actor, now: currentNow } = input;

  // Check local phone-level opt-out (null for shared sandbox placeholder numbers) or TMS shipment flag
  const effectivePhoneHash = effectivePhoneHashForShipment(shipment, appEncKey);
  let isOptedOut = Boolean(input.tmsOptedOut);
  if (effectivePhoneHash) {
    const [opted] = await deps.db
      .select({ tenantId: optOuts.tenantId })
      .from(optOuts)
      .where(and(eq(optOuts.tenantId, tenantId), eq(optOuts.phoneHash, effectivePhoneHash)))
      .limit(1);
    if (opted) {
      isOptedOut = true;
    } else if (isOptedOut) {
      await deps.db
        .insert(optOuts)
        .values({ tenantId, phoneHash: effectivePhoneHash, createdAt: currentNow })
        .onConflictDoNothing();
    }
  }

  // Check for existing conversation (active-only for eval reuse, or any existing for webhook/auto-outreach)
  const [existing] = await deps.db
    .select()
    .from(conversations)
    .where(
      input.reuseActiveOnly
        ? and(
            eq(conversations.ndrEventId, ndrEvent.id),
            notInArray(conversations.state, ["RESOLVED", "CLOSED", "OPTED_OUT"]),
          )
        : eq(conversations.ndrEventId, ndrEvent.id),
    )
    .limit(1);

  if (existing) {
    if (isOptedOut || existing.state === "OPTED_OUT") {
      return { conversationId: existing.id, created: false, optedOut: true, messages: [] };
    }
    const existingOutbound = await deps.db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.conversationId, existing.id), eq(messages.direction, "outbound")))
      .limit(1);
    return {
      conversationId: existing.id,
      created: false,
      optedOut: false,
      chatUrl: decryptChatUrlFromSlots(existing.slots, appEncKey) ?? undefined,
      messages: existingOutbound[0] ? [{ text: existingOutbound[0].body }] : [],
    };
  }

  const brandConfig = await loadBrandConfig(deps.db, shipment.brand);
  const facts = toShipmentFacts(shipment, ndrEvent);
  const { state: initState, opener } = createInitialEngineState(facts, brandConfig);

  if (isOptedOut) {
    const [optedConv] = await deps.db
      .insert(conversations)
      .values({
        tenantId,
        shipmentId: shipment.id,
        ndrEventId: ndrEvent.id,
        channel,
        state: "OPTED_OUT",
        mode: "ai",
        language: initState.language,
        slots: initState.slots,
        outcome: "opt_out",
        createdAt: currentNow,
      })
      .onConflictDoNothing()
      .returning();

    const convId = optedConv?.id ?? ndrEvent.id;
    return { conversationId: convId, created: Boolean(optedConv), optedOut: true, messages: [] };
  }

  const rawChatToken = channel === "web" ? randomBytes(24).toString("base64url") : null;
  const chatTokenHash = rawChatToken ? sha256Hex(rawChatToken) : null;
  const chatTokenEnc = rawChatToken ? encryptSecret(rawChatToken, appEncKey) : null;
  const reminderDueAt = new Date(currentNow.getTime() + reminderDelayMinutes * 60_000);
  const escalateAt = new Date(currentNow.getTime() + escalateAfterMinutes * 60_000);

  const [createdConv] = await deps.db
    .insert(conversations)
    .values({
      tenantId,
      shipmentId: shipment.id,
      ndrEventId: ndrEvent.id,
      channel,
      state: initState.state,
      mode: "ai",
      language: initState.language,
      slots: {
        ...initState.slots,
        last_question: initState.last_question,
        ...(chatTokenEnc ? { _chatTokenEnc: chatTokenEnc } : {}),
        ...(input.simulateLostResponseOnce ? { _simulateLostResponseOnce: true } : {}),
      },
      pendingAction: initState.pending_action,
      unclearCount: initState.unclear_count,
      chatTokenHash,
      reminderDueAt,
      escalateAt,
      createdAt: currentNow,
    })
    .onConflictDoNothing()
    .returning();

  if (!createdConv) {
    const [raced] = await deps.db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.ndrEventId, ndrEvent.id),
          notInArray(conversations.state, ["RESOLVED", "CLOSED", "OPTED_OUT"]),
        ),
      )
      .limit(1);
    if (!raced) throw new Error("Failed to create or locate active conversation");
    const firstMsg = await deps.db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.conversationId, raced.id), eq(messages.direction, "outbound")))
      .limit(1);
    return {
      conversationId: raced.id,
      created: false,
      optedOut: false,
      chatUrl: decryptChatUrlFromSlots(raced.slots, appEncKey) ?? undefined,
      messages: firstMsg[0] ? [{ text: firstMsg[0].body }] : [],
    };
  }

  await sendOutbound(deps.db, {
    tenantId,
    conversationId: createdConv.id,
    phoneHash: effectivePhoneHash,
    sender: "bot",
    body: opener.text,
    templateKey: opener.template_key,
    now: currentNow,
  });

  await deps.db
    .insert(timelineEvents)
    .values({
      tenantId,
      shipmentId: shipment.id,
      conversationId: createdConv.id,
      type: "outreach_started",
      actor,
      summary: `Started ${channel} outreach (${initState.language})`,
      dedupeKey: `outreach:${createdConv.id}`,
      createdAt: currentNow,
    })
    .onConflictDoNothing({ target: timelineEvents.dedupeKey });

  return {
    conversationId: createdConv.id,
    created: true,
    optedOut: false,
    chatUrl: rawChatToken ? `/c/${rawChatToken}` : undefined,
    messages: [{ text: opener.text }],
  };
}

export function decryptChatUrlFromSlots(slots: unknown, appEncKey: string): string | null {
  if (!slots || typeof slots !== "object") return null;
  const enc = (slots as Record<string, unknown>)._chatTokenEnc;
  if (typeof enc !== "string" || !enc) return null;
  try {
    const token = decryptSecret(enc, appEncKey);
    return `/c/${token}`;
  } catch {
    return null;
  }
}

export async function startOrReuseEvalConversation(
  deps: OrchestratorDeps,
  input: { awb: string; tmsApiKey: string },
): Promise<{ conversation_id: string; messages: Array<{ text: string }> }> {
  const now = deps.now ?? (() => new Date());
  const { appEncKey, hashPepper } = getCryptoAndTiming(deps);

  const tenant = await ensureTenantForApiKey(deps.db, input.tmsApiKey, appEncKey);
  const tmsCtx = { tenantId: tenant.id, apiKey: input.tmsApiKey, kind: "read" as const };

  let ndrItem: TmsNdrItem | undefined;
  let tmsShipment: TmsShipment | undefined;
  try {
    const ndrRes = await deps.tms.listNdrs(tmsCtx, { awb: input.awb });
    ndrItem = ndrRes.data.data[0];
    if (!ndrItem) {
      throw new NotFoundError(`No NDR found for AWB ${input.awb}`);
    }
    const shipRes = await deps.tms.getShipment(tmsCtx, input.awb);
    tmsShipment = shipRes.data;
  } catch (err) {
    if (err instanceof NotFoundError) throw err;
    mapTmsFailure(err);
  }

  const currentNow = now();
  const { shipment, ndrEvent } = await upsertNdrAndShipment(deps.db, {
    tenantId: tenant.id,
    ndrItem: ndrItem!,
    tmsShipment: tmsShipment!,
    appEncKey,
    hashPepper,
    now: currentNow,
    source: "eval_hook",
  });

  const started = await startConversationForNdr(deps, {
    tenantId: tenant.id,
    shipment,
    ndrEvent,
    tmsOptedOut: Boolean(tmsShipment!.opted_out),
    channel: "eval",
    actor: "eval_hook",
    reuseActiveOnly: true,
    now: currentNow,
  });

  if (started.created && !started.optedOut) {
    log.info("eval_conversation_started", {
      tenantId: tenant.id,
      shipmentId: shipment.id,
      ndrEventId: ndrEvent.id,
      conversationId: started.conversationId,
      awb: shipment.awb,
      ok: true,
    });
  }

  return {
    conversation_id: started.conversationId,
    messages: started.messages,
  };
}

export function dbConvToEngineState(conv: typeof conversations.$inferSelect): EngineState {
  const slotsObj = (conv.slots ?? {}) as Record<string, unknown>;
  const {
    last_question,
    off_topic_count,
    pincode_fail_count,
    stop_clarify_pending,
    _chatTokenEnc: _ignoredTokenEnc,
    _simulateLostResponseOnce: _ignoredSimDrop,
    ...cleanSlots
  } = slotsObj;
  void _ignoredTokenEnc;
  void _ignoredSimDrop;

  return {
    state: conv.state as EngineState["state"],
    language: (conv.language as Language) || "en",
    slots: cleanSlots as EngineState["slots"],
    pending_action: (conv.pendingAction as EngineState["pending_action"]) ?? null,
    unclear_count: conv.unclearCount,
    off_topic_count: typeof off_topic_count === "number" ? off_topic_count : 0,
    pincode_fail_count: typeof pincode_fail_count === "number" ? pincode_fail_count : 0,
    last_question: typeof last_question === "string" ? last_question : null,
    outcome: conv.outcome ?? null,
    escalation_reason: conv.escalationReason ?? null,
    stop_clarify_pending: Boolean(stop_clarify_pending),
  };
}

function packSlotsForDb(
  state: EngineState,
  prevSlots?: unknown,
  consumeSimulateLostResponse = false,
): Record<string, unknown> {
  const prev = (prevSlots && typeof prevSlots === "object" ? prevSlots : {}) as Record<string, unknown>;
  const chatTokenEnc = typeof prev._chatTokenEnc === "string" ? prev._chatTokenEnc : undefined;
  const keepSimDrop = !consumeSimulateLostResponse && prev._simulateLostResponseOnce === true;

  return {
    ...state.slots,
    ...(state.last_question ? { last_question: state.last_question } : {}),
    ...(state.off_topic_count > 0 ? { off_topic_count: state.off_topic_count } : {}),
    ...(state.pincode_fail_count > 0 ? { pincode_fail_count: state.pincode_fail_count } : {}),
    ...(state.stop_clarify_pending ? { stop_clarify_pending: true } : {}),
    ...(chatTokenEnc ? { _chatTokenEnc: chatTokenEnc } : {}),
    ...(keepSimDrop ? { _simulateLostResponseOnce: true } : {}),
  };
}

async function acquireConversationLease(
  deps: OrchestratorDeps,
  conversationId: string,
  now: () => Date,
  sleep: (ms: number) => Promise<void>,
): Promise<typeof conversations.$inferSelect> {
  const deadline = now().getTime() + (deps.leaseWaitTimeoutMs ?? LEASE_WAIT_TIMEOUT_MS);

  while (true) {
    const attemptNow = now();
    const leaseUntil = new Date(attemptNow.getTime() + LEASE_DURATION_MS);

    const [claimed] = await deps.db
      .update(conversations)
      .set({ leaseUntil })
      .where(
        and(
          eq(conversations.id, conversationId),
          or(isNull(conversations.leaseUntil), lt(conversations.leaseUntil, attemptNow)),
        ),
      )
      .returning();

    if (claimed) {
      return claimed;
    }

    const [exists] = await deps.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (!exists) {
      throw new NotFoundError(`Conversation ${conversationId} not found`);
    }

    if (now().getTime() >= deadline) {
      throw new LeaseBusyError();
    }

    await sleep(LEASE_POLL_INTERVAL_MS);
  }
}

export async function processConversationTurn(
  deps: OrchestratorDeps,
  input: { conversationId: string; text: string; clientMsgId?: string },
): Promise<{ messages: Array<{ text: string }> }> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const { appEncKey } = getCryptoAndTiming(deps);

  const leased = await acquireConversationLease(deps, input.conversationId, now, sleep);

  try {
    const turnNow = now();

    // Transaction (a): dedupe + store inbound message + load context
    const inboundInfo = await deps.db.transaction(async (tx) => {
      if (input.clientMsgId) {
        const [dup] = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, leased.id),
              eq(messages.clientMsgId, input.clientMsgId),
            ),
          )
          .limit(1);
        if (dup) {
          return { duplicate: true as const };
        }
      }

      await tx.insert(messages).values({
        conversationId: leased.id,
        direction: "inbound",
        sender: "customer",
        body: input.text,
        clientMsgId: input.clientMsgId ?? null,
        createdAt: turnNow,
      });

      await tx
        .update(conversations)
        .set({ lastInboundAt: turnNow })
        .where(eq(conversations.id, leased.id));

      const [shipment] = await tx
        .select()
        .from(shipments)
        .where(eq(shipments.id, leased.shipmentId))
        .limit(1);
      const [ndr] = await tx
        .select()
        .from(ndrEvents)
        .where(eq(ndrEvents.id, leased.ndrEventId))
        .limit(1);
      const [tenant] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, leased.tenantId))
        .limit(1);

      const effectiveHash = effectivePhoneHashForShipment(shipment, appEncKey);
      let optedOut = leased.state === "OPTED_OUT";
      if (!optedOut && effectiveHash) {
        const [opted] = await tx
          .select({ tenantId: optOuts.tenantId })
          .from(optOuts)
          .where(and(eq(optOuts.tenantId, leased.tenantId), eq(optOuts.phoneHash, effectiveHash)))
          .limit(1);
        if (opted) optedOut = true;
      }

      await tx
        .insert(timelineEvents)
        .values({
          tenantId: leased.tenantId,
          shipmentId: leased.shipmentId,
          conversationId: leased.id,
          type: "customer_message",
          actor: "customer",
          summary: "Customer replied",
          createdAt: turnNow,
        });

      return {
        duplicate: false as const,
        shipment: shipment!,
        ndr: ndr!,
        tenant: tenant!,
        optedOut,
      };
    });

    if (inboundInfo.duplicate) {
      return { messages: [] };
    }

    const { shipment, ndr, tenant, optedOut } = inboundInfo;

    const normalizedText = normalizeText(input.text);
    const isHumanModeOrState = leased.mode === "human" || leased.state === "HUMAN";
    const isExplicitStop = parseOptOut(normalizedText) === "opt_out";

    if (optedOut || leased.state === "CLOSED") {
      return { messages: [] };
    }
    if (isHumanModeOrState && !isExplicitStop) {
      return { messages: [] };
    }

    const apiKey = decryptSecret(tenant.apiKeyEnc, appEncKey);
    const brandConfig = await loadBrandConfig(deps.db, shipment.brand);
    const facts = toShipmentFacts(shipment, ndr);
    const currentEngineState = dbConvToEngineState(leased);
    const turnInputState =
      isHumanModeOrState && isExplicitStop
        ? { ...currentEngineState, state: "AWAITING_REPLY" as const }
        : currentEngineState;

    const engineResult = await handleTurn(turnInputState, input.text, {
      now: turnNow,
      brandConfig,
      shipment: facts,
      checkPincode: async (pincode) => {
        try {
          const res = await deps.tms.checkPincode(
            { tenantId: tenant.id, apiKey, kind: "read" },
            pincode,
          );
          return { valid: res.data.valid, serviceable: res.data.serviceable };
        } catch {
          return { valid: true, serviceable: false };
        }
      },
      classify:
        deps.classify ??
        createLlmClassifier({
          db: deps.db,
          conversationId: leased.id,
          customerName: shipment.customerName,
          sleep,
        }),
    });

    const hasNonOptOutTmsWrite = engineResult.actions.some(
      (a) => a.type === "execute_tms" && a.op_type !== "opt_out",
    );
    const shouldSimulateDrop =
      hasNonOptOutTmsWrite &&
      Boolean((leased.slots as Record<string, unknown> | null)?._simulateLostResponseOnce);

    // Transaction (b): versioned state update
    let currentVersion = leased.version;
    const nextSlotsDb = packSlotsForDb(engineResult.state, leased.slots, shouldSimulateDrop);
    const [updatedConv] = await deps.db
      .update(conversations)
      .set({
        state: engineResult.state.state,
        language: engineResult.state.language,
        slots: nextSlotsDb,
        pendingAction: engineResult.state.pending_action,
        unclearCount: engineResult.state.unclear_count,
        outcome: engineResult.state.outcome,
        escalationReason: engineResult.state.escalation_reason,
        version: currentVersion + 1,
      })
      .where(and(eq(conversations.id, leased.id), eq(conversations.version, currentVersion)))
      .returning();

    const hasLocalOptOut = engineResult.actions.some((a) => a.type === "opt_out_local");

    if (!updatedConv) {
      if (!hasLocalOptOut) {
        const [latest] = await deps.db
          .select({ mode: conversations.mode, state: conversations.state })
          .from(conversations)
          .where(eq(conversations.id, leased.id))
          .limit(1);
        if (
          latest &&
          (latest.mode === "human" ||
            latest.state === "HUMAN" ||
            latest.state === "OPTED_OUT" ||
            latest.state === "CLOSED")
        ) {
          return { messages: [] };
        }
      }
      throw new LeaseBusyError("Conversation modified concurrently");
    }
    currentVersion = updatedConv.version;

    const outboundTexts: Array<{ text: string }> = [];

    const effectivePhoneHash = effectivePhoneHashForShipment(shipment, appEncKey);

    // STOP: local block FIRST (phone-level for real numbers, shipment-scoped for shared sandbox numbers),
    // send single optout.ack, THEN call TMS opt-out
    if (hasLocalOptOut) {
      if (effectivePhoneHash) {
        await deps.db
          .insert(optOuts)
          .values({
            tenantId: tenant.id,
            phoneHash: effectivePhoneHash,
            conversationId: leased.id,
            createdAt: turnNow,
          })
          .onConflictDoNothing();
      }

      await deps.db.insert(timelineEvents).values({
        tenantId: tenant.id,
        shipmentId: shipment.id,
        conversationId: leased.id,
        type: "opt_out_blocked_local",
        actor: "system",
        summary: effectivePhoneHash
          ? "Customer opted out; local phone block enforced"
          : "Customer opted out; local shipment block enforced",
        dedupeKey: `optout_local:${leased.id}`,
        createdAt: turnNow,
      }).onConflictDoNothing({ target: timelineEvents.dedupeKey });

      for (const reply of engineResult.replies) {
        const sent = await sendOutbound(deps.db, {
          tenantId: tenant.id,
          conversationId: leased.id,
          phoneHash: effectivePhoneHash,
          sender: "bot",
          body: reply.text,
          templateKey: reply.template_key,
          allowOptOutAck: true,
          now: now(),
        });
        if (sent.sent) {
          outboundTexts.push({ text: reply.text });
        }
      }

      const optExec = engineResult.actions.find(
        (a) => a.type === "execute_tms" && a.op_type === "opt_out",
      );
      if (optExec && optExec.type === "execute_tms") {
        await executeOperation(
          { db: deps.db, tms: deps.tms, now, sleep },
          {
            tenantId: tenant.id,
            shipmentId: shipment.id,
            ndrEventId: ndr.id,
            awb: shipment.awb,
            conversationId: leased.id,
            apiKey,
            opType: "opt_out",
            payload: optExec.payload,
            requestedBy: "bot",
          },
        );
      }

      return { messages: outboundTexts };
    }

    // Non-opt-out TMS write (must finish and verify before returning!)
    const tmsWriteAction = engineResult.actions.find((a) => a.type === "execute_tms");
    if (tmsWriteAction && tmsWriteAction.type === "execute_tms" && tmsWriteAction.op_type !== "opt_out") {
      try {
        const opRes = await executeOperation(
          { db: deps.db, tms: deps.tms, now, sleep },
          {
            tenantId: tenant.id,
            shipmentId: shipment.id,
            ndrEventId: ndr.id,
            awb: shipment.awb,
            conversationId: leased.id,
            apiKey,
            opType: tmsWriteAction.op_type,
            payload: tmsWriteAction.payload,
            requestedBy: "bot",
            simulateLostResponseOnce: shouldSimulateDrop,
          },
        );

        const postNow = now();
        if (opRes.status === "succeeded") {
          const verified = renderVerifiedReply(engineResult.state, tmsWriteAction.op_type);
          await deps.db
            .update(conversations)
            .set({
              state: verified.state.state,
              outcome: verified.state.outcome,
              pendingAction: null,
              resolvedAt: postNow,
              version: currentVersion + 1,
            })
            .where(and(eq(conversations.id, leased.id), eq(conversations.version, currentVersion)));

          const sent = await sendOutbound(deps.db, {
            tenantId: tenant.id,
            conversationId: leased.id,
            phoneHash: effectivePhoneHash,
            sender: "bot",
            body: verified.reply.text,
            templateKey: verified.reply.template_key,
            now: postNow,
          });
          if (sent.sent) outboundTexts.push({ text: verified.reply.text });
        } else if (opRes.status === "unknown") {
          const verifyingText = renderTemplate(engineResult.state.language, "pending.verifying");
          const sent = await sendOutbound(deps.db, {
            tenantId: tenant.id,
            conversationId: leased.id,
            phoneHash: effectivePhoneHash,
            sender: "bot",
            body: verifyingText,
            templateKey: "pending.verifying",
            now: postNow,
          });
          if (sent.sent) outboundTexts.push({ text: verifyingText });
        } else {
          // Definitive failure (e.g. 422): revert to COLLECTING and prompt customer
          await deps.db
            .update(conversations)
            .set({
              state: "COLLECTING",
              pendingAction: null,
              outcome: null,
              version: currentVersion + 1,
            })
            .where(and(eq(conversations.id, leased.id), eq(conversations.version, currentVersion)));

          let failKey: "date.sunday" | "date.outOfRange" | "ask.change" = "ask.change";
          let failText = renderTemplate(engineResult.state.language, "ask.change");
          if (opRes.errorCode === "SUNDAY") {
            failKey = "date.sunday";
            const nextMon = getIstParts(postNow, 1).dayOfWeek === 0 ? getIstParts(postNow, 2) : getIstParts(postNow, 1);
            failText = renderTemplate(engineResult.state.language, "date.sunday", {
              suggestedLabel: formatDateLabel(nextMon.dateStr),
            });
          } else if (opRes.errorCode?.includes("DATE")) {
            failKey = "date.outOfRange";
            failText = renderTemplate(engineResult.state.language, "date.outOfRange", {
              validRangeLabel: validRangeLabel(postNow),
            });
          }
          const sent = await sendOutbound(deps.db, {
            tenantId: tenant.id,
            conversationId: leased.id,
            phoneHash: effectivePhoneHash,
            sender: "bot",
            body: failText,
            templateKey: failKey,
            now: postNow,
          });
          if (sent.sent) outboundTexts.push({ text: failText });
        }
      } catch (err) {
        if (err instanceof OperationPayloadConflictError) {
          const handoffText = renderTemplate(engineResult.state.language, "handoff");
          await deps.db
            .update(conversations)
            .set({
              state: "HUMAN",
              escalationReason: "payload_conflict",
              version: currentVersion + 1,
            })
            .where(and(eq(conversations.id, leased.id), eq(conversations.version, currentVersion)));
          const sent = await sendOutbound(deps.db, {
            tenantId: tenant.id,
            conversationId: leased.id,
            phoneHash: effectivePhoneHash,
            sender: "bot",
            body: handoffText,
            templateKey: "handoff",
            now: now(),
          });
          if (sent.sent) outboundTexts.push({ text: handoffText });
        } else {
          throw err;
        }
      }

      return { messages: outboundTexts };
    }

    // Standard replies (collecting / confirming / close / escalate / redirect / nopromise)
    for (const action of engineResult.actions) {
      if (action.type === "escalate" || action.type === "close") {
        await deps.db.insert(timelineEvents).values({
          tenantId: tenant.id,
          shipmentId: shipment.id,
          conversationId: leased.id,
          type: action.type === "escalate" ? "conversation_escalated" : "conversation_closed",
          actor: "bot",
          summary: `${action.type}: ${action.reason}`,
          createdAt: now(),
        });
      }
    }

    for (const reply of engineResult.replies) {
      const sent = await sendOutbound(deps.db, {
        tenantId: tenant.id,
        conversationId: leased.id,
        phoneHash: effectivePhoneHash,
        sender: "bot",
        body: reply.text,
        templateKey: reply.template_key,
        now: now(),
      });
      if (sent.sent) {
        outboundTexts.push({ text: reply.text });
      }
    }

    return { messages: outboundTexts };
  } finally {
    await deps.db
      .update(conversations)
      .set({ leaseUntil: null })
      .where(eq(conversations.id, leased.id));
  }
}
