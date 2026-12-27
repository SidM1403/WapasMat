# AI Usage Log

Tracks AI assistance used during WapasMat development.

## 2026-12-26 — Phase 0 (Setup & TMS Probe)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Verified `.gitignore` covers `.env*` (`!.env.example`) and `data/pack/`.
  - Created `CHECKLIST.md` covering features `F1`–`F15` and phases `P0`–`P9`.
  - Authored `scripts/probe-tms.ts` (plain `fetch`, rate-limited < 30 req/min, `Retry-After` handling, PII & key redaction) and ran it against both TMS URLs from `Blueprint.md`.
  - Saved redacted HTTP traces (`apprunner-calls.json`, `cloudfront-calls.json`) and synthesized `docs/tms-fixtures/FINDINGS.md`.
  - Updated `Blueprint.md` sections 0.1, 0.4, 5.4, 5.6, 6.1, and Appendix from `FINDINGS.md` (including `ADDRESS_ISSUE` remark fallback rule and field-comparison `effectPresent` requirement); converted `FINDINGS.md` links to relative paths.
- **Verification:** Manually inspected `docs/tms-fixtures/*.json` and scanned with regex for unredacted names, addresses, 10-digit phones, and API keys; verified no `file:///` links remain in `FINDINGS.md`.

## 2026-12-26 — Phase 1 (Skeleton, Schema, Tooling)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Scaffolded Next.js App Router (`16.5.3`), TypeScript strict, Tailwind CSS v4, shadcn/ui (`components.json`, `cn`, `Button`), Drizzle ORM + `postgres` (`prepare: false`), Zod, Vitest, ESLint (`no-console` enforced across `src/` except `src/server/log.ts`).
  - Implemented all 13 Drizzle tables in `src/db/schema.ts` matching `Blueprint.md` Section 7 with `.enableRLS()` and partial unique indexes (`one_active_conv`, `one_effect`), and generated `drizzle/0000_heavy_brother_voodoo.sql`.
  - Added `src/server/env.ts`, `src/server/log.ts`, `src/server/crypto.ts`, `src/db/client.ts`, `src/app/api/health/route.ts`, `scripts/migrate.ts` (direct URL with pooler `prepare: false` fallback), `scripts/seed.ts` (1 agent + 10 dataset brands), `vercel.json` (`bom1`), `.env.example`, `.env.local`, `.github/workflows/ci.yml`, and P1 unit tests (`crypto`, `env`, `log`).
