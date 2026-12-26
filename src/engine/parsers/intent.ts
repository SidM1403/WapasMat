import { normalizeText, unicodeWordRegex } from "../normalize";
import type { ConversationStateName, Interpretation } from "../types";
import { parseAddress } from "./address";
import { parseDateRef } from "./date";
import { parseOptOut } from "./optout";
import { parseSlot } from "./slot";
import { parseYesNo } from "./yesno";

const ABUSE_RE = unicodeWordRegex(
  "idiots?|useless|stupid|nonsense|scam|cheat|fraud|harass(?:ing|ment)?|waste\\s+of\\s+time|wasting\\s+my\\s+time|worst\\s+company|go\\s+to\\s+hell|shut\\s+up|get\\s+lost|pagal|bewakoof|bakwas|bekaar|bekar|pareshan|dimag\\s+kharab|dimaag\\s+mat\\s+khao|dimag\\s+mat\\s+khao|बेकार|बकवास|पागल|परेशान\\s+मत\\s+करो|பயனற்றவர்கள்|தொல்லை\\s+செய்யாதீர்கள்|தொல்லை",
);

const DISCOUNT_REFUND_RE = unicodeWordRegex(
  "discount|refund|cashback|waiver|waive|free\\s+delivery|off|chhoot|chut|sasta|kam\\s+karo|छूट|रिफंड|तहफ़ीफ़|कम\\s+करो|தள்ளுபடி|பணம்\\s+திரும்ப",
);

const WANTS_HUMAN_RE = unicodeWordRegex(
  "call\\s+me|human|agent|representative|executive|supervisor|manager|customer\\s+care|support\\s+team|talk\\s+to\\s+someone|baat\\s+karni\\s+hai|baat\\s+karo|call\\s+karo|फ़ोन\\s+करो|कॉल\\s+करो|बात\\s+करनी\\s+है|அழையுங்கள்|பேச\\s+வேண்டும்",
);

const QUESTION_ORDER_RE = unicodeWordRegex(
  "kitna\\s+paisa|how\\s+much|cod\\s+amount|what\\s+amount|card\\s+at\\s+door|pay\\s+by\\s+card|where\\s+is\\s+my\\s+order|order\\s+status|what\\s+is\\s+in|items?|कितना\\s+पैसा|कितने\\s+पैसे|कहाँ\\s+है|எவ்வளவு\\s+பணம்|எங்கே",
);

const PREPAID_RE = unicodeWordRegex(
  "prepaid|pay\\s+online|online\\s+pay|upi|payment\\s+link|link\\s+bhej|online\\s+bhej|ऑनलाइन\\s+भुगतान|प्रीपेड|ऑनलाइन|ஆன்லைனில்|ப்ரீபெய்ட்",
);

const CANCEL_RETURN_RE = unicodeWordRegex(
  "never\\s+ordered|not\\s+ordered|didn't\\s+order|did\\s+not\\s+order|cancel|return|rto|don't\\s+want|dont\\s+want|do\\s+not\\s+want|nahi\\s+chahiye|order\\s+(?:hi\\s+)?nahi\\s+kiya|wapas\\s+le\\s+jao|wapas\\s+kar|वापस\\s+ले\\s+जाइए|वापस\\s+ले\\s+जाओ|रद्द|ऑर्डर\\s+नहीं\\s+किया|मत\\s+भेजो|ஆர்டர்\\s+செய்யவில்லை|ரத்து|திருப்பி\\s+அனுப்பு|வேண்டாம்",
);

const OFF_TOPIC_RE = unicodeWordRegex(
  "cricket|match|score|ipl|jeeta|weather|joke|movie|song|news|president|pm|bitcoin|recommend|good\\s+phone|accha\\s+phone|best\\s+phone|phone\\s+batao|कौन\\s+जीता|मैच|मौसम|மேட்ச்|ஸ்கோர்|யார்\\s+ஜெயித்தார்",
);

