import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import {
  conversations,
  messages,
  ndrEvents,
  shipments,
  tenants,
  timelineEvents,
  tmsOperations,
} from "@/db/schema";
import { decryptSecret, sha256Hex } from "./crypto";
import { decryptChatUrlFromSlots, getCryptoAndTiming, NotFoundError } from "./orchestrator";
import type { TmsClient } from "@/tms/schemas";

export interface QueueFilterParams {
  state?: string;
  reason?: string;
  brand?: string;
  city?: string;
  lang?: string;
  needsHuman?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}

function maskPhoneLast4(phoneLast4: string | null): string | null {
  if (!phoneLast4) return null;
  return `••••••${phoneLast4}`;
}

export async function getQueueFilterOptions(db: DbClient): Promise<{
  brands: string[];
  cities: string[];
}> {
  const brandRows = await db
    .selectDistinct({ brand: shipments.brand })
    .from(shipments)
    .orderBy(asc(shipments.brand));
  const cityRows = await db
    .selectDistinct({ city: shipments.city })
    .from(shipments)
    .orderBy(asc(shipments.city));

  return {
    brands: brandRows.map((r) => r.brand).filter((v): v is string => Boolean(v)),
    cities: cityRows.map((r) => r.city).filter((v): v is string => Boolean(v)),
  };
}

export async function getShipmentQueue(
  db: DbClient,
  params: QueueFilterParams = {},
  appEncKey?: string,
) {
  const limit = Math.min(Math.max(1, params.limit ?? 25), 100);
  const offset = params.cursor ? Math.max(0, Number(params.cursor) || 0) : 0;

  const conditions = [];
  if (params.brand) {
    conditions.push(eq(shipments.brand, params.brand));
  }
  if (params.city) {
    conditions.push(eq(shipments.city, params.city));
  }
  if (params.reason) {
    conditions.push(eq(ndrEvents.reasonCode, params.reason));
  }
  if (params.lang) {
    conditions.push(
      sql`coalesce(${conversations.language}, ${shipments.preferredLanguage}, 'en') = ${params.lang}`,
    );
  }
  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(or(ilike(shipments.awb, pattern), ilike(ndrEvents.ndrId, pattern)));
  }
  if (params.state) {
    if (params.state === "UNCONTACTED") {
      conditions.push(isNull(conversations.id));
    } else {
      conditions.push(eq(conversations.state, params.state));
    }
  }
  if (params.needsHuman) {
    conditions.push(
      or(
        inArray(conversations.state, ["ESCALATED", "HUMAN"]),
        sql`exists (select 1 from tms_operations op where op.ndr_event_id = ${ndrEvents.id} and op.status = 'unknown')`,
      ),
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      shipmentId: shipments.id,
      tenantId: shipments.tenantId,
      awb: shipments.awb,
      brand: shipments.brand,
      customerName: shipments.customerName,
      phoneLast4: shipments.phoneLast4,
      preferredLanguage: shipments.preferredLanguage,
      city: shipments.city,
      pincode: shipments.pincode,
      codAmount: shipments.codAmount,
      paymentMode: shipments.paymentMode,
      tmsStatus: shipments.tmsStatus,
      syncedAt: shipments.syncedAt,
      ndrId: ndrEvents.ndrId,
      ndrEventId: ndrEvents.id,
      reasonCode: ndrEvents.reasonCode,
      attemptedAt: ndrEvents.attemptedAt,
      ndrSource: ndrEvents.source,
      conversationId: conversations.id,
      conversationState: conversations.state,
      conversationMode: conversations.mode,
      conversationLanguage: conversations.language,
      conversationOutcome: conversations.outcome,
      escalationReason: conversations.escalationReason,
      firstOutboundAt: conversations.firstOutboundAt,
      resolvedAt: conversations.resolvedAt,
      slots: conversations.slots,
    })
    .from(shipments)
    .innerJoin(ndrEvents, eq(ndrEvents.shipmentId, shipments.id))
    .leftJoin(conversations, eq(conversations.ndrEventId, ndrEvents.id))
    .where(whereClause)
    .orderBy(desc(ndrEvents.createdAt), desc(shipments.id))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const encKey = appEncKey ?? getCryptoAndTiming({}).appEncKey;

  const items = pageRows.map((r) => ({
    id: r.shipmentId,
    awb: r.awb,
    ndrId: r.ndrId,
    brand: r.brand,
    customerName: r.customerName,
    phoneMasked: maskPhoneLast4(r.phoneLast4),
    city: r.city,
    pincode: r.pincode,
    codAmount: r.codAmount,
    paymentMode: r.paymentMode,
    tmsStatus: r.tmsStatus,
    reasonCode: r.reasonCode,
    language: r.conversationLanguage ?? r.preferredLanguage ?? "en",
    state: r.conversationState ?? "UNCONTACTED",
    mode: r.conversationMode ?? null,
    outcome: r.conversationOutcome ?? null,
    escalationReason: r.escalationReason ?? null,
    conversationId: r.conversationId ?? null,
    chatUrl: r.slots ? decryptChatUrlFromSlots(r.slots, encKey) : null,
    attemptedAt: r.attemptedAt ? r.attemptedAt.toISOString() : null,
    firstOutboundAt: r.firstOutboundAt ? r.firstOutboundAt.toISOString() : null,
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    source: r.ndrSource ?? null,
  }));

  return {
    items,
    nextCursor: hasMore ? String(offset + limit) : null,
  };
}

