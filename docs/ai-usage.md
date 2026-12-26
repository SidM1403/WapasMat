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
