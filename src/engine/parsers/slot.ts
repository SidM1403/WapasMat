import { normalizeText, unicodeWordRegex } from "../normalize";
import type { DeliverySlot } from "../types";

const MORNING_RE = unicodeWordRegex("morning|subah|subha|savere|सुबह|सवेरे|காலை|kaalai|kalai");
const AFTERNOON_RE = unicodeWordRegex("afternoon|noon|dopahar|dopehar|दोपहर|மதியம்|madhiyam|madiyam");
const EVENING_RE = unicodeWordRegex("evening|shaam|sham|शाम|மாலை|maalai|malai");

export function parseSlot(raw: string): DeliverySlot | null {
  const text = normalizeText(raw);
  if (!text) return null;

  if (MORNING_RE.test(text)) return "morning";
  if (AFTERNOON_RE.test(text)) return "afternoon";
  if (EVENING_RE.test(text)) return "evening";
  return null;
}
