const DEVANAGARI_ZERO = 0x0966;
const TAMIL_ZERO = 0x0be6;

/**
 * Converts Devanagari (०-९) and Tamil (௦-௯) digits to ASCII 0-9.
 */
export function convertIndicDigits(input: string): string {
  let out = "";
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp >= DEVANAGARI_ZERO && cp <= DEVANAGARI_ZERO + 9) {
      out += String(cp - DEVANAGARI_ZERO);
    } else if (cp >= TAMIL_ZERO && cp <= TAMIL_ZERO + 9) {
      out += String(cp - TAMIL_ZERO);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Normalizes inbound customer text:
 * - Unicode NFC
 * - Converts Devanagari/Tamil digits to ASCII
 * - Joins spaced 6-digit Indian pincodes (e.g. "560 038" -> "560038")
 * - Collapses whitespace and trims
 */
export function normalizeText(raw: string): string {
  const nfc = raw.normalize("NFC");
  const asciiDigits = convertIndicDigits(nfc);
  const collapsed = asciiDigits.replace(/\s+/g, " ").trim();
  // Join 3+3 spaced pincodes like "560 038"
  return collapsed.replace(/(?<!\d)(\d{3})\s+(\d{3})(?!\d)/g, "$1$2");
}

/**
 * Unicode-safe regex helper avoiding JS `\b` (which breaks on Devanagari/Tamil).
 */
export function unicodeWordRegex(pattern: string, flags = "iu"): RegExp {
  const finalFlags = flags.includes("u") ? flags : `${flags}u`;
  return new RegExp(`(?<![\\p{L}\\p{M}])(?:${pattern})(?![\\p{L}\\p{M}])`, finalFlags);
}