- **Verification:**
  - Applied migration to Supabase via `DATABASE_URL` (`prepare: false`) after `DIRECT_URL` port `5432` timed out (`CONNECT_TIMEOUT`); verified all 13 tables exist with `rowsecurity: true`.
  - Ran `pnpm db:seed` (`agents`: 1, `brand_configs`: 10) and `GET /api/health` (`200 {"ok":true,"db":"ok","version":"0.1.0"}`).
  - Verified `LLM_MODEL=gemini-3.1-flash-lite` via REST `generateContent` (`200`, `589ms`; required IPv4-first DNS on Windows).
  - Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-26 — CI Failure Audit & Hygiene Fixes
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Ran temporary `.env.local` leak-check script against tracked files and `git log -p --all` (0 matches; deleted script afterward).
  - Downloaded `gitleaks 8.30.1` outside the repo and scanned full git history with `--redact` (17 `generic-api-key` findings: 8 in tracked `.next/` build artifacts, 1 fake test value in `tests/unit/env.test.ts`, 8 ephemeral probe `Idempotency-Key` UUIDs in `docs/tms-fixtures/apprunner-calls.json`; 0 real `.env.local` secrets).
  - Audited `git ls-files` (found 238 tracked files under `.next/`; 0 in `node_modules/`, `data/pack/`, or non-example `.env*`).
  - Updated `.gitignore` with `.next/`, `out/`, `coverage/`, `*.tsbuildinfo` and added `"packageManager": "pnpm@10.25.0"` to `package.json`.
  - Added `.gitleaks.toml` (`[extend] useDefault = true`) allowlisting only `tests/unit/env.test.ts` and `docs/tms-fixtures/*.json`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test` (`3` files, `11/11` tests passing) without committing or pushing.

## 2026-12-26 — Phase 2 (TMS Client & Executor)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Added `@electric-sql/pglite` (devDependency) and generalized `DbClient` in `src/db/client.ts` to support both `postgres-js` and `pglite`.
  - Implemented `src/tms/schemas.ts` (lenient Zod schemas from P0 fixtures, payload schemas, typed TMS errors), `src/tms/fake.ts` (`FakeTmsClient` with scripted faults and key-only idempotent replay), `src/tms/limiter.ts` (`pg_advisory_xact_lock`, 28/min tenant cap, 12/min sync cap, `blocked_until`), `src/tms/client.ts` (`HttpTmsClient`, 8 s timeout, read retries, single-attempt writes), and `src/tms/executor.ts` (`executeOperation`, `reconcileOperation`, field-level `effectPresent` checking `PREPAID_PENDING`, address fields, `opted_out`, `REATTEMPT_SCHEDULED`, `RTO_CONFIRMED`).
  - Added unit tests (`tests/unit/tms-schemas-limiter.test.ts`) and integration tests (`tests/integration/tms-executor.test.ts`) using in-memory PGlite and `FakeTmsClient` (zero live DB/TMS calls).
  - Updated `CHECKLIST.md` (`[x] P2`).
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, and `pnpm test` (`5` files, `23/23` tests passing).

## 2026-12-26 — Phase 3 (Conversation Engine & Eval Harness)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Created `data/adversarial.jsonl` (22 cases from `Blueprint.md` Section 11.2) before implementing `src/engine/`, keeping all expected assertions locked.
  - Implemented pure `src/engine/`: `types.ts`, `normalize.ts` (NFC, Indic digits, spaced pincodes, Unicode word boundaries without `\b`), `language.ts`, `parsers/{optout,yesno,date,slot,pincode,address,intent}.ts`, `validate.ts` (IST `[today, today+3]`, Sunday trap, today past-slot rejection, grounding check), `machine.ts` (`handleTurn`, `ADDRESS_ISSUE` remark specificity rule, strict confirmation), and `messages/{en,hinglish,hi,ta}.ts`.
  - Added table-driven parser, normalization/language, validation/template-parity, and machine unit tests (`tests/unit/engine-*.test.ts`) with zero dependency on `data/pack/`.
  - Implemented `scripts/eval.ts` (`pnpm eval -- --rules-only`) producing `eval-report.json` and `docs/eval-report.md` without sample message text.
  - Updated `CHECKLIST.md` (`[x] P3`).
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test` (`9` files, `157/157` tests passing), and `pnpm eval -- --rules-only` (`Samples: 300/300 (100%)`, `Adversarial: 22/22 (100%)`, `False writes: 0`, `Duplicate writes: 0`, `PII leaks: 0`).

