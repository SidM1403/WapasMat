import { randomBytes } from "node:crypto";
import { and, eq, notInArray } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import {
  conversations,
  messages,
  ndrEvents,
  optOuts,
  shipments,
  tenants,
  timelineEvents,
} from "@/db/schema";
import { renderVerifiedReply } from "@/engine/machine";
import {
  isActionAllowed,
  parseFixedRtoReason,
  validateDeliveryDate,
  validateDeliverySlot,
} from "@/engine/validate";
import { decryptSecret, effectivePhoneHashForShipment, encryptSecret, sha256Hex } from "./crypto";
import { log } from "./log";
import {
  dbConvToEngineState,
  decryptChatUrlFromSlots,
  getCryptoAndTiming,
  loadBrandConfig,
  NotFoundError,
  startConversationForNdr,
  upsertNdrAndShipment,
} from "./orchestrator";
import { sendOutbound } from "./outbound";
import { executeOperation, OperationPayloadConflictError } from "@/tms/executor";
import {
  addressPayloadSchema,
  paymentModePayloadSchema,
  reattemptPayloadSchema,
  rtoPayloadSchema,
  type TmsClient,
} from "@/tms/schemas";
import { ensurePrimaryTenant } from "@/tms/sync";

export class VersionConflictError extends Error {
  constructor(message = "Conversation changed, reload") {
    super(message);
    this.name = "VersionConflictError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class OptedOutError extends Error {
  constructor(message = "Customer opted out") {
    super(message);
    this.name = "OptedOutError";
  }
}

export class PromiseBlockedError extends Error {
  constructor(message = "Message blocked: cannot promise discounts, refunds, waivers, or free delivery") {
    super(message);
    this.name = "PromiseBlockedError";
  }
}

export class ActionValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ActionValidationError";
  }
}

const BANNED_PROMISE_RE =
  /(?:\b(?:discount|refund|cashback|waiver|waive|free\s+delivery|compensation|guarantee)\b|\d+\s*%\s*off|छूट|रिफंड|तहफ़ीफ़|தள்ளுபடி|பணம்\s+திரும்ப)/iu;

export interface ConsoleActionDeps {
  db: DbClient;
  tms?: TmsClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  appEncKey?: string;
  hashPepper?: string;
  tmsApiKey?: string;
  reminderDelayMinutes?: number;
  escalateAfterMinutes?: number;
}

export async function startOutreachForShipment(
  deps: ConsoleActionDeps,
  shipmentId: string,
  actor = "agent",
): Promise<{ conversationId: string; chatUrl: string }> {
  const now = deps.now ?? (() => new Date());
  const currentNow = now();

  const [shipment] = await deps.db
    .select()
    .from(shipments)
    .where(eq(shipments.id, shipmentId))
    .limit(1);

  if (!shipment) {
    throw new NotFoundError("Shipment not found");
  }

  const [ndr] = await deps.db
    .select()
    .from(ndrEvents)
    .where(eq(ndrEvents.shipmentId, shipment.id))
    .limit(1);

  if (!ndr) {
    throw new NotFoundError("No NDR event found for shipment");
  }

  const { appEncKey } = getCryptoAndTiming(deps);
  const effectivePhoneHash = effectivePhoneHashForShipment(shipment, appEncKey);
  if (effectivePhoneHash) {
    const [opted] = await deps.db
      .select({ tenantId: optOuts.tenantId })
      .from(optOuts)
      .where(and(eq(optOuts.tenantId, shipment.tenantId), eq(optOuts.phoneHash, effectivePhoneHash)))
      .limit(1);
    if (opted) {
      throw new ConflictError("Customer has opted out");
    }
  }

  const [existingActive] = await deps.db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.ndrEventId, ndr.id),
        notInArray(conversations.state, ["RESOLVED", "CLOSED", "OPTED_OUT"]),
      ),
    )
    .limit(1);

  if (existingActive) {
    throw new ConflictError("Active conversation already exists for this NDR");
  }

  const started = await startConversationForNdr(
    {
      db: deps.db,
      appEncKey: deps.appEncKey,
      hashPepper: deps.hashPepper,
      reminderDelayMinutes: deps.reminderDelayMinutes,
      escalateAfterMinutes: deps.escalateAfterMinutes,
    },
    {
      tenantId: shipment.tenantId,
      shipment,
      ndrEvent: ndr,
      channel: "web",
      actor,
      reuseActiveOnly: false,
      now: currentNow,
    },
  );

  if (started.optedOut) {
    throw new ConflictError("Customer has opted out");
  }
  if (!started.created) {
    throw new ConflictError("Conversation already exists for this NDR");
  }

  return {
    conversationId: started.conversationId,
    chatUrl: started.chatUrl ?? `/c/${started.conversationId}`,
  };
}

