import { normalizeText, unicodeWordRegex } from "../normalize";

const WHOLE_OPT_OUT_RE =
  /^(?:stop|unsubscribe|opt[\s-]*out|बंद\s*करो|बंद\s*करें|मैसेज\s*बंद\s*करो|நிறுத்து|நிறுத்துங்கள்)[.!?\s।,]*$/iu;

const EXPLICIT_OPT_OUT_RE =
  /(?:stop\s+(?:messaging|sending|texting|messages|sms|whatsapp|calling)|stop\s+bhejna\s+band|message\s+mat\s+bhejo|msg\s+mat\s+bhejo|मैसेज\s+मत\s+भेजो|संदेश\s+मत\s+भेजो|msg\s*பண்ணாதீங்க|மெசேஜ்\s*அனுப்பாதீங்க|செய்தி\s*அனுப்பாதீங்க)/iu;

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

  if (EXPLICIT_OPT_OUT_RE.test(text)) {
    // If customer says e.g. "stop calling me at work, deliver at home tomorrow",
    // treat as ambiguous rather than immediate global opt-out.
    if (DELIVERY_CONTEXT_RE.test(text)) {
      return "ambiguous";
    }
    return "opt_out";
  }

  return "none";
}
