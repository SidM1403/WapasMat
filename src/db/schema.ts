import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name"),
  apiKeyHash: text("api_key_hash").notNull().unique(),
  apiKeyEnc: text("api_key_enc").notNull(),
  isPrimary: boolean("is_primary").default(false),
  blockedUntil: timestamp("blocked_until", { withTimezone: true }),
  webhookSecret: text("webhook_secret"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}).enableRLS();

export const shipments = pgTable(
  "shipments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    awb: text("awb").notNull(),
    brand: text("brand").notNull(),
    customerName: text("customer_name"),
    phoneEnc: text("phone_enc"),
    phoneHash: text("phone_hash"),
    phoneLast4: text("phone_last4"),
    preferredLanguage: text("preferred_language"),
    line1: text("line1"),
    landmark: text("landmark"),
    city: text("city"),
    pincode: text("pincode"),
    paymentMode: text("payment_mode"),
    codAmount: integer("cod_amount"),
    items: jsonb("items"),
    tmsStatus: text("tms_status"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
  },
  (t) => [unique("shipments_tenant_id_awb_unique").on(t.tenantId, t.awb)],
).enableRLS();

export const ndrEvents = pgTable(
  "ndr_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id),
    ndrId: text("ndr_id").notNull(),
    reasonCode: text("reason_code").notNull(),
    courierRemark: text("courier_remark"),
    attemptNo: integer("attempt_no"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }),
    status: text("status").notNull().default("open"),
    source: text("source"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    unique("ndr_events_tenant_id_ndr_id_unique").on(t.tenantId, t.ndrId),
    index("ndr_events_tenant_status_attempted_idx").on(
      t.tenantId,
      t.status,
      t.attemptedAt.desc(),
    ),
  ],
).enableRLS();

export const agents = pgTable("agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name"),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}).enableRLS();

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id),
    ndrEventId: uuid("ndr_event_id")
      .notNull()
      .references(() => ndrEvents.id),
    channel: text("channel").notNull(),
    state: text("state").notNull(),
    mode: text("mode").notNull().default("ai"),
    language: text("language").notNull().default("en"),
    slots: jsonb("slots")
      .notNull()
      .default(sql`'{}'::jsonb`),
    pendingAction: jsonb("pending_action"),
    unclearCount: integer("unclear_count").notNull().default(0),
    outcome: text("outcome"),
    escalationReason: text("escalation_reason"),
    chatTokenHash: text("chat_token_hash").unique(),
    assignedAgentId: uuid("assigned_agent_id").references(() => agents.id),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    version: integer("version").notNull().default(0),
    firstOutboundAt: timestamp("first_outbound_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    reminderDueAt: timestamp("reminder_due_at", { withTimezone: true }),
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
    escalateAt: timestamp("escalate_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    check("conversations_channel_check", sql`channel in ('web','eval')`),
    check("conversations_mode_check", sql`mode in ('ai','human')`),
    uniqueIndex("one_active_conv")
      .on(t.ndrEventId)
      .where(sql`state not in ('RESOLVED','CLOSED','OPTED_OUT')`),
    index("conversations_tenant_state_idx").on(t.tenantId, t.state),
    index("conversations_reminder_due_idx")
      .on(t.reminderDueAt)
      .where(sql`reminder_sent_at is null`),
  ],
).enableRLS();

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    direction: text("direction").notNull(),
    sender: text("sender").notNull(),
    body: text("body").notNull(),
    clientMsgId: text("client_msg_id"),
    templateKey: text("template_key"),
    interpretation: jsonb("interpretation"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    check("messages_sender_check", sql`sender in ('customer','bot','agent','system')`),
    unique("messages_conversation_client_msg_unique").on(t.conversationId, t.clientMsgId),
    index("messages_conversation_created_idx").on(t.conversationId, t.createdAt),
  ],
).enableRLS();

export const tmsOperations = pgTable(
  "tms_operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id),
    ndrEventId: uuid("ndr_event_id")
      .notNull()
      .references(() => ndrEvents.id),
    conversationId: uuid("conversation_id").references(() => conversations.id),
    opType: text("op_type").notNull(),
    opClass: text("op_class").notNull(),
    payload: jsonb("payload").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(0),
    attemptLog: jsonb("attempt_log")
      .notNull()
      .default(sql`'[]'::jsonb`),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastError: text("last_error"),
    requestedBy: text("requested_by").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    check(
      "tms_operations_op_type_check",
      sql`op_type in ('reattempt','rto','address','payment_mode','opt_out')`,
    ),
    check(
      "tms_operations_status_check",
      sql`status in ('pending','in_flight','unknown','succeeded','failed')`,
    ),
    uniqueIndex("one_effect")
      .on(t.ndrEventId, t.opClass)
      .where(sql`status <> 'failed'`),
    index("tms_operations_status_retry_idx").on(t.status, t.nextRetryAt),
  ],
).enableRLS();

export const timelineEvents = pgTable(
  "timeline_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id),
    conversationId: uuid("conversation_id").references(() => conversations.id),
    type: text("type").notNull(),
    actor: text("actor").notNull(),
    summary: text("summary").notNull(),
    data: jsonb("data"),
    dedupeKey: text("dedupe_key").unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("timeline_events_shipment_id_idx").on(t.shipmentId, t.id)],
).enableRLS();

export const optOuts = pgTable(
  "opt_outs",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    phoneHash: text("phone_hash").notNull(),
    conversationId: uuid("conversation_id").references(() => conversations.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.phoneHash] })],
).enableRLS();

export const brandConfigs = pgTable("brand_configs", {
  brand: text("brand").primaryKey(),
  tone: text("tone").notNull().default("friendly"),
  allowedActions: text("allowed_actions").array().notNull(),
  languages: text("languages").array().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
}).enableRLS();

export const tmsRequestLog = pgTable(
  "tms_request_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    kind: text("kind"),
    status: integer("status"),
    ms: integer("ms"),
    at: timestamp("at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("tms_request_log_tenant_at_idx").on(t.tenantId, t.at)],
).enableRLS();

export const syncState = pgTable("sync_state", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id),
  nextPage: integer("next_page").default(1),
  running: boolean("running").default(false),
  lastCompletedAt: timestamp("last_completed_at", { withTimezone: true }),
  lastError: text("last_error"),
}).enableRLS();

export const llmCalls = pgTable("llm_calls", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  conversationId: uuid("conversation_id"),
  model: text("model"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  ms: integer("ms"),
  ok: boolean("ok"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}).enableRLS();