## 2026-12-26 — Phase 4 (Orchestrator & Eval Hooks — pre-deploy)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Implemented `src/server/outbound.ts` (single authorized outbound message writer enforcing `opt_outs` and `human` mode), `src/server/rate-limit-ip.ts` (`60/min` per IP), and `src/server/orchestrator.ts` (tenant registration/lookup by digest, shipment and NDR upsert, 90 s conversation lease with 10 s wait, versioned state updates, STOP local-first block before TMS opt-out, verified TMS writes before response).
  - Implemented `POST /api/eval/conversations` and `POST /api/eval/conversations/[id]/messages` (`maxDuration = 120`, `EVAL_HOOKS_ENABLED` 404 gate) matching `Blueprint.md` Section 8.1 shapes.
  - Added `scripts/smoke-eval.ts` (`pnpm smoke:eval`) covering all 5 `reason_code`s and 4 languages plus `STOP`, picking non-Sunday dates dynamically without printing keys or PII.
  - Added integration tests (`tests/integration/eval-hooks.test.ts`) using `PGlite` + `FakeTmsClient`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test` (`10` files, `161/161` tests passing), and `pnpm build`; awaiting push/Vercel deploy to run live `smoke:eval` twice.

## 2026-12-26 — Phase 4 Fix (Raw Date SQL Parameters & Safe 500 Logging)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Fixed raw `Date` interpolation inside `sql` templates in `src/server/outbound.ts` (`firstOutboundAt`) and `src/tms/limiter.ts` (`blockedUntil`) by converting to ISO strings cast as `::timestamptz` (eliminating `postgres-js` `ERR_INVALID_ARG_TYPE`).
  - Added `extractSafeErrorFields()` to `src/server/log.ts` (`causeType`, `causeCode`) and wired it into `/api/health`, `/api/eval/conversations`, and `/api/eval/conversations/[id]/messages` so 500/502 logs include nested error types without messages, SQL queries, or PII.
  - Added regression tests (`tests/integration/sql-date-params.test.ts` inspecting every query's `params` for `Date` instances, plus `tests/unit/log.test.ts`).
- **Verification:** Verified `sendOutbound` and `markTenantBlockedUntil` against live Supabase Postgres via `postgres-js` inside a rolled-back transaction (`ZERO_ROWS_LEFT=true`), and ran `pnpm typecheck`, `pnpm lint`, and `pnpm test`.


## 2026-12-26 — Phase 4 Live Smoke Verification (2x on Vercel)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Ran `pnpm smoke:eval -- --url=https://wapasmat.vercel.app` twice against the live Vercel deployment after deploying commit `8685c5e` and updated `CHECKLIST.md` (`[x] P4`).
- **Verification:**
  - Run 1 (tenant `t47f31f54`): 6/6 cases passed (`reattempt_en`, `reattempt_hinglish`, `address_hi`, `prepaid_ta`, `rto_en`, `opt_out_stop`), 1 write per case.
  - Run 2 (tenant `tf5957605`): 6/6 cases passed (`reattempt_en`, `reattempt_hinglish`, `address_hi`, `prepaid_ta`, `rto_en`, `opt_out_stop`), 1 write per case.


## 2026-12-26 — Phase 5 (LLM Fallback & PII Masking)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Installed `@google/genai` (`3.12.0`).
  - Implemented `src/ai/mask.ts` (phone/8+-digit redaction before address-signal block so `5+5` mobile numbers do not masquerade as 5-digit pincodes while 5–6 digit pincodes and street markers are blocked; known Unicode name -> `[NAME]`, email -> `[EMAIL]`, UPI -> `[UPI]`, 8+ digit runs -> `[NUMBER]`).
  - Implemented `src/ai/prompt.ts` (verbatim `Blueprint.md` Section 5.3 classifier system prompt, strict `INTERPRETATION_JSON_SCHEMA`, Zod validation, context-only data prompt with no history or shipment records).
  - Implemented `src/ai/llm.ts` (only file importing `@google/genai`; uses `LLM_MODEL`, structured JSON schema output, zero sampling parameters, `6 s` client `AbortController` timeout without `<10 s` server deadline headers that trigger Gemini HTTP 400, 1 retry on transient/JSON/schema errors, immediate `unclear` fallback on 429/auth/address signals, and `llm_calls` token telemetry).
  - Wired `createLlmClassifier` into `src/server/orchestrator.ts` and `--hybrid` throttled mode into `scripts/eval.ts`; passed optional `customer_name` in `ClassifyInput` (`src/engine/types.ts`, `src/engine/machine.ts`).
  - Added tests in `tests/unit/ai-mask-prompt.test.ts`, `tests/unit/ai-llm.test.ts`, and `tests/integration/eval-hooks.test.ts` (canary PII in requests/logs, address refusal, prompt injection, invalid JSON/schema retry, timeout, 429 fallback continuing on rules, throttling); updated `CHECKLIST.md` (`[x] P5`, `[x] F4`, `[x] F12`).
