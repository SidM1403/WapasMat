# WapasMat Implementation Checklist

Track progress against `Blueprint.md`. Update after each task.

## Features (F1–F15)

- [x] **F1 (P0):** NDR ingestion (`GET /v1/ndr` paginated resumable sync, webhook upsert, timeline entries)
- [x] **F2 (P0):** Outreach (opt-out check, reason-specific opener in preferred language, batch ≤25)
- [x] **F3 (P0):** Customer chat (`/c/{token}`, 360 px mobile layout, Devanagari & Tamil, 2 s poll, `client_msg_id` retry)
- [x] **F4 (P0):** Conversation engine (pure state machine, 4 languages, local parsers, masked LLM fallback)
- [x] **F5 (P0):** Confirmed write-back (outbox, `Idempotency-Key`, GET-before-resend verification, reconciliation)
- [x] **F6 (P0):** Reminder and escalation (single idempotent reminder, escalate to "Needs you")
- [x] **F7 (P0):** STOP opt-out (local block first, confirmation, TMS opt-out retried until done, silence)
- [x] **F8 (P0):** Shipment queue (server-side filters, AWB search, 5 s poll, "Needs you" tab)
- [x] **F9 (P0):** Shipment detail and timeline (knock trail, conversation, TMS proof panel, append-only timeline)
- [x] **F10 (P0):** Human takeover (version-checked takeover/release, composer, validated agent actions)
- [x] **F11 (P0):** Metrics (SQL aggregates: contacted, resolved, rescued %, median time, RTO, escalated, unknown writes, ₹/rescue)
- [~] **F12 (P1):** Eval harness (`pnpm eval`, `--rules-only` & `--hybrid`, 300 samples + adversarial set; Eval report UI screen not built)
- [~] **F13 (P1):** Brand config (`brand_configs` seeded & enforced in engine/actions; Settings UI screen & `/api/settings/brands` not built)
- [x] **F14 (P1):** Pincode check and native script (`GET /v1/pincodes/{pincode}`, Hindi & Tamil replies)
- [ ] **F15 (P2):** Outbound voice (not built)

## Phases (P0–P9)

- [x] **P0:** Setup and probe — `.gitignore`, `CHECKLIST.md`, `scripts/probe-tms.ts`, `docs/tms-fixtures/`, `FINDINGS.md`
- [x] **P1:** Skeleton, schema, deploy — Next.js, Drizzle schema + RLS + migration, logger, crypto, `/api/health`, CI, seed
- [x] **P2:** TMS client and executor — schemas, fake TMS with fault injection, limiter, client, executor + fault tests
- [x] **P3:** Conversation engine and harness — `data/adversarial.jsonl`, `src/engine/`, table-driven parser tests, `scripts/eval.ts` (`--rules-only`)
- [x] **P4:** Orchestrator and eval hooks — `orchestrator.ts`, `outbound.ts`, `/api/eval/conversations*`, `scripts/smoke-eval.ts`
- [x] **P5:** LLM fallback and masking — `src/ai/{mask,prompt,llm}.ts`, canary tests, `--hybrid` eval run
- [x] **P6:** Sync, webhook, tick, STOP — `sync.ts`, `tick.ts`, `/api/internal/tick`, webhook, `/api/sync`, `drizzle/cron.sql`
- [x] **P7:** Console and customer chat — auth, queue, shipment, chat, takeover, overview (settings & eval report skipped), Playwright smoke
- [x] **P8:** Hardening — customer chat mobile/desktop layout & badge fix, 401/404 auth matrix, log PII/secret audit, STOP under human takeover & concurrent takeover guards, fixed PII-free RTO reasons
- [x] **P9:** Documentation and submission — `README.md`, `ARCHITECTURE.md`, `docs/discovery.md`, `docs/demo.md`, truthful F1–F15 status, command verification