export async function startBatchOutreach(
  deps: ConsoleActionDeps,
  ids: string[],
): Promise<{ started: number; skipped: number }> {
  let started = 0;
  let skipped = 0;
  for (const id of ids) {
    try {
      await startOutreachForShipment(deps, id, "agent_batch");
      started += 1;
    } catch {
      skipped += 1;
    }
  }
  return { started, skipped };
}

export async function createDemoNdrAndStartOutreach(
  deps: ConsoleActionDeps & { tms: TmsClient },
  input: {
    reason_code: string;
    language: string;
    customer_name: string;
    simulate_lost_response?: boolean;
  },
): Promise<{ awb: string; shipmentId: string; conversationId: string; chatUrl: string }> {
  const now = deps.now ?? (() => new Date());
  const { appEncKey, hashPepper, reminderDelayMinutes, escalateAfterMinutes } =
    getCryptoAndTiming(deps);

  const primary = await ensurePrimaryTenant(deps.db, {
    tmsApiKey: deps.tmsApiKey,
    appEncKey,
    now,
  });

  if (!primary) {
    throw new ActionValidationError("NO_PRIMARY_TENANT", "Primary TMS_API_KEY is not configured");
  }

  const apiKey = decryptSecret(primary.apiKeyEnc, appEncKey);
  const tmsCtx = { tenantId: primary.id, apiKey, kind: "write" as const };
  const sandboxLanguage = input.language === "hinglish" ? "en" : input.language;
  const createdNdr = await deps.tms.createSandboxNdr(tmsCtx, {
    reason_code: input.reason_code,
    language: sandboxLanguage,
    customer_name: input.customer_name,
  });

  const shipRes = await deps.tms.getShipment(
    { tenantId: primary.id, apiKey, kind: "read" },
    createdNdr.data.awb,
  );

  const currentNow = now();
  const ndrForUpsert = {
    ...createdNdr.data,
    customer: {
      ...createdNdr.data.customer,
      preferred_language: input.language,
    },
  };
  const { shipment, ndrEvent } = await upsertNdrAndShipment(deps.db, {
    tenantId: primary.id,
    ndrItem: ndrForUpsert,
    tmsShipment: shipRes.data,
    appEncKey,
    hashPepper,
    now: currentNow,
    source: "demo",
  });

  const started = await startConversationForNdr(
    {
      db: deps.db,
      appEncKey,
      hashPepper,
      reminderDelayMinutes,
      escalateAfterMinutes,
    },
    {
      tenantId: primary.id,
      shipment,
      ndrEvent,
      tmsOptedOut: Boolean(shipRes.data.opted_out),
      channel: "web",
      actor: "demo",
      reuseActiveOnly: false,
      simulateLostResponseOnce: Boolean(input.simulate_lost_response),
      now: currentNow,
    },
  );

  let resolvedChatUrl = started.chatUrl ?? "";
  if (!started.optedOut && (!resolvedChatUrl || (!started.created && (input.simulate_lost_response || input.language === "hinglish")))) {
    const [conv] = await deps.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, started.conversationId))
      .limit(1);
    if (conv) {
      let nextChatUrl = decryptChatUrlFromSlots(conv.slots, appEncKey);
      let nextTokenHash = conv.chatTokenHash;
      const baseSlots =
        conv.slots && typeof conv.slots === "object"
          ? { ...(conv.slots as Record<string, unknown>) }
          : {};
      if (!nextChatUrl) {
        const rawChatToken = randomBytes(24).toString("base64url");
        nextTokenHash = sha256Hex(rawChatToken);
        baseSlots._chatTokenEnc = encryptSecret(rawChatToken, appEncKey);
        nextChatUrl = `/c/${rawChatToken}`;
      }
      if (input.simulate_lost_response) {
        baseSlots._simulateLostResponseOnce = true;
      }
      const nextLanguage = !conv.lastInboundAt ? input.language : conv.language;
      await deps.db
        .update(conversations)
        .set({
          chatTokenHash: nextTokenHash,
          language: nextLanguage,
          slots: baseSlots,
        })
        .where(eq(conversations.id, conv.id));
      resolvedChatUrl = nextChatUrl;
    }
  }

  if (input.simulate_lost_response) {
    await deps.db
      .insert(timelineEvents)
      .values({
        tenantId: primary.id,
        shipmentId: shipment.id,
        conversationId: started.conversationId,
        type: "simulation_armed",
        actor: "simulation",
        summary: "Simulation armed: first successful TMS write response will be discarded",
        data: { simulated: true },
        dedupeKey: `sim_armed:${started.conversationId}`,
        createdAt: currentNow,
      })
      .onConflictDoNothing({ target: timelineEvents.dedupeKey });
  }

  log.info("demo_ndr_created", {
    tenantId: primary.id,
    shipmentId: shipment.id,
    conversationId: started.conversationId,
    awb: shipment.awb,
    ok: true,
  });

  return {
    awb: shipment.awb,
    shipmentId: shipment.id,
    conversationId: started.conversationId,
    chatUrl: resolvedChatUrl,
  };
}

