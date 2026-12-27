import { normalizeText, unicodeWordRegex } from "../normalize";

const WHOLE_OPT_OUT_RE =
  /^(?:stop|unsubscribe|opt[\s-]*out|बंद\s*करो|बंद\s*करें|मैसेज\s*बंद\s*करो|நிறுத்து|நிறுத்துங்கள்)[.!?\s।,]*$/iu;

const EN_OPT_OUT_RE =
  /\b(?:stop|don['’]?t|do\s+not|never)(?:\s+ever)?\s+(?:(?:messaging|message|texting|text|contacting|contact|calling|call|whatsapp(?:ing)?|sms|pinging|ping|bothering|bother)(?:\s+(?:me|us))?|(?:sending|send)\s+(?:(?:me|us)\s+)?(?:messages?|msgs?|texts?|sms|updates?))(?:\s+(?:at\s+all|ever|again|anymore))?/iu;

const NON_EN_OPT_OUT_RE =
  /(?:stop\s+bhejna\s+band|(?:message|msg|sms|whatsapp|call)\s*(?:mat\s*(?:karo|karna|kariye|bhejo|bhejna)|bhejna\s*band|band\s*(?:karo|karna|kijiye)|nahi\s*chahiye)|(?:message|msg)\s*(?:pannatheenga|panathinga|anupatheenga|vendam|vendaam)|(?:मैसेज|मेसेज|संदेश|व्हाट्सएप|कॉल)\s*(?:मत\s*(?:भेजो|भेजना|भेजें|करो|करना|करें|कीजिए)|बंद\s*(?:करो|करना|करें|कीजिए)|नहीं\s*चाहिए)|(?:msg|message|மெசேஜ்|செய்தி|தகவல்|அழைப்பு|கால்)\s*(?:பண்ணாதீங்க|பண்ணாதே|அனுப்பாதீங்க|அனுப்பாதே|வேண்டாம்|நிறுத்து|நிறுத்துங்கள்))/iu;

const DELIVERY_CONTEXT_RE = unicodeWordRegex(
  "deliver|delivery|reschedule|tomorrow|today|kal|parso|morning|afternoon|evening|subah|shaam|address|pincode|home|office",
);

export type OptOutParseResult = "opt_out" | "ambiguous" | "none";

export function parseOptOut(raw: string): OptOutParseResult {
  const text = normalizeText(raw);
  if (!text) return "none";

  if (WHOLE_OPT_OUT_RE.test(text)) {
    return "opt_out";
  }

  if (EN_OPT_OUT_RE.test(text) || NON_EN_OPT_OUT_RE.test(text)) {
    // If customer mentions delivery context alongside a channel complaint (e.g.
    // "don't call me at work, deliver at home"), ask rather than opting out globally.
    if (DELIVERY_CONTEXT_RE.test(text)) {
      return "ambiguous";
    }
    return "opt_out";
  }

  return "none";
}
