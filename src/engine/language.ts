import { normalizeText, unicodeWordRegex } from "./normalize";
import type { Language } from "./types";

const TAMIL_SCRIPT_RE = /[\u0B80-\u0BFF]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;

const HINGLISH_MARKERS = unicodeWordRegex(
  [
    "hai",
    "nahi",
    "nhi",
    "kal",
    "parso",
    "aaj",
    "bhej",
    "bhejo",
    "bhejiye",
    "bhejein",
    "haan",
    "han",
    "hanji",
    "ghar",
    "chahiye",
    "subah",
    "dopahar",
    "shaam",
    "sham",
    "paisa",
    "paise",
    "kitna",
    "dena",
    "abhi",
    "kardo",
    "karo",
    "kar",
    "lunga",
    "loonga",
    "toh",
    "mein",
    "main",
    "sahi",
    "theek",
    "thik",
    "galat",
    "paas",
    "pas",
    "pagal",
    "kya",
    "baar",
    "kyun",
    "mat",
    "band",
    "bhaiya",
    "wapas",
    "lekin",
    "nahin",
    "mera",
    "maine",
    "kiya",
    "kaun",
    "jeeta",
    "samne",
    "peeche",
  ].join("|"),
);

const TANGLISH_MARKERS = unicodeWordRegex(
  [
    "naalai",
    "nalai",
    "marunaal",
    "kaalai",
    "kalai",
    "maalai",
    "malai",
    "madhiyam",
    "vanga",
    "vaanga",
    "illa",
    "illai",
    "venum",
    "vendum",
    "seri",
    "sari",
    "romba",
    "panunga",
    "pannunga",
    "pannatheenga",
    "podhum",
    "anupunga",
    "anuppunga",
    "mugavari",
    "arugil",
    "vendaam",
    "vendam",
    "aam",
    "aama",
  ].join("|"),
);

const NEUTRAL_ONLY_RE =
  /^(?:[\d\s.,!?;:\-_/()+#*@]+|ok|okay|k|yes|no|stop|👍|👌|🙏)+$/iu;

export function parsePreferredLanguage(pref: string | null | undefined): Language {
  if (pref === "hi" || pref === "ta" || pref === "hinglish" || pref === "en") {
    return pref;
  }
  return "en";
}

/**
 * Detects customer language from message text while keeping `currentLanguage`
 * for neutral inputs (digits, "ok", "yes", "stop", emoji).
 */
export function detectLanguage(rawText: string, currentLanguage: Language): Language {
  const text = normalizeText(rawText);
  if (!text) return currentLanguage;

  if (TAMIL_SCRIPT_RE.test(text)) {
    return "ta";
  }
  if (DEVANAGARI_SCRIPT_RE.test(text)) {
    return "hi";
  }

  if (NEUTRAL_ONLY_RE.test(text)) {
    return currentLanguage;
  }

  if (TANGLISH_MARKERS.test(text)) {
    return "ta";
  }
  if (HINGLISH_MARKERS.test(text)) {
    return "hinglish";
  }

  // If Latin text has real English words (length >= 2 letters) and wasn't Hinglish/Tanglish,
  // switch to English only if it clearly contains English content words.
  if (/[a-zA-Z]{2,}/.test(text)) {
    return "en";
  }

  return currentLanguage;
}