export async function takeoverConversation(
  deps: Pick<ConsoleActionDeps, "db" | "now">,
  input: { conversationId: string; agentId: string; version: number },
): Promise<{ version: number; mode: "human" }> {
  const now = (deps.now ?? (() => new Date()))();
  const [exists] = await deps.db
    .select({ id: conversations.id, tenantId: conversations.tenantId, shipmentId: conversations.shipmentId })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);

  if (!exists) throw new NotFoundError("Conversation not found");

  const [updated] = await deps.db
    .update(conversations)
    .set({
      mode: "human",
      assignedAgentId: input.agentId,
      version: input.version + 1,
    })
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.version, input.version)))
    .returning();

  if (!updated) throw new VersionConflictError();

  await deps.db.insert(timelineEvents).values({
    tenantId: exists.tenantId,
    shipmentId: exists.shipmentId,
    conversationId: exists.id,
    type: "agent_takeover",
    actor: "agent",
    summary: "Agent took over conversation (AI paused)",
    createdAt: now,
  });

  return { version: updated.version, mode: "human" };
}

export async function releaseConversation(
  deps: Pick<ConsoleActionDeps, "db" | "now">,
  input: { conversationId: string; version: number },
): Promise<{ version: number; mode: "ai" }> {
  const now = (deps.now ?? (() => new Date()))();
  const [exists] = await deps.db
    .select({ id: conversations.id, tenantId: conversations.tenantId, shipmentId: conversations.shipmentId })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);

  if (!exists) throw new NotFoundError("Conversation not found");

  const [updated] = await deps.db
    .update(conversations)
    .set({
      mode: "ai",
      assignedAgentId: null,
      version: input.version + 1,
    })
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.version, input.version)))
    .returning();

  if (!updated) throw new VersionConflictError();

  await deps.db.insert(timelineEvents).values({
    tenantId: exists.tenantId,
    shipmentId: exists.shipmentId,
    conversationId: exists.id,
    type: "agent_released",
    actor: "agent",
    summary: "Agent released conversation back to AI",
    createdAt: now,
  });

  return { version: updated.version, mode: "ai" };
}

export async function sendAgentMessage(
  deps: Pick<ConsoleActionDeps, "db" | "now" | "appEncKey">,
  input: { conversationId: string; text: string; clientMsgId?: string },
): Promise<{ sent: boolean; duplicate: boolean }> {
  const now = (deps.now ?? (() => new Date()))();

  if (BANNED_PROMISE_RE.test(input.text)) {
    throw new PromiseBlockedError();
  }

  const [conv] = await deps.db
    .select()
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);

  if (!conv) throw new NotFoundError("Conversation not found");
  if (conv.state === "OPTED_OUT") throw new OptedOutError();
  if (conv.mode !== "human") {
    throw new ConflictError("Take over conversation before sending agent messages");
  }

  const { appEncKey } = getCryptoAndTiming({ appEncKey: deps.appEncKey });
  const [shipment] = await deps.db
    .select({
      id: shipments.id,
      phoneHash: shipments.phoneHash,
      phoneEnc: shipments.phoneEnc,
    })
    .from(shipments)
    .where(eq(shipments.id, conv.shipmentId))
    .limit(1);

  if (input.clientMsgId) {
    const [dup] = await deps.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(eq(messages.conversationId, conv.id), eq(messages.clientMsgId, input.clientMsgId)),
      )
      .limit(1);
    if (dup) {
      return { sent: true, duplicate: true };
    }
  }

  const res = await sendOutbound(deps.db, {
    tenantId: conv.tenantId,
    conversationId: conv.id,
    phoneHash: effectivePhoneHashForShipment(shipment, appEncKey),
    sender: "agent",
    body: input.text,
    clientMsgId: input.clientMsgId,
    now,
  });

  if (!res.sent) {
    if (res.reason === "opted_out") throw new OptedOutError();
    throw new ConflictError(`Could not send message (${res.reason ?? "blocked"})`);
  }

  return { sent: true, duplicate: false };
}

