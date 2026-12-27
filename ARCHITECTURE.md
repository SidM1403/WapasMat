# WapasMat Architecture

## 1. System Diagram

```mermaid
flowchart LR
  TMS[(Dellivery TMS API)]
  CRON[(Supabase pg_cron + pg_net)]
  DB[(Supabase Postgres + RLS)]
  GEMINI[(Gemini Flash-Lite)]

  subgraph NextApp[Next.js App Router bom1]
    HOOKS["/api/eval/conversations*"]
    CONSOLE["/overview /queue /shipments/id /c/token"]
    TICK["/api/internal/tick and /api/webhooks/tms/secret"]
    ORCH["src/server/orchestrator.ts + console-actions.ts"]
    ENGINE["src/engine/ (Pure state machine + parsers)"]
    AI["src/ai/ (mask.ts, prompt.ts, llm.ts)"]
    OUT["src/server/outbound.ts"]
    EXEC["src/tms/ (client.ts, limiter.ts, executor.ts, sync.ts)"]
  end

  CRON -->|"Bearer CRON_SECRET (1/min)"| TICK
  TMS -->|"ndr.created hint"| TICK
  CONSOLE --> ORCH
  HOOKS --> ORCH
  TICK --> ORCH
  ORCH --> ENGINE
  ENGINE -->|"Unclear non-address text only"| AI
  AI -->|"JSON enum schema"| GEMINI
  ORCH --> OUT
  OUT --> DB
  ORCH --> EXEC
  EXEC -->|"GET & Idempotent POST + Verify GET"| TMS
  EXEC --> DB
```

## 2. Module Boundaries & Security Invariants

- **`src/engine/` is strictly pure:** Zero database calls, network I/O, or `process.env` reads. Clock (`now`), `brandConfig`, shipment facts, `checkPincode()`, and `classify()` are injected. Never generates free-form text; outputs only `TemplateKey` template selections and structured actions. Also enforces fixed PII-free `FIXED_RTO_REASONS` (`"Customer says they did not order"`, `"Customer refused delivery"`, `"Customer requested return"`).
- **Single-gateway isolation:** Only [`src/ai/llm.ts`](./src/ai/llm.ts) imports `@google/genai`, only [`src/tms/client.ts`](./src/tms/client.ts) calls external TMS HTTP endpoints, and only [`src/server/outbound.ts`](./src/server/outbound.ts) inserts outbound messages (checking `OPTED_OUT`, `opt_outs`, and `mode === "human"` under one transaction).
- **Strict PII barriers:** Messages with address signals (`pincode`, street/house markers) never leave local parsers (`src/ai/mask.ts` redacts phone/email/UPI/known names and `llm.ts` refuses address-signal text). `src/server/log.ts` strips all keys outside `ALLOWED_LOG_FIELDS`, and ESLint bans `console.*` elsewhere in `src/`.
- **Private route enforcement:** Session routes verify HMAC-SHA256 HTTP-only cookie (`wapasmat_session`) + `Origin` on mutations (`401`/`403`), `/api/internal/tick` verifies `CRON_SECRET`, `/api/eval/*` return `404` when `EVAL_HOOKS_ENABLED=false`, and `/api/webhooks/tms/[secret]` returns `404` on unknown secrets.

## 3. Data Model (13 Tables in `src/db/schema.ts`)

All 13 tables enable Postgres RLS via `.enableRLS()` (`drizzle/0000_heavy_brother_voodoo.sql`):

| Table | Purpose & Key Constraints |
|---|---|
| `tenants` | Multi-tenant isolation keyed by `api_key_hash` (SHA-256 unique) and encrypted `api_key_enc` (AES-256-GCM); `is_primary`, `blocked_until`, `webhook_secret` |
| `agents` | Console ops accounts (`email` unique, `bcrypt` `password_hash`) |
| `shipments` | Encrypted customer phone (`phone_enc`), HMAC `phone_hash` (`null` for shared placeholder numbers), `phone_last4`, address, COD/payment status; unique `(tenant_id, awb)` |
| `ndr_events` | NDR facts (`reason_code`, `courier_remark`, `attempt_no`, `status`, `source`); unique `(tenant_id, ndr_id)` |
| `conversations` | Engine `state`, `mode` (`ai`/`human`), optimistic `version`, 90 s `lease_until`, `chat_token_hash`, `slots` JSONB; partial unique index `one_active_conv` (`WHERE state not in ('RESOLVED','CLOSED','OPTED_OUT')`) |
| `messages` | Inbound/outbound chat history with unique `(conversation_id, client_msg_id)` for chat retry idempotency |
| `tms_operations` | Transactional outbox (`op_type`, `op_class`, `payload`, UUID `idempotency_key`, `status`, `attempt_log`, `verified_at`); partial unique index `one_effect` on `(ndr_event_id, op_class) WHERE status <> 'failed'` |
| `timeline_events` | Append-only audit trail (`type`, `actor`, `summary`, `data`, unique `dedupe_key`) |
| `opt_outs` | Tenant-scoped opt-out blocklist keyed by `(tenant_id, phone_hash)` |
| `brand_configs` | Per-brand `tone` (stored and loaded only, not applied in templates), `allowed_actions[]`, and `languages[]` (enforced in `src/engine/` and agent actions; 10 brands seeded) |
| `tms_request_log` | Sliding 60 s per-tenant call log (`pg_advisory_xact_lock`, capped at 28/min total, 12/min background sync) |
| `sync_state` | Resumable `GET /v1/ndr` page cursor (`next_page`, `running`, `last_completed_at`, `last_error`) |
| `llm_calls` | Token and latency telemetry (`model`, `input_tokens`, `output_tokens`, `ms`, `ok`) used for `₹/rescue` |

