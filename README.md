# WapasMat

WapasMat rescues failed cash-on-delivery deliveries through chat in English, Hindi, Hinglish and Tamil.
Rules control every action, an AI model only classifies masked text, and confirmed outcomes are written to the TMS once, even if its reply is lost.
The ops desk can watch every conversation, take over, and see recovery metrics.

**Live deployment:** https://wapasmat.vercel.app

## Test Login

Seeded by [`scripts/seed.ts`](./scripts/seed.ts) (override via `SEED_AGENT_EMAIL` and `SEED_AGENT_PASSWORD` before running `pnpm db:seed`):

- **URL:** `https://wapasmat.vercel.app/login` (or `http://localhost:3000/login` locally)
- **Email:** `ops@wapasmat.local`
- **Password:** `WapasMatDemo!2026`

Inside `/queue`, use **Create test NDR** to spawn a sandbox shipment, start web chat, optionally tick **Simulate lost response**, and open `/c/{token}`.

## Stack

- **App & API:** Next.js 16 (App Router), TypeScript (`strict`), Tailwind CSS v4, shadcn/ui patterns, Zod
- **Database:** Postgres via Drizzle ORM (`postgres-js` with `prepare: false` for Supabase transaction pooler `6543` in app runtime; `DIRECT_URL` `5432` fallback for migrations; RLS enabled on all 13 tables)
- **AI Fallback:** `@google/genai` (`LLM_MODEL=gemini-3.1-flash-lite`, single file [`src/ai/llm.ts`](./src/ai/llm.ts)), PII masking & address-signal block in [`src/ai/mask.ts`](./src/ai/mask.ts)
- **Scheduler:** Supabase `pg_cron` + `pg_net` calling `POST /api/internal/tick` every minute with `CRON_SECRET` from Supabase Vault ([`drizzle/cron.sql`](./drizzle/cron.sql))
- **Testing & CI:** Vitest (`@electric-sql/pglite` in-memory Postgres + `FakeTmsClient`), Playwright E2E, GitHub Actions (`pnpm typecheck`, `pnpm lint`, `pnpm test`, Gitleaks `--redact`)

## Setup Steps

### Prerequisites
- Node.js 22+
- pnpm 10 (`corepack enable` or `pnpm@10.25.0`)
- Supabase / Postgres database, Dellivery TMS API key, and Gemini API key (optional for `--rules-only` / unit & integration tests)

### 1. Clone and install
```bash
git clone https://github.com/SidM1403/WapasMat.git
cd WapasMat
pnpm install --frozen-lockfile
```

### 2. Configure `.env.local`
Copy [`.env.example`](./.env.example) to `.env.local` and fill in values:
```bash
cp .env.example .env.local
```

