import { normalizeText, unicodeWordRegex } from "../normalize";

export type YesNoParseResult = "affirm" | "affirm_with_modifier" | "deny" | "none";

const STRICT_AFFIRM_PHRASES = [
  "yes",
  "yes correct",
  "yes, correct",
  "yeah",
  "yep",
  "yup",
  "confirm",
  "yes confirm",
  "yes please",
  "correct",
  "haan",
  "ha",
  "han",
  "hanji",
  "haan ji",
  "haan sahi hai",
  "haan, sahi hai",
  "ha sahi hai",
  "sahi hai",
  "theek hai",
  "thik hai",
  "bilkul",
  "ok kar do",
  "ok kardo",
  "haan kar do",
  "haan kardo",
  "kar do",
  "kardo",
  "ok book it",
  "हाँ",
  "हां",
  "हाँ, सही है",
  "हाँ सही है",
  "हां, सही है",
  "हां सही है",
  "जी हाँ",
  "सही है",
  "ठीक है",
  "ஆம்",
  "ஆமாம்",
  "ஆம், சரி",
  "ஆம் சரி",
  "சரி",
  "aam",
  "aama",
  "aam sari",
  "seri",
  "sari",
];

const STRICT_AFFIRM_SET = new Set(STRICT_AFFIRM_PHRASES.map((s) => s.toLowerCase()));

const STRICT_DENY_SET = new Set([
  "no",
  "nope",
  "nah",
  "nahi",
  "nhi",
  "nahin",
  "mat",
  "नहीं",
  "ना",
  "இல்லை",
  "வேண்டாம்",
  "illa",
  "illai",
  "vendaam",
  "vendam",
]);

const AFFIRM_PREFIX_RE = unicodeWordRegex(
  "yes|yeah|yep|haan|ha|han|hanji|हाँ|हां|जी हाँ|ஆம்|ஆமாம்|aam|aama",
);
const MODIFIER_RE = unicodeWordRegex(
  "but|lekin|par|magar|change|instead|morning|afternoon|evening|subah|dopahar|shaam|sham|kal|parso|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|लेकिन|पर|मगर|सुबह|शाम|कल|परसों|ஆனால்|காலை|மாலை|நாளை",
);

export function parseYesNo(raw: string): YesNoParseResult {
  const text = normalizeText(raw);
  if (!text || text.includes("?")) return "none";

  const cleaned = text.replace(/^["""']+|["""'.!।]+$/g, "").trim().toLowerCase();
  const spaceNormalized = cleaned.replace(/\s*,\s*/g, ", ").replace(/\s+/g, " ");

  if (STRICT_AFFIRM_SET.has(spaceNormalized) || STRICT_AFFIRM_SET.has(spaceNormalized.replace(/,/g, ""))) {
    return "affirm";
  }

  if (STRICT_DENY_SET.has(spaceNormalized.replace(/,/g, ""))) {
    return "deny";
  }

  // Check affirm + modifier (e.g. "haan but evening mein") ONLY if message starts with affirm token
  const prefixMatch = spaceNormalized.match(AFFIRM_PREFIX_RE);
  if (prefixMatch && prefixMatch.index === 0 && MODIFIER_RE.test(spaceNormalized)) {
    // Exclude full sentences like "Yes I want it tomorrow evening" when not modifying a confirmation?
    // Actually if it has a conjunction ("but", "lekin", "par") OR we check in machine state CONFIRMING.
    if (unicodeWordRegex("but|lekin|par|magar|लेकिन|पर|ஆனால்|instead|change").test(spaceNormalized)) {
      return "affirm_with_modifier";
    }
  }

  return "none";
}