export async function closeConversationByAgent(
  deps: Pick<ConsoleActionDeps, "db" | "now">,
  input: { conversationId: string; reason: string; version: number },
): Promise<{ version: number; state: "CLOSED" }> {
  const now = (deps.now ?? (() => new Date()))();
  const [exists] = await deps.db
    .select({ id: conversations.id, tenantId: conversations.tenantId, shipmentId: conversations.shipmentId })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);

  if (!exists) throw new NotFoundError("Conversation not found");

  const [updated] = await deps.db
    .update(conversations)
    .set({
      state: "CLOSED",
      outcome: "closed_by_agent",
      escalationReason: input.reason,
      pendingAction: null,
      version: input.version + 1,
    })
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.version, input.version)))
    .returning();

  if (!updated) throw new VersionConflictError();

  await deps.db.insert(timelineEvents).values({
    tenantId: exists.tenantId,
    shipmentId: exists.shipmentId,
    conversationId: exists.id,
    type: "conversation_closed",
    actor: "agent",
    summary: `Closed by agent: ${input.reason}`,
    createdAt: now,
  });

  return { version: updated.version, state: "CLOSED" };
}

export async function executeAgentAction(
  deps: ConsoleActionDeps & { tms: TmsClient },
  input: {
    conversationId: string;
    type: "reattempt" | "address" | "payment_mode" | "rto";
    params: Record<string, unknown>;
    version: number;
  },
): Promise<{
  operation: Record<string, unknown>;
  conversationState: string;
  version: number;
}> {
  const now = deps.now ?? (() => new Date());
  const currentNow = now();
  const { appEncKey } = getCryptoAndTiming({ appEncKey: deps.appEncKey });

  const [conv] = await deps.db
    .select()
    .from(conversations)
    .where(eq(conversations.id, input.conversationId))
    .limit(1);

  if (!conv) throw new NotFoundError("Conversation not found");
  if (conv.state === "OPTED_OUT") throw new OptedOutError();
  if (conv.version !== input.version) throw new VersionConflictError();

  const [shipment] = await deps.db
    .select()
    .from(shipments)
    .where(eq(shipments.id, conv.shipmentId))
    .limit(1);
  const [tenant] = await deps.db
    .select()
    .from(tenants)
    .where(eq(tenants.id, conv.tenantId))
    .limit(1);

  if (!shipment || !tenant) throw new NotFoundError("Shipment or tenant missing");

  const brandConfig = await loadBrandConfig(deps.db, shipment.brand);
  if (!isActionAllowed(brandConfig, input.type)) {
    throw new ActionValidationError(
      "ACTION_DISALLOWED",
      `${input.type} is disabled for brand ${shipment.brand}`,
    );
  }

  const apiKey = decryptSecret(tenant.apiKeyEnc, appEncKey);
  let validatedPayload: Record<string, unknown>;

  if (input.type === "reattempt") {
    const parsed = reattemptPayloadSchema.safeParse(input.params);
    if (!parsed.success) {
      throw new ActionValidationError("INVALID_PAYLOAD", "Invalid reattempt date or slot");
    }
    const dateRes = validateDeliveryDate({ type: "date", value: parsed.data.date }, currentNow);
    if (!dateRes.ok) {
      throw new ActionValidationError(
        dateRes.reason === "sunday" ? "SUNDAY" : "DATE_OUT_OF_RANGE",
        dateRes.reason === "sunday"
          ? `No deliveries on Sunday; try ${dateRes.suggestedLabel}`
          : "Date must be between today and 3 days ahead (IST)",
      );
    }
    if (!validateDeliverySlot(parsed.data.date, parsed.data.slot, currentNow)) {
      throw new ActionValidationError("PAST_SLOT", "That delivery slot has already ended today");
    }
    validatedPayload = parsed.data;
  } else if (input.type === "address") {
    const parsed = addressPayloadSchema.safeParse(input.params);
    if (!parsed.success) {
      throw new ActionValidationError("INVALID_PAYLOAD", "Valid line1, city, and 6-digit pincode required");
    }
    const pinCheck = await deps.tms.checkPincode(
      { tenantId: tenant.id, apiKey, kind: "read" },
      parsed.data.pincode,
    );
    if (!pinCheck.data.valid || !pinCheck.data.serviceable) {
      throw new ActionValidationError(
        "PINCODE_UNSERVICEABLE",
        `Pincode ${parsed.data.pincode} is not serviceable`,
      );
    }
    validatedPayload = parsed.data;
  } else if (input.type === "payment_mode") {
    const parsed = paymentModePayloadSchema.safeParse({ mode: "prepaid", ...input.params });
    if (!parsed.success) {
      throw new ActionValidationError("INVALID_PAYLOAD", "Invalid payment mode");
    }
    validatedPayload = parsed.data;
  } else {
    const parsed = rtoPayloadSchema.safeParse(input.params);
    if (!parsed.success) {
      throw new ActionValidationError("INVALID_PAYLOAD", "RTO reason is required");
    }
    const fixedReason = parseFixedRtoReason(parsed.data.reason);
    if (!fixedReason) {
      throw new ActionValidationError(
        "INVALID_PAYLOAD",
        "RTO reason must be one of the fixed standard reasons",
      );
    }
    validatedPayload = { reason: fixedReason };
  }

  const prevSlots = (conv.slots ?? {}) as Record<string, unknown>;
  const shouldSimulateDrop = prevSlots._simulateLostResponseOnce === true;
  const cleanedSlots = { ...prevSlots };
  if (shouldSimulateDrop) {
    delete cleanedSlots._simulateLostResponseOnce;
  }

  const pendingAction = { type: input.type, payload: validatedPayload } as typeof conv.pendingAction;
  const [executingConv] = await deps.db
    .update(conversations)
    .set({
      state: "EXECUTING",
      pendingAction,
      slots: cleanedSlots,
      version: conv.version + 1,
    })
    .where(and(eq(conversations.id, conv.id), eq(conversations.version, input.version)))
    .returning();

  if (!executingConv) throw new VersionConflictError();

  try {
    const opRes = await executeOperation(
      { db: deps.db, tms: deps.tms, now, sleep: deps.sleep },
      {
        tenantId: tenant.id,
        shipmentId: shipment.id,
        ndrEventId: conv.ndrEventId,
        awb: shipment.awb,
        conversationId: conv.id,
        apiKey,
        opType: input.type,
        payload: validatedPayload,
        requestedBy: "agent",
        simulateLostResponseOnce: shouldSimulateDrop,
      },
    );

    if (opRes.status === "succeeded") {
      const postNow = now();
      const engineState = dbConvToEngineState(executingConv);
      engineState.pending_action = pendingAction as typeof engineState.pending_action;
      const verified = renderVerifiedReply(engineState, input.type);

      const [resolvedConv] = await deps.db
        .update(conversations)
        .set({
          state: verified.state.state,
          outcome: verified.state.outcome,
          pendingAction: null,
          resolvedAt: postNow,
          version: executingConv.version + 1,
        })
        .where(eq(conversations.id, executingConv.id))
        .returning();

      await sendOutbound(deps.db, {
        tenantId: tenant.id,
        conversationId: conv.id,
        phoneHash: shipment.phoneHash,
        sender: "agent",
        body: verified.reply.text,
        templateKey: verified.reply.template_key,
        now: postNow,
      });

      return {
        operation: opRes.operation as unknown as Record<string, unknown>,
        conversationState: resolvedConv?.state ?? "RESOLVED",
        version: resolvedConv?.version ?? executingConv.version + 1,
      };
    }

    if (opRes.status === "failed") {
      await deps.db
        .update(conversations)
        .set({
          state: "COLLECTING",
          pendingAction: null,
          version: executingConv.version + 1,
        })
        .where(eq(conversations.id, executingConv.id));
      throw new ActionValidationError(
        opRes.errorCode ?? "TMS_REJECTED",
        opRes.errorMessage ?? "TMS rejected this action",
      );
    }

    return {
      operation: opRes.operation as unknown as Record<string, unknown>,
      conversationState: executingConv.state,
      version: executingConv.version,
    };
  } catch (err) {
    if (err instanceof OperationPayloadConflictError) {
      throw new ConflictError(err.message);
    }
    throw err;
  }
}