export async function getShipmentDetail(
  db: DbClient,
  shipmentId: string,
  options: { refresh?: boolean; tms?: TmsClient; appEncKey?: string } = {},
) {
  const [shipmentRow] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, shipmentId))
    .limit(1);

  if (!shipmentRow) {
    throw new NotFoundError("Shipment not found");
  }

  let currentShipment = shipmentRow;
  let liveTmsError: string | null = null;

  if (options.refresh && options.tms) {
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, shipmentRow.tenantId))
      .limit(1);
    if (tenant) {
      try {
        const encKey = options.appEncKey ?? getCryptoAndTiming({}).appEncKey;
        const apiKey = decryptSecret(tenant.apiKeyEnc, encKey);
        const { data: live } = await options.tms.getShipment(
          { tenantId: tenant.id, apiKey, kind: "read" },
          shipmentRow.awb,
        );
        const [updated] = await db
          .update(shipments)
          .set({
            line1: live.address.line1,
            landmark: live.address.landmark ?? null,
            city: live.address.city,
            pincode: live.address.pincode,
            paymentMode: live.payment_mode,
            tmsStatus: live.status,
            syncedAt: new Date(),
          })
          .where(eq(shipments.id, shipmentRow.id))
          .returning();
        if (updated) currentShipment = updated;
      } catch {
        liveTmsError = "Could not refresh from TMS; showing cached shipment data";
      }
    }
  }

  const [ndr] = await db
    .select()
    .from(ndrEvents)
    .where(eq(ndrEvents.shipmentId, currentShipment.id))
    .orderBy(desc(ndrEvents.createdAt))
    .limit(1);

  const [conv] = ndr
    ? await db
        .select()
        .from(conversations)
        .where(eq(conversations.ndrEventId, ndr.id))
        .orderBy(desc(conversations.createdAt))
        .limit(1)
    : [];

  const msgRows = conv
    ? await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conv.id))
        .orderBy(asc(messages.createdAt), asc(messages.id))
    : [];

  const opRows = await db
    .select()
    .from(tmsOperations)
    .where(eq(tmsOperations.shipmentId, currentShipment.id))
    .orderBy(desc(tmsOperations.createdAt));

  const timelineRows = await db
    .select()
    .from(timelineEvents)
    .where(eq(timelineEvents.shipmentId, currentShipment.id))
    .orderBy(asc(timelineEvents.id));

  const encKey = options.appEncKey ?? getCryptoAndTiming({}).appEncKey;
  const chatUrl = conv ? decryptChatUrlFromSlots(conv.slots, encKey) : null;
  const firstCustomerInbound = msgRows.find((m) => m.direction === "inbound");

  return {
    shipment: {
      id: currentShipment.id,
      tenantId: currentShipment.tenantId,
      awb: currentShipment.awb,
      brand: currentShipment.brand,
      customerName: currentShipment.customerName,
      phoneMasked: maskPhoneLast4(currentShipment.phoneLast4),
      preferredLanguage: currentShipment.preferredLanguage,
      line1: currentShipment.line1,
      landmark: currentShipment.landmark,
      city: currentShipment.city,
      pincode: currentShipment.pincode,
      paymentMode: currentShipment.paymentMode,
      codAmount: currentShipment.codAmount,
      items: currentShipment.items,
      tmsStatus: currentShipment.tmsStatus,
      syncedAt: currentShipment.syncedAt?.toISOString() ?? null,
    },
    ndr: ndr
      ? {
          id: ndr.id,
          ndrId: ndr.ndrId,
          reasonCode: ndr.reasonCode,
          courierRemark: ndr.courierRemark,
          attemptNo: ndr.attemptNo,
          attemptedAt: ndr.attemptedAt?.toISOString() ?? null,
          status: ndr.status,
          source: ndr.source,
        }
      : null,
    conversation: conv
      ? {
          id: conv.id,
          channel: conv.channel,
          state: conv.state,
          mode: conv.mode,
          language: conv.language,
          version: conv.version,
          outcome: conv.outcome,
          escalationReason: conv.escalationReason,
          pendingAction: conv.pendingAction,
          firstOutboundAt: conv.firstOutboundAt?.toISOString() ?? null,
          lastInboundAt: conv.lastInboundAt?.toISOString() ?? null,
          firstReplyAt: firstCustomerInbound?.createdAt?.toISOString() ?? null,
          resolvedAt: conv.resolvedAt?.toISOString() ?? null,
          chatUrl,
          messages: msgRows.map((m) => ({
            id: m.id,
            direction: m.direction,
            sender: m.sender,
            body: m.body,
            templateKey: m.templateKey,
            createdAt: m.createdAt?.toISOString() ?? null,
          })),
        }
      : null,
    operations: opRows.map((op) => ({
      id: op.id,
      opType: op.opType,
      opClass: op.opClass,
      payload: op.payload,
      idempotencyKey: op.idempotencyKey,
      status: op.status,
      attempts: op.attempts,
      attemptLog: op.attemptLog,
      lastError: op.lastError,
      requestedBy: op.requestedBy,
      verifiedAt: op.verifiedAt?.toISOString() ?? null,
      createdAt: op.createdAt?.toISOString() ?? null,
    })),
    timeline: timelineRows.map((ev) => ({
      id: ev.id,
      type: ev.type,
      actor: ev.actor,
      summary: ev.summary,
      data: ev.data,
      createdAt: ev.createdAt?.toISOString() ?? null,
    })),
    liveTmsError,
  };
}