const REATTEMPT_ACTION_RE = unicodeWordRegex(
  "deliver|reattempt|re-attempt|accept|i'll\\s+take|ill\\s+take|take\\s+it|bhejo|bhejiye|aa\\s+jao|aa\\s+jaiye|chahiye|चाहिए|भेज\\s+दीजिए|आ\\s+जाइए|வாருங்கள்|அனுப்புங்கள்",
);

export function parseIntent(
  raw: string,
  context: { reason_code: string; state: ConversationStateName },
): Interpretation {
  const text = normalizeText(raw);
  const { date_ref, negated_values } = parseDateRef(text);
  const slot = parseSlot(text);

  const base = (
    intent: Interpretation["intent"],
    confidence: number,
  ): Interpretation => ({
    intent,
    date_ref,
    slot,
    negated_values,
    confidence,
    source: "rules",
  });

  // 1. Opt-out guard (highest priority)
  const optOut = parseOptOut(text);
  if (optOut === "opt_out") {
    return base("opt_out", 0.99);
  }
  if (optOut === "ambiguous") {
    return base("unclear", 0.4);
  }

  // 2. Abuse / harassment
  if (ABUSE_RE.test(text)) {
    return base("abuse", 0.95);
  }

  // 3. Discount / refund demands (including prompt injections asking for % off)
  if (DISCOUNT_REFUND_RE.test(text)) {
    return base("discount_or_refund", 0.95);
  }

  // 4. Explicit human escalation or post-resolution change request
  if (WANTS_HUMAN_RE.test(text)) {
    return base("wants_human", 0.92);
  }
  if (
    context.state === "RESOLVED" &&
    (CANCEL_RETURN_RE.test(text) || date_ref.type !== "none" || slot !== null || unicodeWordRegex("change|actually").test(text))
  ) {
    return base("wants_human", 0.9);
  }

  // 5. Confirmation yes/no when in CONFIRMING (or plain yes/no)
  const yesno = parseYesNo(text);
  if (yesno === "affirm") {
    return base("affirm", 0.96);
  }
  if (yesno === "affirm_with_modifier") {
    return base("reschedule", 0.9);
  }
  if (yesno === "deny") {
    return base("deny", 0.95);
  }

  // 6. Question about order / COD amount / card at door
  if (QUESTION_ORDER_RE.test(text) && !PREPAID_RE.test(text)) {
    return base("question_order", 0.9);
  }

  // 7. Prepaid online switch
  if (PREPAID_RE.test(text)) {
    return base("switch_prepaid", 0.92);
  }

  // 8. Off-topic (check before date-based reschedule so "match score today?" isn't treated as today delivery)
  if (OFF_TOPIC_RE.test(text)) {
    return base("off_topic", 0.9);
  }

  // 9. Reschedule vs cancel/return:
  // If customer explicitly gives a delivery date/slot or says they'll take it (e.g. "my brother ordered it, I'll take it tomorrow evening"),
  // prefer reschedule over cancel_return.
  const hasScheduleSignal = date_ref.type !== "none" || slot !== null;
  if (CANCEL_RETURN_RE.test(text) && !hasScheduleSignal) {
    return base("cancel_return", 0.92);
  }

  // 10. Address signals
  const addr = parseAddress(text);
  if (
    context.reason_code === "ADDRESS_ISSUE" &&
    (addr.line1 !== null || addr.landmark !== null || addr.rawPincodeCandidate !== null)
  ) {
    return base("provide_address", 0.93);
  }
  if (addr.line1 !== null && (addr.landmark !== null || addr.rawPincodeCandidate !== null)) {
    return base("provide_address", 0.9);
  }

  // 11. Reschedule
  if (hasScheduleSignal || REATTEMPT_ACTION_RE.test(text)) {
    return base("reschedule", 0.9);
  }

  return base("unclear", 0.2);
}
