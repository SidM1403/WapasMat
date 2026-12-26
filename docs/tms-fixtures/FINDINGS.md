# Phase 0 TMS Probe Findings

Probed on `2026-12-26` (Saturday, ~16:56 IST) using [scripts/probe-tms.ts](../../scripts/probe-tms.ts) against both URLs from `Blueprint.md` Section 0.1.
Redacted call logs (status, headers, body) are saved in:
- [apprunner-calls.json](./apprunner-calls.json) (35 calls)
- [cloudfront-calls.json](./cloudfront-calls.json) (8 calls)

---

## 1. Base URL Comparison

| Target | URL | Result | Notes |
|---|---|---|---|
| Problem page URL | `https://em6eedf3kv.ap-south-1.awsapprunner.com` | **LIVE** | All 35 calls succeeded (`200`/`201`/`422`), 36–261 ms latency, Envoy upstream. |
| Pack README URL | `https://d2fx6o52qv8n2b.cloudfront.net` | **DOWN (504)** | Every request (`GET /` × 4, `POST /v1/sandbox/tenants` × 4) returned CloudFront `504 Gateway Timeout`. |

**Decision:** Set `TMS_BASE_URL=https://em6eedf3kv.ap-south-1.awsapprunner.com` (keep configurable via environment variable).

---

## 2. Answers to Section 0.4 `[P]` Items

### 2.1 Response Shapes

- **`GET /`** (`200 text/plain`): Plain-text API summary confirming Bearer auth, 30 req/min (`429 + Retry-After`), flaky `5xx`, endpoints, `Idempotency-Key`, and re-attempt date window (`today` to `+3` days IST, no Sunday).
- **`POST /v1/sandbox/tenants`** (`201 application/json`):
  - Request: `{"name": string}`
  - Response: `{"tenant_id": string, "api_key": string, "ndr_events": number}` (`2000`).
- **`GET /v1/ndr?status=open&page=1&per_page=50`** (`200 application/json`):
  - Response: `{"data": NdrItem[], "page": number, "per_page": number, "total": number, "next_page": number | null}`.
  - Each `NdrItem` has: `ndr_id, awb, brand, reason_code, courier_remark, attempt_no, attempted_at, payment_mode, cod_amount, customer{name, phone, preferred_language}, address{line1, city, pincode}, items[]{sku, name, qty}`.
  - Note: `status` is **not** included on individual items in the `?status=open` list response.
- **`GET /v1/ndr?awb={awb}`** (`200 application/json`):
  - Uses the **same paginated envelope** (`data: NdrItem[]`, `page: 1, per_page: 1, total: 1, next_page: null`), and each item **does** include `"status": "open"`.
- **`GET /v1/shipments/{awb}`** (`200 application/json`):
  - Shape:
    ```json
    {
      "awb": "string",
      "brand": "string",
      "status": "NDR | REATTEMPT_SCHEDULED | RTO_CONFIRMED",
      "payment_mode": "COD | PREPAID_PENDING",
      "cod_amount": 399,
      "address": { "line1": "string", "city": "string", "pincode": "string", "landmark?": "string" },
      "next_attempt": { "date": "YYYY-MM-DD", "slot": "morning|afternoon|evening" } | null,
      "opted_out": false,
      "payment_link?": "string",
      "timeline": [{ "at": "ISO-8601", "event": "string", "detail": "string" }]
    }
    ```
  - Note: `payment_link` is omitted (not `null`) prior to switching to prepaid; `address.landmark` is omitted until an address write adds it.
- **`GET /v1/pincodes/{pincode}`** (`200 application/json` in all tested cases):
  - Served 6-digit (`400013`): `{"pincode": "400013", "valid": true, "serviceable": true}`
  - Unserved 6-digit (`999999`): `{"pincode": "999999", "valid": true, "serviceable": false}`
  - 5-digit (`56003`): `{"pincode": "56003", "valid": false, "serviceable": false}`
  - Note: Invalid/unserviceable pincodes return **HTTP 200** with `valid`/`serviceable` booleans, not `4xx`.