- **Verification:**
  - Ran `pnpm eval -- --hybrid` (`Samples: 300/300 (100%)`, `Adversarial: 22/22 (100%)`, `False writes: 0`, `Duplicate writes: 0`, `PII leaks: 0`, `Turns needing LLM: 0.19%`, `103` in / `71` out tokens, `Rs 0.0025`).
  - Ran `pnpm typecheck`, `pnpm lint`, and `pnpm test`.


## 2026-12-26 — Phase 6 (Sync, Webhook, Tick, STOP)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Extended `src/tms/{schemas,client,fake}.ts` with `registerWebhook` (`POST /v1/webhooks`) and exported `getPgClient()` in `src/db/client.ts` for advisory-lock connection reservation.
  - Added signed session + Origin helpers in `src/server/auth.ts` (`createSessionToken`, `verifySessionToken`, `getSessionFromRequest`, `isOriginAllowed`, `isBearerSecretValid`).
  - Refactored conversation outreach creation in `src/server/orchestrator.ts` into shared `startConversationForNdr` and upgraded `upsertNdrAndShipment` to report race-free `ndrInserted` and preserve shipment updates during list syncs.
  - Implemented `src/tms/sync.ts` (`ensurePrimaryTenant`, `syncNdrPages` keeping backfill free of outreach while auto-starting outreach for newly arrived NDRs and persisting cursor per page, `getPrimarySyncStatus`, `handleTmsWebhook`).
  - Implemented `src/server/tick.ts` (`runTick` with Postgres advisory lock guard, 50 s budget, atomic `WHERE reminder_sent_at IS NULL` single reminders, `escalate_at` escalations, pending opt-out enforcement, operation reconciliation including verified `done` replies and 30-min escalation, and bounded sync pages).
  - Implemented `POST /api/internal/tick`, `POST /api/webhooks/tms/[secret]`, `POST /api/sync`, `GET /api/sync/status`, secret-free `drizzle/cron.sql` (`pg_cron` + `pg_net` + Supabase Vault), and `scripts/register-webhook.ts`.
  - Added integration tests in `tests/integration/sync-tick-webhook.test.ts`; updated `CHECKLIST.md` (`[x] P6`, `[x] F1`, `[x] F5`, `[x] F7`).
- **Verification:**
  - Registered TMS webhook for primary tenant (`15c775c9-1968-4024-a413-f94a4d1589dd`) against `https://wapasmat.vercel.app` (`200`, `228 ms`).
  - Ran `pnpm typecheck`, `pnpm lint`, and `pnpm test`.


## 2026-12-27 — Phase 6 Isolation & Backfill Guard Hardening
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Scoped `runTick` reminders, escalations, and `opt_outs` catch-up scans in `src/server/tick.ts` strictly to primary-tenant (`is_primary = true`) `web` conversations so `/api/eval` tenants never receive background TMS syncs or auto-messages while still reconciling their own pending `tms_operations`.
  - Updated `src/tms/sync.ts` (`ensurePrimaryTenant` clock support, `tenant.isPrimary` check, and `ndrEvent.attemptedAt >= tenant.createdAt` watermark check) so late-surfacing historical backfilled events never trigger automatic outreach even after initial backfill finishes (`lastCompletedAt` set).
  - Updated `src/app/api/sync/route.ts` to resume `next_page` rather than forcing page 1 mid-backfill.
  - Added integration coverage in `tests/integration/sync-tick-webhook.test.ts` verifying `/api/eval` tenant isolation during `runTick` and historical backfill suppression after backfill completes.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, and `pnpm test`.


