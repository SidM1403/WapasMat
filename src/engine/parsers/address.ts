import { normalizeText } from "../normalize";
import { parsePincode } from "./pincode";

export interface AddressParseResult {
  line1: string | null;
  landmark: string | null;
  pincode: string | null;
  rawPincodeCandidate: string | null;
  hasAddressSignal: boolean;
}

const ADDRESS_SIGNAL_RE =
  /(?:flat|house|plot|sector|lane|street|road|cross|nagar|colony|apartments?|apts?|floor|block|building|bldg|pin\s*code|pincode|landmark|near|opp|opposite|behind|beside|ke\s+paas|ke\s+samne|के\s+पास|के\s+सामने|அருகில்|பக்கத்தில்|முகவரி|पता|पिनकोड|பின்கோடு|\b\d{5,6}\b)/iu;

const PREAMBLE_PATTERNS: RegExp[] = [
  /^(?:the\s+address\s+is\s+wrong|address\s+is\s+wrong|wrong\s+address|address\s+galat\s+hai|address\s+wrong\s+hai|पता\s+गलत\s+है|मेरा\s+पता\s+गलत\s+है|முகவரி\s+தவறு|முகவரி\s+தவறானது)[.!?\s।,:;\-]*/iu,
  /^(?:house\s*no\.?\s*is\s+missing|house\s+number\s+is\s+missing|landmark\s+is\s+missing|ghar\s+ka\s+number\s+(?:missing\s+tha|nahi\s+tha)|landmark\s+(?:missing\s+tha|nahi\s+tha)|मकान\s+(?:का\s+)?नंबर\s+नहीं\s+था|घर\s+(?:का\s+)?नंबर\s+नहीं\s+था|வீட்டு\s+எண்\s+இல்லை)[.!?\s।,:;\-]*/iu,
  /^(?:full\s+address|new\s+address|my\s+address\s+is|address|it\s+is|mera\s+pata|naya\s+pata|पु?राना\s+पता|नया\s+पता|புதிய\s+முகவரி|முகவரி)\s*[:\-]?\s*/iu,
  /^(?:sorry,?\s*(?:it\s+is)?|माफ़\s+कीजिए,?|மன்னிக்கவும்,?)\s*/iu,
];

const PINCODE_TAIL_RE =
  /,?\s*(?:(?:pin\s*code|pincode|pin|पिन\s*कोड|पिनकोड|பின்கோடு|பின்)\s*[:\-]?\s*)?\d{5,6}\s*(?:hai|है)?[.!?\s।,]*$/iu;

const POSTFIX_LANDMARK_RE =
  /(?:^|,)\s*([^,]+?)\s+(?:ke\s+paas|ke\s+pas|ke\s+samne|ke\s+saamne|ke\s+bagal\s+mein|ke\s+peeche|के\s+पास|के\s+सामने|के\s+बगल\s+में|के\s+पीछे|அருகில்|பக்கத்தில்|எதிரில்)\s*(?:,|$)/iu;

const PREFIX_LANDMARK_RE =
  /(?:^|,)\s*(?:landmark\s*(?:is|:|-)?|near(?:by)?|opp(?:osite)?(?:\s+to)?|beside|behind|next\s+to)\s*[:\-]?\s*([^,]+?)\s*(?:,|$)/iu;

function cleanClause(s: string): string {
  return s.replace(/^[\s,.;:\-]+|[\s,.;:\-]+$/g, "").trim();
}

export function hasAddressSignal(raw: string): boolean {
  const text = normalizeText(raw);
  return ADDRESS_SIGNAL_RE.test(text);
}

export function parseAddress(raw: string): AddressParseResult {
  const text = normalizeText(raw);
  const { pincode, rawCandidate } = parsePincode(text);
  const signal = ADDRESS_SIGNAL_RE.test(text);

  if (!text) {
    return {
      line1: null,
      landmark: null,
      pincode: null,
      rawPincodeCandidate: null,
      hasAddressSignal: false,
    };
  }

  let working = text;
  // Strip repeated preambles (e.g. "The address is wrong. It is ...")
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const re of PREAMBLE_PATTERNS) {
      const next = working.replace(re, "");
      if (next !== working) {
        working = next.trim();
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Strip trailing pincode phrase
  working = working.replace(PINCODE_TAIL_RE, "").trim();

  // Extract landmark (postfix markers first for Hindi/Hinglish/Tamil, then English prefix markers)
  let landmark: string | null = null;
  const postfixMatch = working.match(POSTFIX_LANDMARK_RE);
  if (postfixMatch?.[1]) {
    landmark = cleanClause(postfixMatch[1]);
    working = working.replace(postfixMatch[0], ",").trim();
  } else {
    const prefixMatch = working.match(PREFIX_LANDMARK_RE);
    if (prefixMatch?.[1]) {
      landmark = cleanClause(prefixMatch[1]);
      working = working.replace(prefixMatch[0], ",").trim();
    }
  }

  let line1: string | null = cleanClause(working);
  // Reject non-address residual fragments (e.g. empty, pure digits, or just a correction word)
  if (
    !line1 ||
    /^\d{5,6}$/.test(line1) ||
    /^(?:hai|है|it\s+is)$/iu.test(line1) ||
    line1.length < 4
  ) {
    line1 = null;
  }

  // Grounding check: extracted strings must appear verbatim in normalized text
  if (line1 && !text.includes(line1)) {
    line1 = null;
  }
  if (landmark && !text.includes(landmark)) {
    landmark = null;
  }

  return {
    line1,
    landmark,
    pincode,
    rawPincodeCandidate: rawCandidate,
    hasAddressSignal: signal,
  };
}