- **`POST /v1/sandbox/ndr`** (`201 application/json`):
  - Request: `{"reason_code": string, "language": string, "customer_name": string}`
  - Response: Returns a full `NdrItem` (`ndr_id` prefixed `NDRS...`, `awb` prefixed `DLVS...`).
  - Sandbox quirk observed: `courier_remark` defaulted to `"Phone switched off, no answer at door"` even for `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, and `FUTURE_DELIVERY_REQUESTED`; `brand`/`address`/`cod_amount`/`items` used fixed defaults.
- **Write endpoints** (`POST /v1/shipments/{awb}/{reattempt|address|payment-mode|rto|opt-out}` -> `200 application/json`):
  - All 5 return the same shipment summary shape (without `timeline`):
    `{ awb, status, next_attempt, address, payment_mode, payment_link, opted_out }`.

### 2.2 Error Codes

- **Observed:** `422` on Sunday re-attempt (`2026-12-27`):
  ```json
  { "error": { "code": "SUNDAY", "message": "No deliveries on Sunday" } }
  ```
- **Observed:** `504` CloudFront HTML timeout page on `d2fx6o52qv8n2b.cloudfront.net`.
- **Not triggered in probe:** `400`, `401`, `404`, `409`, `429`, or random `5xx` on `apprunner` (0 random `5xx` occurred across the 35 calls). `GET /` confirms `429 + Retry-After` and random `5xx`.

### 2.3 Webhook Payload and Signature

- **Not documented** in `GET /` (`POST /v1/webhooks {"url"} receive ndr.created events` only; no payload schema or HMAC signature header is specified).
- **Implication:** Keep the `Blueprint.md` Section 6 design unchanged: expose `/api/webhooks/tms/{secret}`, treat incoming webhook bodies as untrusted hints only, and always re-fetch via `GET /v1/ndr?awb=` before upserting.

### 2.4 State Transitions and Verification Signals (`effectPresent`)

| Write Endpoint | `status` Before → After | Other Shipment Fields Changed | Timeline Event Appended |
|---|---|---|---|
| `POST /reattempt` | `NDR` → `REATTEMPT_SCHEDULED` | `next_attempt = {date, slot}` | `REATTEMPT_SCHEDULED` (`"<date> <slot>: <note>"`) |
| `POST /address` | `NDR` → **`NDR`** (unchanged) | `address` updated (`line1, landmark, city, pincode`) | `ADDRESS_UPDATED` (`"<line1>, <pincode>"`) |
| `POST /payment-mode` (`{"mode":"prepaid"}`) | `NDR` → **`NDR`** (unchanged) | `payment_mode`: `"COD"` → **`"PREPAID_PENDING"`**, `payment_link`: `"https://pay.dellivery.example/<awb>"` | `PAYMENT_LINK_SENT` (`"<payment_link>"`) |
| `POST /rto` | `NDR` → `RTO_CONFIRMED` | `next_attempt = null` | `RTO_CONFIRMED` (`"<reason>"`) |
| `POST /opt-out` | `NDR` → **`NDR`** (unchanged) | `opted_out`: `false` → `true` | `CUSTOMER_OPTED_OUT` (`""`) |

### 2.5 Does Address Update Alone Trigger a Re-attempt?

- **No.** After `POST /v1/shipments/{awb}/address`, `GET /v1/shipments/{awb}` showed `status: "NDR"` and `next_attempt: null` (only `address` and `timeline` updated). This matches `Blueprint.md` Section 5.6.

### 2.6 Maximum `per_page`

- **50.** Requesting `GET /v1/ndr?status=open&page=1&per_page=100` returned 50 items with `"per_page": 50, "next_page": 2`. Our sync client must request `per_page=50`.

### 2.7 Same `Idempotency-Key`, Different Body Behaviour

- **Call 1** (`slot: "morning"`, key `K`): `200`, scheduled `morning`, no `idempotent-replay` header.
- **Call 2** (`slot: "morning"`, same key `K`): `200`, response header `idempotent-replay: true`, cached `morning` response, timeline stayed at 1 event.
- **Call 3** (**`slot: "afternoon"`**, same key `K`): **`200` with `idempotent-replay: true`**, returned the **original `morning` response**. It did **not** reject with `409`/`422` and did **not** overwrite `next_attempt.slot` (`GET` confirmed `slot` stayed `"morning"` and timeline stayed at 1 event).
- **Implication:** The TMS caches strictly by `Idempotency-Key` without checking body mismatch. Our executor must never reuse an `Idempotency-Key` for a modified payload (only resend exact bytes for retries; generate a new key only after a definitive `422` when the customer/agent supplies corrected input).

### 2.8 Whether `today` Rejects Past Slots

- **No.** Calling `POST /v1/shipments/{awb}/reattempt` with `date: "2026-12-26"` (today IST) and `slot: "morning"` at ~16:57 IST returned **`200 REATTEMPT_SCHEDULED`** and set `next_attempt` to `{date: "2026-12-26", slot: "morning"}`.
- **Implication:** `src/engine/validate.ts` **must** enforce the local past-slot cutoffs on `today` (morning < 12:00, afternoon < 16:00, evening < 20:00 IST), because the TMS accepts past slots on `today`.

---

## 3. Blueprint Alignment Check

No contradictions require changing `Blueprint.md` architecture or schema. Two implementation notes for P2/P3:
1. `payment_mode` transitions to `"PREPAID_PENDING"` (not `"prepaid"`) on `POST /payment-mode`, so `effectPresent()` in P2 must check `shipment.payment_mode === "PREPAID_PENDING"` (or `Boolean(shipment.payment_link)`).
2. `GET /v1/pincodes/{pincode}` always returns HTTP `200`; `schemas.ts` and `checkPincode()` must inspect `valid && serviceable`.
3. Because the TMS does not reject past slots on `today` and silently ignores body changes under a reused `Idempotency-Key`, both guardrails must be enforced strictly in WapasMat (`validate.ts` and `executor.ts`).