Without changing schema, web `chatUrl` recovery (`_chatTokenEnc`) and the single-conversation `"Simulate lost response"` arming flag (`_simulateLostResponseOnce`) are encrypted/stored inside `conversations.slots` and stripped in `dbConvToEngineState()`.

## 4. Write Safety & Concurrency Flows

- **Idempotent TMS Executor ([`src/tms/executor.ts`](./src/tms/executor.ts)):** Persists `tms_operations` (`pending` → `in_flight`) *before* `POST` with UUID `Idempotency-Key`. On `5xx`/network timeout (`unknown`), always calls `GET /v1/shipments/{awb}` and checks field-level `effectPresent` (`PREPAID_PENDING`, address fields, `opted_out === true`, `REATTEMPT_SCHEDULED`, `RTO_CONFIRMED`) before replaying the exact same bytes with the same key. Never reuses a key for a changed payload (`422` marks `failed`, allowing a corrected attempt with a new key).
- **Turn Lease & Takeover (`processConversationTurn`):** Acquires `lease_until`, stores the customer message in Transaction (a), runs pure `handleTurn()`, and commits via `WHERE version = currentVersion`. Concurrent agent takeover exits cleanly (`messages: []`) with zero bot sends; explicit `STOP` works even while in `human` mode/`HUMAN` state via `allowOptOutAck`.

## 5. Architectural Trade-Offs

| Decision | Trade-Off & Rationale |
|---|---|
| **Shared sandbox placeholder phone opt-out scoping** | Real customer phone numbers write `(tenant_id, phone_hash)` into `opt_outs` and block future shipments for that person across the tenant. However, all TMS `POST /v1/sandbox/ndr` shipments reuse one shared synthetic phone number (`******1521`); `isSharedPlaceholderPhone()` checks SHA-256 digests (`SHARED_PLACEHOLDER_PHONE_SHA256S`) and stores `phone_hash = null` for those shipments, keeping `STOP` strictly single-shipment (`conversations.state = "OPTED_OUT"` + TMS `POST /opt-out`) so one demo/eval `STOP` never blocks subsequent sandbox NDRs. Assumes production customers do not collide with the sandbox placeholder digest and requires updating the digest set if upstream TMS changes its sandbox placeholder number. |
| **Pure state machine + local parsers over agent frameworks** | 5 NDR reason codes and 9 outcomes fit a deterministic finite-state machine cleanly; common EN/Hinglish/HI/TA replies resolve locally in `< 1 ms` with `0` quota risk, leaving Gemini Flash-Lite strictly as a schema-bound intent classifier. |
| **Postgres advisory-locked rate limiter + `pg_cron` over Redis/queues** | Eliminates external Redis/worker infra for serverless Vercel Hobby deployments (`maxDuration`) and stays within `30 req/min` TMS rate limits across instances, at the cost of a short Postgres transaction per TMS call and 1-minute tick granularity. |
| **2 s / 5 s visibility-aware polling over WebSockets** | Simpler deployment on serverless Vercel Hobby with zero socket state management; pauses automatically when the browser tab is hidden. |
| **Deferred Settings, Eval Report UI & Voice (`F12` UI, `F13` UI, `F15`)** | Kept focus on reliable writes, security, queue/detail/chat UX, and takeover. Seeded `brand_configs` (`allowed_actions` and `languages`) are enforced in engine and agent actions (`tone` is stored only; templates are uniform), Settings UI is skipped, and eval results live in CLI Markdown/JSON outputs. |