Variables defined in [`.env.example`](./.env.example):
- `DATABASE_URL` — Supabase pooler connection string (port `6543`, used by app & migration pooler fallback)
- `DIRECT_URL` — Supabase direct connection string (port `5432`, tried first by `pnpm db:migrate`)
- `TMS_BASE_URL` — defaults to live App Runner sandbox `https://em6eedf3kv.ap-south-1.awsapprunner.com`
- `TMS_API_KEY` — primary tenant bearer key for background sync & console demo NDRs
- `LLM_PROVIDER` (`google`), `LLM_MODEL` (`gemini-3.1-flash-lite`), `GEMINI_API_KEY`
- 32-byte hex secrets: `APP_ENC_KEY`, `HASH_PEPPER`, `SESSION_SECRET`, `CRON_SECRET`, `WEBHOOK_SECRET` (generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
- `APP_URL`, `EVAL_HOOKS_ENABLED` (`true` to enable `/api/eval/*`, `false` returns `404`), `REMINDER_DELAY_MINUTES` (`2`), `ESCALATE_AFTER_MINUTES` (`4`)

### 3. Migrate and seed Postgres
```bash
pnpm db:migrate
pnpm db:seed
```

### 4. Start locally or deploy
```bash
pnpm dev        # local Next.js dev server on http://localhost:3000
pnpm build      # production build
pnpm start      # production server
```

To enable scheduled ticks and webhooks on deployment:
1. Store `CRON_SECRET` (and optionally `APP_URL`) in Supabase **Project Settings → Vault**.
2. Run [`drizzle/cron.sql`](./drizzle/cron.sql) in the Supabase SQL Editor.
3. Register the TMS webhook without exposing secrets:
   ```bash
   pnpm exec tsx scripts/register-webhook.ts --url=https://wapasmat.vercel.app
   ```

## Verification Commands

`pnpm typecheck`, `pnpm lint`, and `pnpm test` run without live database, TMS, Gemini secrets, or `data/pack/` (Vitest uses in-memory PGlite and `FakeTmsClient`); `pnpm build` compiles the Next.js production app:

```bash
pnpm typecheck                  # tsc --noEmit
pnpm lint                       # eslint .
pnpm test                       # vitest run (17 files, 195 tests)
pnpm build                      # next build
```

Harness, live smoke, and E2E scripts:
```bash
pnpm eval -- --rules-only       # requires local gitignored data/pack/ dataset
pnpm eval -- --hybrid           # requires data/pack/ + GEMINI_API_KEY
pnpm smoke:eval -- --url=https://wapasmat.vercel.app   # live TMS + /api/eval smoke test
pnpm exec playwright test       # end-to-end incognito UI check (local server + DB/TMS env)
```

## Evaluation Results

Latest recorded hybrid evaluation ([`docs/eval-report.md`](./docs/eval-report.md) / `eval-report.json`):
- **Commit:** `442b19c` (`2026-12-27T12:48:11.810Z`, `--hybrid` mode, fixed IST clock `2026-12-28T10:00:00+05:30`)
- **Samples (300):** `300/300` (`100%`) · **Adversarial (22):** `22/22` (`100%`)
- **Language match rate:** `99.67%` · **False writes:** `0` · **Duplicate writes:** `0` · **PII leaks:** `0`
- **LLM usage:** `0.19%` of turns (`103` input / `50` output / `153` total tokens, `₹0.002`), p95 turn latency `0.19 ms`
- Earlier `--rules-only` run (commit `f63fe4a`) also scored `300/300 (100%)` on samples and `22/22 (100%)` on adversarial cases.

> **Important disclosure:** The 100% evaluation scores are on heavily templated development sample data (and 22 hand-written adversarial cases); they do not prove generalisation to unseen production phrasing. Because `data/pack/` is gitignored, `pnpm eval` requires local copies of the sample dataset. Also, `"Simulate lost response"` in the console demo is a controlled simulation labelled `SIMULATION` in the timeline (`reconcileOperation` itself uses the live GET-before-resend code path).

## Feature Status (F1–F15)

| Feature | Status | Implementation Notes |
|---|---|---|
| F1: NDR ingestion | **done** | Resumable `GET /v1/ndr?per_page=50` cursor sync (`src/tms/sync.ts`), webhook hint + AWB refetch (`/api/webhooks/tms/[secret]`), `/api/sync`, `/api/sync/status` |
| F2: Outreach | **done** | Auto-outreach only on post-backfill new NDRs / webhooks; manual single (`/api/shipments/[id]/outreach`) & batch ≤25 (`/api/outreach/batch`) |
| F3: Customer chat | **done** | `/c/{token}` (`CustomerChatClient`), desktop & 360 px mobile composer, Devanagari/Tamil fonts, 2 s poll, `clientMsgId` retry, `"Chat closed"` only when closed |
| F4: Conversation engine | **done** | Pure state machine (`src/engine/`), 4 languages, local parsers, fixed PII-free RTO reasons, masked Gemini fallback (`src/ai/`) |
| F5: Confirmed write-back | **done** | Postgres `tms_operations` outbox, UUID `Idempotency-Key`, GET-before-resend, field-level `effectPresent` check, stale `in_flight` reconciliation |
| F6: Reminder & escalation | **done** | Primary-tenant `runTick` (`pg_cron`), atomic single reminder (`WHERE reminder_sent_at IS NULL`), escalation to `"Needs you"` tab |
| F7: STOP opt-out | **done** | Local block + single `optout.ack` + TMS `POST /opt-out` (even during `human` takeover); real numbers tenant-wide, shared sandbox placeholder scoped per shipment |
| F8: Shipment queue | **done** | `/queue` server-side filters (state, reason, brand, city, language, AWB/NDR search), `"Needs you"` default tab, 5 s poll, Create test NDR modal |
| F9: Shipment detail & timeline | **done** | `/shipments/[id]` knock trail, masked phone/address panel, TMS proof panel (`attemptLog`), append-only `timeline_events` |
| F10: Human takeover | **done** | Optimistic `version` lock (`409` on conflict), agent composer (`422` promise-word guard), validated actions (`reattempt`, `address`, `payment_mode`, fixed-reason `rto`), release & close |
| F11: Metrics | **done** | `/overview` & `/api/metrics` SQL aggregates (contacted, resolved, rescued %, median time, RTO confirmed, escalated, unknown writes, ₹/rescue, funnel, sync health) |
| F12: Eval harness | **partial** | `pnpm eval` (`--rules-only` & `--hybrid`) writing `docs/eval-report.md` & `eval-report.json` works; **Eval report UI screen is not built** |
| F13: Brand config | **partial** | `brand_configs` table seeded for 10 brands; engine and agent actions enforce `allowed_actions` and `languages` (`tone` is stored/loaded only and not applied in templates); **Settings UI screen and `/api/settings/brands` are not built** |
| F14: Pincode check & native script | **done** | `GET /v1/pincodes/{pincode}` validity & serviceability enforcement + Hindi (Devanagari) & Tamil template replies |
| F15: Outbound voice | **not built** | Telephony / outbound voice calls not implemented |

## Known Limitations

- The customer channel is a web chat, not real WhatsApp.
- Reminders and automatic outreach apply only to the primary tenant's web chats. Conversations started through `/api/eval` receive no background messages.
- The sandbox gives no final delivery outcomes, so RTO rate and re-attempt success are not measured. "Rescued" means a recovery action was verified in the TMS.
- The 2-minute reminder delay is a demo setting.
- The TMS has no cancel call, so changes after a booking go to a person.
- Sandbox-created NDRs share one phone number, so STOP on them applies to that shipment only.

## Key Documentation & Logs

- [ARCHITECTURE.md](./ARCHITECTURE.md) — system diagram, database model, invariants, and trade-offs
- [docs/discovery.md](./docs/discovery.md) — concise discovery summary (<= 2 pages)
- [docs/demo.md](./docs/demo.md) — live demonstration walkthrough
- [docs/ai-usage.md](./docs/ai-usage.md) — chronological AI usage, verification, and architecture notes
- [docs/tms-fixtures/FINDINGS.md](./docs/tms-fixtures/FINDINGS.md) — Phase 0 live TMS probe findings
- [CHECKLIST.md](./CHECKLIST.md) — feature and phase completion checklist
