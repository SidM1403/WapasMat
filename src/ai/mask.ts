import { normalizeText, unicodeWordRegex } from "@/engine/normalize";
import { hasAddressSignal } from "@/engine/parsers/address";

/**
 * Additional Indian address indicators beyond the core address parser regex
 * to ensure no address-containing text is ever forwarded to the LLM.
 */
const EXTRA_ADDRESS_SIGNAL_RE =
  /(?:h\.?\s*no\.?|d\.?\s*no\.?|door\s*no\.?|gali|marg|chowk|chawk|mohalla|avenue|layout|vihar|enclave|puram|residency|society|basti|tola|ward|taluk|tehsil|postal|zip\s*code|मकान|गली|मोहल्ला|चौक|मार्ग|நகர்|சாலை|தெரு|வீடு)/iu;

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gu;
const UPI_ID_RE = /(?<![a-zA-Z0-9._%+-])[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}(?![a-zA-Z0-9.-])/gu;
const PHONE_GROUP_RE = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|(?:\+?\d{1,3}[\s-])\d{4,5}[\s-]\d{4,6}/gu;
const EIGHT_PLUS_DIGITS_RE = /\d{8,}/gu;

const GENERIC_NAME_WORDS = new Set(["customer", "user", "sir", "madam", "mr", "mrs", "ms", "dr"]);

export interface MaskResult {
  allowed: boolean;
  maskedText: string;
  reason?: "address_signal" | "empty";
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isAddressBlockedFromLlm(rawText: string): boolean {
  const normalized = normalizeText(rawText);
  if (!normalized) return false;
  return hasAddressSignal(normalized) || EXTRA_ADDRESS_SIGNAL_RE.test(normalized);
}

function maskKnownName(text: string, customerName?: string | null): string {
  if (!customerName) return text;
  const normalizedName = normalizeText(customerName);
  if (!normalizedName) return text;

  let masked = text;
  if (normalizedName.length >= 2 && normalizedName.toLowerCase() !== "customer") {
    const fullRe = unicodeWordRegex(escapeRegex(normalizedName));
    masked = masked.replace(fullRe, "[NAME]");
  }

  const parts = normalizedName
    .split(/[\s.,'"-]+/u)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3 && !GENERIC_NAME_WORDS.has(p.toLowerCase()));

  // Replace longer tokens first so partial matches do not leave fragments
  parts.sort((a, b) => b.length - a.length);
  for (const part of parts) {
    const partRe = unicodeWordRegex(escapeRegex(part));
    masked = masked.replace(partRe, "[NAME]");
  }

  return masked;
}

/**
 * Redacts PII and blocks address-bearing messages before any LLM request is built.
 * Returns `{ allowed: false }` when the message is empty or has any address signal.
 */
export function maskPiiForLlm(rawText: string, customerName?: string | null): MaskResult {
  const normalized = normalizeText(rawText);
  if (!normalized) {
    return { allowed: false, maskedText: "", reason: "empty" };
  }

  // Mask phone numbers / 8+ digit runs first so 5+5 mobile formats (e.g. "98765 43210")
  // are treated as phones rather than misdetected as 5-digit pincodes.
  let masked = normalized.replace(PHONE_GROUP_RE, "[NUMBER]").replace(EIGHT_PLUS_DIGITS_RE, "[NUMBER]");

  if (isAddressBlockedFromLlm(masked)) {
    return { allowed: false, maskedText: "", reason: "address_signal" };
  }

  masked = masked.replace(EMAIL_RE, "[EMAIL]");
  masked = masked.replace(UPI_ID_RE, "[UPI]");
  masked = maskKnownName(masked, customerName);

  return {
    allowed: true,
    maskedText: masked,
  };
}