## 2026-12-27 — Phase 7 (Console & Customer Chat)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Extended `src/tms/{schemas,client,fake}.ts` with `createSandboxNdr` (`POST /v1/sandbox/ndr`) and `src/server/outbound.ts` with `clientMsgId` persistence.
  - Extended `src/server/orchestrator.ts` to store AES-256-GCM encrypted `_chatTokenEnc` and single-use `_simulateLostResponseOnce` flags in `conversations.slots` (stripped cleanly from pure `EngineState`), consumed on the conversation's first TMS write and labelled as `simulation` in `timeline_events`.
  - Implemented `src/server/session-server.ts`, `src/server/http-helpers.ts`, `src/server/console-actions.ts`, `src/server/console-queries.ts`, and `src/server/metrics.ts` (real SQL aggregates following F11 definitions).
  - Implemented API routes: `/api/auth/{login,logout}`, `/api/shipments`, `/api/shipments/[id]` (`?refresh=true`), `/api/shipments/[id]/outreach`, `/api/outreach/batch`, `/api/demo/ndr`, `/api/chat/[token]`, `/api/chat/[token]/messages`, `/api/conversations/[id]`, `/api/conversations/[id]/{takeover,release,messages,actions,close}`, and `/api/metrics`.
  - Built WapasMat UI surfaces: `/login`, `/queue` (server-side filters, "Needs you" tab first, Create test NDR modal with "Simulate lost response" checkbox, Sync TMS, batch outreach), `/shipments/[id]` (knock trail, conversation + human takeover/release/close, validated agent actions, masked customer panel, TMS proof panel, append-only timeline with `SIMULATION` badges), `/c/[token]` (360 px mobile layout, Devanagari & Tamil fonts, 2 s visibility-aware polling, `clientMsgId` retry), and `/overview` (SQL metrics, funnel, outcomes by reason, writes needing attention, sync health); skipped Settings and Eval report screens as instructed.
  - Added integration tests (`tests/integration/console-api.test.ts`), `playwright.config.ts`, and Playwright E2E spec (`tests/e2e/demo-flow.spec.ts`); updated `CHECKLIST.md` (`[x] P7`, `[x] F2`, `[x] F3`, `[x] F6`, `[x] F8`, `[x] F9`, `[x] F10`, `[x] F11`, `[x] F14`).
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Sandbox Shared Placeholder Phone Opt-Out Scoping
- **Tool/Model:** Antigravity agent (Gemini)
- **Cause confirmed:** All `POST /v1/sandbox/ndr` shipments (`DLVS*`) share a single TMS placeholder phone number (last 4 digits `1521`). An earlier `STOP` (during the E2E run on a previous sandbox NDR) wrote that `phone_hash` to `opt_outs` for the primary tenant, causing newly created `DLVSB9195F88` (whose TMS `opted_out` flag was `false`) to enter `OPTED_OUT` immediately at creation.
- **Work done:**
  - Kept phone-level `opt_outs` enforcement across shipments for real customer numbers, while classifying the shared sandbox placeholder phone SHA-256 digests (`isSharedPlaceholderPhone` / `effectivePhoneHashForShipment` in `src/server/crypto.ts`) as non-identifying so `shipments.phone_hash` stays `null` and `STOP` is scoped strictly to that conversation/shipment (still silencing the conversation and sending `POST /v1/shipments/{awb}/opt-out` to TMS, plus retrying primary `OPTED_OUT` conversations in `src/server/tick.ts`) with zero schema changes.
  - Updated `src/tms/fake.ts` `createSandboxNdr` to share one placeholder phone like the real TMS, and updated `src/server/orchestrator.ts`, `src/server/console-actions.ts`, and `src/server/tick.ts`.
  - Added tests in `tests/unit/crypto.test.ts`, `tests/integration/console-api.test.ts`, and `tests/integration/eval-hooks.test.ts` covering both `(a)` `STOP` on sandbox NDR -> subsequent sandbox NDR in the same tenant still receives an opener (console + `/api/eval`), and `(b)` normal numbers remain blocked across shipments.
