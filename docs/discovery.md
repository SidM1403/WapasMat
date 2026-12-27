# WapasMat Discovery Brief

## 1. Problem and today's process

About 18% of Dellivery's cash-on-delivery shipments fail on the first attempt (NDR). Today the courier marks the failure, and a 40-person desk in Gurugram calls customers from a spreadsheet. They reach about 35%, usually after the parcel is already marked for return. Each return-to-origin (RTO) costs the brand ₹150–200.

WapasMat contacts the customer by chat, collects a fix, confirms it, and writes it to the TMS. A web chat stands in for WhatsApp.

## 2. Users

The **NDR desk agent** handles escalations and takes over chats. The **ops head** tracks rescues, speed and cost. The **customer** replies on a phone in English, Hindi, Hinglish or Tamil. **Brands** bear the RTO cost and are sensitive to promises.

## 3. Success metrics

| Metric and target | Definition | Measured today? |
|---|---|---|
| RTO rate: 31% → below 24% | Returned ÷ NDR shipments (denominator to confirm) | No, needs delivery outcomes |
| Re-attempt success: above 70% | Delivered ÷ booked re-attempts | No, only booking is verified |
| Time to resolve: median under 2 h | First message to verified outcome | Yes |
| Reach time: within 30 min | Failed attempt to first message | Recorded, not reported |
| Rescued %: baseline in week 1 | (Re-attempt + address + prepaid) ÷ contacted | Yes; not proof of delivery |
| Cost per rescue: at most ₹10 | Messaging and AI cost ÷ rescued | AI cost only |

The share of contacted customers confirming a return is **not** the RTO rate.

## 4. Scope and non-scope

**Built:** TMS sync and webhook with retries, rate limiting and pagination; no auto-messaging of the historical backlog; four-language conversation flow; pincode check; idempotent, verified write-backs; one reminder, then escalation; STOP; queue, timeline, takeover and metrics; command-line evaluation.

**Not built:** real WhatsApp transport, outbound voice, payment collection (the TMS sends the link), brand settings screen, evaluation screen, cancelling a booking already written (the TMS sandbox has no cancel call, so changes go to a person).

**Never:** refunds, discounts or free-delivery promises.

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Double-booked re-attempt | Operation stored before sending; one idempotency key per payload; read the shipment before any resend; one disposition per NDR |
| TMS errors and 30 requests/min limit | Backoff, `Retry-After`, per-tenant limiter, part of the budget reserved for live chats |
| Misunderstood reply | Explicit confirmation before every booking, address, payment or return write; unclear twice goes to the desk |
| Phone or address reaching the AI | Address messages are parsed locally; other text is masked; logs use an allow-list |
| AI quota or outage | Common replies need no AI; unclear replies fall back safely |
| Messaging after STOP | Checked at the single outbound function |

## 6. Findings that changed the design

Only one of the two supplied sandbox URLs responded. The TMS accepts past slots for today, and returns the old response when an idempotency key is reused with a new body, so the app guards both. Sandbox-created NDRs share one phone number, so STOP on those covers one shipment; real numbers stay opted out across shipments for that tenant.

## 7. Week 1 of a real rollout

Run on a few brands, with a comparison group handled by the desk as today.

1. **Safety first:** duplicate writes, unknown writes, messages sent after STOP. Any double booking or post-STOP message pauses outreach.
2. **Understanding:** hand-review 100 conversations for wrong actions; reply and confirmation rates by language.
3. **Operations:** share reached within 30 minutes, handoff rate, desk minutes per NDR.
4. **Business:** delivery outcomes of booked re-attempts, RTO rate against the comparison group, full cost per rescue.

Week 1 will be too short to prove the 4-week RTO target; it establishes baselines.
