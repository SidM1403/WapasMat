# WapasMat Demo Guide

**Live Console:** https://wapasmat.vercel.app/login  
**Demo Agent Login (`scripts/seed.ts`):** `ops@wapasmat.local` / `WapasMatDemo!2026`

## 4-Minute Incognito Walkthrough

1. **Login (`/login` → `/queue`)**
   - Sign in in an incognito browser window using `ops@wapasmat.local` / `WapasMatDemo!2026`.
   - `/queue` opens on the **Needs you** / **All shipments** tabs with server-side filters (AWB search, state, reason, brand, city, language), masked customer phones (`******1521`), and live `Sync page` status.

2. **Create Test NDR with Simulated Lost Response**
   - Click **Create test NDR** on `/queue`:
     - **Failure reason:** `CUSTOMER_NOT_REACHABLE`
     - **Language:** `Hinglish`
     - **Customer name:** `Aarav Demo`
     - Tick **Simulate lost response** *(this arms a single-use test simulation on that conversation that discards the first TMS write response after applying and logs `SIMULATION` in the timeline so recovery can be demonstrated safely).*
   - Click **Create & start chat**, then open **Open shipment** (`/shipments/[id]`) in the console and **Open customer chat** (`/c/{token}`) in a `360 px` mobile window (or mobile DevTools viewport).

3. **Schedule Re-attempt + Verify Recovery Proof**
   - In customer chat (`/c/{token}`): notice there is no internal state badge in the header, and both the message box and Send button stay visible.
   - Reply `"kal subah"`; if tomorrow is Sunday, WapasMat explains delivery isn't available on Sunday and offers Monday. Reply `"parso shaam"` then `"Haan sahi hai"`.
   - Back on `/shipments/[id]`, click **Refresh from TMS**:
     - The **Knock Trail** shows timestamps through **Verified**.
     - The **TMS Proof Panel** shows `REATTEMPT`, status `succeeded`, 1 `Idempotency-Key`, and an attempt trail with `ambiguous` (simulated drop) followed by `verified_get` — proving **one** write took effect.
     - The **Timeline** highlights `simulation_armed` and `tms_op_simulated_drop` with amber `SIMULATION` badges.

4. **Native Script + Address Serviceability + Zero LLM PII**
   - On `/queue`, create another test NDR (`ADDRESS_ISSUE`, `ta`, uncheck simulation) and open its chat.
   - Reply with a 5-digit pincode (e.g. `40001`): rejected locally without calling TMS write or LLM.
   - Reply with a valid Tamil/English address containing serviceable pincode `400013` and confirm (`"ஆம், சரி"`): updates TMS address (`status` remains `NDR`, proof panel checks address fields) without sending any address text to Gemini (`hasAddressSignal` keeps `llm_calls` clean).

5. **Safe Escalation, Human Takeover & STOP Opt-Out**
   - Send `"Discount do toh le lunga"` on an open chat: bot sends a safe template refusal (`no_promise`) and never invents a discount.
   - Click **Take over** on `/shipments/[id]` (version-checked): AI pauses. Try typing a banned promise word (`"guaranteed"`): blocked with `422`. Send an ordinary message, or trigger a validated action (e.g. fixed-reason `RTO` dropdown: `"Customer refused delivery"` / `"Customer says they did not order"`, never courier remarks).
   - Send `"STOP"` in customer chat: header updates to **`Chat closed`**, follow-up messages are silenced, agent messaging returns `403`, and TMS marks that shipment `opted_out: true` — while creating another test NDR on `/queue` still starts normally because shared sandbox placeholder phones scope opt-outs per shipment.

6. **Real SQL Metrics (`/overview`) & CLI Checks**
   - Open **Overview** in the left rail to view SQL aggregates (`Contacted`, `Resolved`, `Rescued %`, `Median Resolve Time`, `RTO Confirmed`, `Escalated`, `Unknown Writes`), Funnel, **By Reason**, **Writes Needing Attention**, `₹` per rescue, and **Sync Health**.
   - *(Note: Settings UI, Eval Report UI, and Voice are not built; eval results are in [docs/eval-report.md](./eval-report.md) via `pnpm eval`, and automated verification runs via `pnpm smoke:eval -- --url=https://wapasmat.vercel.app` and `pnpm exec playwright test`.)*
