import { normalizeText } from "../normalize";

export interface PincodeParseResult {
  pincode: string | null;
  rawCandidate: string | null;
}

const EXPLICIT_PIN_RE =
  /(?:pin\s*code|pincode|pin|पिन\s*कोड|पिनकोड|பின்கோடு|பின்)\s*[:\-]?\s*(\d{5,6})(?!\d)/iu;
const SIX_DIGIT_RE = /(?<!\d)(\d{6})(?!\d)/;
const FIVE_DIGIT_RE = /(?<!\d)(\d{5})(?!\d)/;

export function parsePincode(raw: string): PincodeParseResult {
  const text = normalizeText(raw);
  if (!text) return { pincode: null, rawCandidate: null };

  const explicit = text.match(EXPLICIT_PIN_RE);
  if (explicit?.[1]) {
    const digits = explicit[1];
    return {
      pincode: digits.length === 6 ? digits : null,
      rawCandidate: digits,
    };
  }

  const six = text.match(SIX_DIGIT_RE);
  if (six?.[1]) {
    return { pincode: six[1], rawCandidate: six[1] };
  }

  const five = text.match(FIVE_DIGIT_RE);
  if (five?.[1]) {
    return { pincode: null, rawCandidate: five[1] };
  }

  return { pincode: null, rawCandidate: null };
}