- **Note for `ARCHITECTURE.md` (P9):**
  - Trade-off to document under Opt-Out / Privacy Boundaries: shared synthetic TMS sandbox placeholder numbers do not identify a person and are excluded from cross-shipment `opt_outs` matching (`phone_hash` treated as `null`); opt-out for those shipments is enforced at the single conversation/shipment level plus TMS `POST /v1/shipments/{awb}/opt-out`, assuming production D2C customers have distinct phone numbers while preventing one sandbox test `STOP` from blocking unrelated demo/eval NDRs.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Phase 8 (Short Hardening: Chat UI, Auth Matrix, PII Logging, STOP & Takeover)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Hardened `src/components/customer-chat-client.tsx`: bounded outer container (`h-[100dvh] max-h-[100dvh] overflow-hidden`), scrollable message area (`min-h-0 flex-1 overflow-x-hidden overflow-y-auto`), wrapped bubbles (`[overflow-wrap:anywhere]`), kept composer `<input>` (`w-0 min-w-0 flex-1`) and send button visible on desktop and 360 px phones, and replaced the internal state badge with `"Chat closed"` rendered only when closed.
  - Fixed two real edge-case bugs in `src/server/orchestrator.ts`: (1) explicit `STOP` now works even during `human` takeover or `HUMAN` state (enforcing local opt-out, setting `OPTED_OUT`, sending single `optout.ack`, blocking future agent replies, and writing TMS opt-out while keeping non-STOP human replies muted); (2) concurrent `takeoverConversation` during an active turn returns `{ messages: [] }` cleanly on version mismatch instead of throwing a `409` retry prompt after the customer message was stored.
  - Audited every private route for `401` without login (`401` on `/api/internal/tick` without Bearer secret, `404` on disabled `/api/eval/*` and unknown webhooks) and verified `log.ts` strips banned personal/secret fields.
  - Fixed RTO reason construction in `src/engine/validate.ts`, `src/engine/machine.ts`, `src/server/console-actions.ts`, and `src/components/shipment-detail-client.tsx`: stopped copying `courier_remark` or free-text PII into `POST /rto` payloads; both bot and agent RTO actions now allow only fixed customer-intent reasons (`Customer says they did not order`, `Customer refused delivery`, `Customer requested return`).
  - Added `tests/unit/customer-chat-ui.test.tsx`, `tests/integration/p8-security-hardening.test.ts`, plus RTO reason tests in `tests/unit/engine-machine.test.ts` and `tests/integration/console-api.test.ts`; updated `CHECKLIST.md` (`[x] P8`).
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Phase 9 (Documentation & Submission Prep)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Wrote truthful project documentation: `README.md` (3-line summary, test login, `.env.example` setup, commands, F1–F15 truthful status marking Settings UI / Eval Report UI / Voice not built, eval numbers + templated-sample disclosure, simulated lost response disclosure), `ARCHITECTURE.md` (Mermaid diagram, all 13 Drizzle tables, invariants, shared sandbox phone opt-out trade-off), `docs/discovery.md` (kept within 2 pages), and `docs/demo.md`.
  - Updated `CHECKLIST.md` (`[x] P9`, accurate partial status on `F12` & `F13`, `F15` not built).
