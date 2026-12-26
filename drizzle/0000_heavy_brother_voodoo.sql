CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "agents_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "agents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "brand_configs" (
	"brand" text PRIMARY KEY NOT NULL,
	"tone" text DEFAULT 'friendly' NOT NULL,
	"allowed_actions" text[] NOT NULL,
	"languages" text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "brand_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"ndr_event_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"state" text NOT NULL,
	"mode" text DEFAULT 'ai' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"slots" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pending_action" jsonb,
	"unclear_count" integer DEFAULT 0 NOT NULL,
	"outcome" text,
	"escalation_reason" text,
	"chat_token_hash" text,
	"assigned_agent_id" uuid,
	"lease_until" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"first_outbound_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"reminder_due_at" timestamp with time zone,
	"reminder_sent_at" timestamp with time zone,
	"escalate_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "conversations_chat_token_hash_unique" UNIQUE("chat_token_hash"),
	CONSTRAINT "conversations_channel_check" CHECK (channel in ('web','eval')),
	CONSTRAINT "conversations_mode_check" CHECK (mode in ('ai','human'))
);
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"conversation_id" uuid,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"ms" integer,
	"ok" boolean,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "llm_calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"sender" text NOT NULL,
	"body" text NOT NULL,
	"client_msg_id" text,
	"template_key" text,
	"interpretation" jsonb,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "messages_conversation_client_msg_unique" UNIQUE("conversation_id","client_msg_id"),
	CONSTRAINT "messages_sender_check" CHECK (sender in ('customer','bot','agent','system'))
);
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ndr_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"ndr_id" text NOT NULL,
	"reason_code" text NOT NULL,
	"courier_remark" text,
	"attempt_no" integer,
	"attempted_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL,
	"source" text,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "ndr_events_tenant_id_ndr_id_unique" UNIQUE("tenant_id","ndr_id")
);
--> statement-breakpoint
ALTER TABLE "ndr_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "opt_outs" (
	"tenant_id" uuid NOT NULL,
	"phone_hash" text NOT NULL,
	"conversation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "opt_outs_tenant_id_phone_hash_pk" PRIMARY KEY("tenant_id","phone_hash")
);
--> statement-breakpoint
ALTER TABLE "opt_outs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"awb" text NOT NULL,
	"brand" text NOT NULL,
	"customer_name" text,
	"phone_enc" text,
	"phone_hash" text,
	"phone_last4" text,
	"preferred_language" text,
	"line1" text,
	"landmark" text,
	"city" text,
	"pincode" text,
	"payment_mode" text,
	"cod_amount" integer,
	"items" jsonb,
	"tms_status" text,
	"synced_at" timestamp with time zone,
	CONSTRAINT "shipments_tenant_id_awb_unique" UNIQUE("tenant_id","awb")
);
--> statement-breakpoint
ALTER TABLE "shipments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sync_state" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"next_page" integer DEFAULT 1,
	"running" boolean DEFAULT false,
	"last_completed_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "sync_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text,
	"api_key_hash" text NOT NULL,
	"api_key_enc" text NOT NULL,
	"is_primary" boolean DEFAULT false,
	"blocked_until" timestamp with time zone,
	"webhook_secret" text,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "tenants_api_key_hash_unique" UNIQUE("api_key_hash")
);
--> statement-breakpoint
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timeline_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"conversation_id" uuid,
	"type" text NOT NULL,
	"actor" text NOT NULL,
	"summary" text NOT NULL,
	"data" jsonb,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "timeline_events_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "timeline_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tms_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"ndr_event_id" uuid NOT NULL,
	"conversation_id" uuid,
	"op_type" text NOT NULL,
	"op_class" text NOT NULL,
	"payload" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempt_log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"next_retry_at" timestamp with time zone,
	"last_error" text,
	"requested_by" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "tms_operations_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "tms_operations_op_type_check" CHECK (op_type in ('reattempt','rto','address','payment_mode','opt_out')),
	CONSTRAINT "tms_operations_status_check" CHECK (status in ('pending','in_flight','unknown','succeeded','failed'))
);
--> statement-breakpoint
ALTER TABLE "tms_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tms_request_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text,
	"status" integer,
	"ms" integer,
	"at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "tms_request_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_ndr_event_id_ndr_events_id_fk" FOREIGN KEY ("ndr_event_id") REFERENCES "public"."ndr_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_assigned_agent_id_agents_id_fk" FOREIGN KEY ("assigned_agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ndr_events" ADD CONSTRAINT "ndr_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ndr_events" ADD CONSTRAINT "ndr_events_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opt_outs" ADD CONSTRAINT "opt_outs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opt_outs" ADD CONSTRAINT "opt_outs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_state" ADD CONSTRAINT "sync_state_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_events" ADD CONSTRAINT "timeline_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_events" ADD CONSTRAINT "timeline_events_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_events" ADD CONSTRAINT "timeline_events_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tms_operations" ADD CONSTRAINT "tms_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tms_operations" ADD CONSTRAINT "tms_operations_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tms_operations" ADD CONSTRAINT "tms_operations_ndr_event_id_ndr_events_id_fk" FOREIGN KEY ("ndr_event_id") REFERENCES "public"."ndr_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tms_operations" ADD CONSTRAINT "tms_operations_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_active_conv" ON "conversations" USING btree ("ndr_event_id") WHERE state not in ('RESOLVED','CLOSED','OPTED_OUT');--> statement-breakpoint
CREATE INDEX "conversations_tenant_state_idx" ON "conversations" USING btree ("tenant_id","state");--> statement-breakpoint
CREATE INDEX "conversations_reminder_due_idx" ON "conversations" USING btree ("reminder_due_at") WHERE reminder_sent_at is null;--> statement-breakpoint
CREATE INDEX "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "ndr_events_tenant_status_attempted_idx" ON "ndr_events" USING btree ("tenant_id","status","attempted_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "timeline_events_shipment_id_idx" ON "timeline_events" USING btree ("shipment_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "one_effect" ON "tms_operations" USING btree ("ndr_event_id","op_class") WHERE status <> 'failed';--> statement-breakpoint
CREATE INDEX "tms_operations_status_retry_idx" ON "tms_operations" USING btree ("status","next_retry_at");--> statement-breakpoint
CREATE INDEX "tms_request_log_tenant_at_idx" ON "tms_request_log" USING btree ("tenant_id","at");