export async function getChatViewByToken(db: DbClient, token: string, afterIso?: string) {
  const tokenHash = sha256Hex(token);
  const [conv] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.chatTokenHash, tokenHash))
    .limit(1);

  if (!conv) {
    throw new NotFoundError("Chat link not found");
  }

  const [shipment] = await db
    .select({ awb: shipments.awb, brand: shipments.brand })
    .from(shipments)
    .where(eq(shipments.id, conv.shipmentId))
    .limit(1);

  const afterDate = afterIso && !Number.isNaN(Date.parse(afterIso)) ? new Date(afterIso) : null;
  const msgRows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      sender: messages.sender,
      body: messages.body,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      afterDate
        ? and(eq(messages.conversationId, conv.id), gt(messages.createdAt, afterDate))
        : eq(messages.conversationId, conv.id),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));

  return {
    conversationId: conv.id,
    brand: shipment?.brand ?? "WapasMat",
    awbLast4: shipment?.awb.slice(-4) ?? "0000",
    state: conv.state,
    language: conv.language,
    closed: conv.state === "CLOSED" || conv.state === "OPTED_OUT",
    optedOut: conv.state === "OPTED_OUT",
    messages: msgRows.map((m) => ({
      id: m.id,
      direction: m.direction,
      sender: m.sender,
      body: m.body,
      createdAt: m.createdAt?.toISOString() ?? null,
    })),
  };
}

export async function getConversationMessagesPoll(
  db: DbClient,
  conversationId: string,
  afterIso?: string,
) {
  const [conv] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);

  if (!conv) {
    throw new NotFoundError("Conversation not found");
  }

  const afterDate = afterIso && !Number.isNaN(Date.parse(afterIso)) ? new Date(afterIso) : null;
  const msgRows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      sender: messages.sender,
      body: messages.body,
      templateKey: messages.templateKey,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      afterDate
        ? and(eq(messages.conversationId, conv.id), gt(messages.createdAt, afterDate))
        : eq(messages.conversationId, conv.id),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));

  return {
    id: conv.id,
    state: conv.state,
    mode: conv.mode,
    version: conv.version,
    language: conv.language,
    pendingAction: conv.pendingAction,
    outcome: conv.outcome,
    escalationReason: conv.escalationReason,
    messages: msgRows.map((m) => ({
      id: m.id,
      direction: m.direction,
      sender: m.sender,
      body: m.body,
      templateKey: m.templateKey,
      createdAt: m.createdAt?.toISOString() ?? null,
    })),
  };
}