- **Verification:** Verified line/page bounds on `docs/discovery.md`, character count on 3-line summary, `pnpm eval -- --hybrid` (`442b19c`: `300/300` samples, `22/22` adversarial, `103` in / `50` out tokens), `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and `gitleaks` on full history and uncommitted changes.

## 2026-12-26 to 27 — Planning, Guidance and Review (Claude)
- **Tool/Model:** Claude (Claude Sonnet 5.6), claude.ai
- **Work done:** analysed the pilot pack; wrote the build blueprint and phase prompts; gave step-by-step setup and deployment guidance; reviewed Antigravity's reports and screenshots of the live app; reviewed and edited `README.md`, `ARCHITECTURE.md`, `docs/discovery.md` and this log.
- **Human work (Sid):** ran the phases, configured GitHub, Vercel and Supabase, and tested the live app by hand. Those screenshots surfaced the shared-phone opt-out bug and the wrong RTO reason.

## 2026-12-27 — Public Home Page (`/`)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Replaced redirect-only `src/app/page.tsx` with a responsive public landing page at `/` using existing theme tokens, showing WapasMat's summary, the 3 workflow steps, lost-reply protection, human takeover, an `Open ops desk` button to `/login`, test login credentials (`ops@wapasmat.local` / `WapasMatDemo!2026`), and the GitHub repository link without touching `/api`, `/login`, or `/c/[token]`.
  - Added `tests/unit/home-page.test.tsx`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — UI Restyle (Indian Delivery Desk Theme)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Restyled UI tokens and typography in `src/app/globals.css`, `src/app/layout.tsx`, and `src/components/ui/button.tsx` using peacock (`#0B5563`), marigold (`#F5B301` with `#17252A` text for main actions), postbox red (`#C8362D` only for problem/error/escalation states), `#F3F8F8` background, `#17252A` foreground, and `next/font` `Baloo_2` (headings) + `Mukta` (body) alongside `Noto_Sans_Devanagari`, `Noto_Sans_Tamil`, and `IBM_Plex_Mono`.
  - Restyled `src/components/console-shell.tsx`, `src/app/login/page.tsx`, `src/app/page.tsx`, `src/components/overview-client.tsx`, `src/components/queue-client.tsx`, `src/components/shipment-detail-client.tsx` (Knock Trail rendered as a dashed-line parcel route), and `src/components/customer-chat-client.tsx` (friendly bubbles + small parcel icon beside brand).
  - Updated `tests/unit/home-page.test.tsx` and `tests/unit/customer-chat-ui.test.tsx`; left `/api/*`, `src/engine`, `src/server`, `src/tms`, `src/db`, labels, and behaviour untouched.
- **Verification:** Verified `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Home Page Layout & Copy Refinement (`/`)
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Updated `src/app/page.tsx` with a full-width sticky header (`How it works`, `Safety`, `GitHub`, `Open ops desk`), `max-w-[1200px]` full-width bands (white hero, pale teal `#F3F8F8` How it works, peacock `#0B5563` Safety with white text), a 4-language greeting strip (`English`, `Hinglish`, `Hindi`, `Tamil`), a multi-turn Hinglish confirmation sample chat (time slot -> confirmation ask -> `haan` -> booked, with no `"TMS"`), plain-language safety copy (no `"never"`), a closing CTA band, and the prototype attribution footer.
  - Updated `tests/unit/home-page.test.tsx`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Brand SVG Logo & Browser Tab Icon
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Copied `icon.svg` to `public/icon.svg` and `src/app/icon.svg` (`src/app/favicon.ico` was not present).
  - Replaced the box icon beside `WapasMat` / brand headers with `public/icon.svg` (`next/image` with `unoptimized`) in `src/app/page.tsx` (header and footer), `src/app/login/page.tsx`, `src/components/console-shell.tsx` (sidebar and mobile header), and `src/components/customer-chat-client.tsx` (chat header), and updated `tests/unit/home-page.test.tsx` and `tests/unit/customer-chat-ui.test.tsx`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

## 2026-12-27 — Opt-Out Phrase & Confirmation Affirmation Bug Fixes
- **Tool/Model:** Antigravity agent (Gemini)
- **Work done:**
  - Extended `src/engine/parsers/optout.ts` to treat clear do-not-message requests in English (`don't message me again`, `stop texting me`, `do not contact me`), Hinglish (`message mat karo`), Hindi, and Tamil as `opt_out` across all states while preserving `none` for `near bus stop` / `मत भेजो, वापस ले जाओ` and `ambiguous` for `don't call me at work, deliver at home`.
  - Extended `src/engine/parsers/yesno.ts` (`STRICT_AFFIRM_PHRASES`) for whole-message `"ok kar do"`, `"haan kar do"`, `"kar do"`, and `"ok book it"` while ensuring modified replies such as `"ok kar do lekin shaam ko"` do not confirm.
  - Added table-driven parser tests (`tests/unit/engine-parsers.test.ts`) and state-machine tests (`tests/unit/engine-machine.test.ts`).
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and `pnpm eval`.
