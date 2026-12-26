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
  - Implemented `src/server/outbound.ts` (single authorized outbound message writer enforcing `opt_outs` and `human` mode), `src/server/rate-limit-ip.ts` (`60/min` per IP), and `src/server/orchestrator.ts` (tenant registration/lookup by key hash, NDR/shipment upsert, 90 s conversation lease with 10 s wait, versioned state updates, STOP local-first block before TMS opt-out, verified TMS writes before response).
  - Implemented `POST /api/eval/conversations` and `POST /api/eval/conversations/[id]/messages` (`maxDuration = 120`, `EVAL_HOOKS_ENABLED` 404 gate) matching `Blueprint.md` Section 8.1 shapes.
  - Added `scripts/smoke-eval.ts` (`pnpm smoke:eval`) covering all 5 `reason_code`s and 4 languages plus `STOP`, picking non-Sunday dates dynamically without printing keys or PII.
  - Added integration tests (`tests/integration/eval-hooks.test.ts`) using `PGlite` + `FakeTmsClient`.
- **Verification:** Ran `pnpm typecheck`, `pnpm lint`, `pnpm test` (`10` files, `161/161` tests passing), and `pnpm build`; awaiting push/Vercel deploy to run live `smoke:eval` twice.
