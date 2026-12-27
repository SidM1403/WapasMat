import { normalizeText, unicodeWordRegex } from "./normalize";
import type { BrandConfig, DateRef, DeliverySlot, Language } from "./types";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const SLOT_CUTOFF_IST_HOUR: Record<DeliverySlot, number> = {
  morning: 12,
  afternoon: 16,
  evening: 20,
};

const WEEKDAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function getIstParts(now: Date, offsetDays = 0): {
  dateStr: string;
  dayOfWeek: number;
  hour: number;
  minute: number;
  label: string;
} {
  const ist = new Date(now.getTime() + IST_OFFSET_MS + offsetDays * 24 * 60 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const monthIdx = ist.getUTCMonth();
  const day = ist.getUTCDate();
  const dayOfWeek = ist.getUTCDay();
  const hour = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  const dateStr = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const label = `${SHORT_WEEKDAYS[dayOfWeek]} ${day} ${SHORT_MONTHS[monthIdx]}`;
  return { dateStr, dayOfWeek, hour, minute, label };
}

export function formatDateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${SHORT_WEEKDAYS[dt.getUTCDay()]} ${d} ${SHORT_MONTHS[m - 1]}`;
}

export function formatSlotLabel(slot: DeliverySlot, lang: Language): string {
  if (lang === "hinglish") {
    return slot === "morning" ? "subah" : slot === "afternoon" ? "dopahar" : "shaam";
  }
  if (lang === "hi") {
    return slot === "morning" ? "सुबह" : slot === "afternoon" ? "दोपहर" : "शाम";
  }
  if (lang === "ta") {
    return slot === "morning" ? "காலை" : slot === "afternoon" ? "மதியம்" : "மாலை";
  }
  return slot;
}

export function validRangeLabel(now: Date): string {
  const start = getIstParts(now, 0);
  const end = getIstParts(now, 3);
  return `${start.label} – ${end.label}`;
}

function parseExplicitDate(rawValue: string, now: Date): string | null {
  if (rawValue === "OUT_OF_RANGE") return "2099-01-01";
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return rawValue;

  const dmy = rawValue.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const todayYear = Number(getIstParts(now, 0).dateStr.slice(0, 4));
    const rawYear = dmy[3] ? Number(dmy[3]) : todayYear;
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  const dayMon = rawValue.match(
    /^(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*$/i,
  );
  if (dayMon) {
    const day = Number(dayMon[1]);
    const monPrefix = dayMon[2]!.slice(0, 3).toLowerCase();
    const monIdx = SHORT_MONTHS.findIndex((m) => m.toLowerCase() === monPrefix);
    if (monIdx >= 0) {
      const todayStr = getIstParts(now, 0).dateStr;
      const baseYear = Number(todayStr.slice(0, 4));
      const candidate = `${baseYear}-${String(monIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (candidate < todayStr && todayStr.slice(5, 7) === "12" && monIdx === 0) {
        return `${baseYear + 1}-01-${String(day).padStart(2, "0")}`;
      }
      return candidate;
    }
  }

  return null;
}

export type DateValidationResult =
  | { ok: true; dateStr: string; dayOffset: number }
  | { ok: false; reason: "sunday"; suggestedDate: string; suggestedLabel: string }
  | { ok: false; reason: "out_of_range"; validRange: string }
  | { ok: false; reason: "none" };

export function validateDeliveryDate(dateRef: DateRef, now: Date): DateValidationResult {
  if (dateRef.type === "none") {
    return { ok: false, reason: "none" };
  }

  const today = getIstParts(now, 0);
  let targetDateStr: string | null = null;

  if (dateRef.type === "today") {
    targetDateStr = today.dateStr;
  } else if (dateRef.type === "tomorrow") {
    targetDateStr = getIstParts(now, 1).dateStr;
  } else if (dateRef.type === "day_after") {
    targetDateStr = getIstParts(now, 2).dateStr;
  } else if (dateRef.type === "weekday" && dateRef.value) {
    const targetDow = WEEKDAY_NAMES.indexOf(dateRef.value.toLowerCase() as (typeof WEEKDAY_NAMES)[number]);
    if (targetDow >= 0) {
      for (let off = 0; off <= 6; off++) {
        const cand = getIstParts(now, off);
        if (cand.dayOfWeek === targetDow) {
          targetDateStr = cand.dateStr;
          break;
        }
      }
    }
  } else if (dateRef.type === "date" && dateRef.value) {
    targetDateStr = parseExplicitDate(dateRef.value, now);
  }

  if (!targetDateStr) {
    return { ok: false, reason: "out_of_range", validRange: validRangeLabel(now) };
  }

  // Check if within [today, today+3] IST
  let matchedOffset = -1;
  let matchedDow = -1;
  for (let off = 0; off <= 3; off++) {
    const p = getIstParts(now, off);
    if (p.dateStr === targetDateStr) {
      matchedOffset = off;
      matchedDow = p.dayOfWeek;
      break;
    }
  }

  if (matchedOffset === -1) {
    // Check if the out-of-range date itself wasn't even within 0..3
    return { ok: false, reason: "out_of_range", validRange: validRangeLabel(now) };
  }

  if (matchedDow === 0) {
    // Sunday -> offer next valid non-Sunday within [today, today+3], else prior valid day
    let suggested = getIstParts(now, Math.min(matchedOffset + 1, 3));
    if (suggested.dayOfWeek === 0 || suggested.dateStr === targetDateStr) {
      suggested = getIstParts(now, Math.max(matchedOffset - 1, 0));
    }
    return {
      ok: false,
      reason: "sunday",
      suggestedDate: suggested.dateStr,
      suggestedLabel: suggested.label,
    };
  }

  return { ok: true, dateStr: targetDateStr, dayOffset: matchedOffset };
}

/**
 * Rejects slots on `today` (IST) that have already ended (morning 12:00, afternoon 16:00, evening 20:00).
 */
export function validateDeliverySlot(dateStr: string, slot: DeliverySlot, now: Date): boolean {
  const today = getIstParts(now, 0);
  if (dateStr !== today.dateStr) {
    return true;
  }
  return today.hour < SLOT_CUTOFF_IST_HOUR[slot];
}

export function validateAddressFields(input: {
  rawText: string;
  line1: string | null;
  landmark: string | null;
  requireLandmark: boolean;
}): boolean {
  const normalized = normalizeText(input.rawText);
  if (input.line1 && !normalized.includes(input.line1)) {
    return false;
  }
  if (input.landmark && !normalized.includes(input.landmark)) {
    return false;
  }
  if (input.requireLandmark && !input.landmark) {
    return false;
  }
  return true;
}

export function isActionAllowed(
  brandConfig: BrandConfig,
  action: "reattempt" | "address" | "payment_mode" | "rto",
): boolean {
  return brandConfig.allowed_actions.includes(action);
}

export const FIXED_RTO_REASONS = [
  "Customer says they did not order",
  "Customer refused delivery",
  "Customer requested return",
] as const;

export type FixedRtoReason = (typeof FIXED_RTO_REASONS)[number];

const NOT_ORDERED_RTO_RE = unicodeWordRegex(
  "never\\s+ordered|not\\s+ordered|didn't\\s+order|did\\s+not\\s+order|order\\s+(?:hi\\s+)?nahi\\s+kiya|ऑर्डर\\s+नहीं\\s+किया|ஆர்டர்\\s+செய்யவில்லை",
);
const REFUSED_RTO_RE = unicodeWordRegex(
  "refused?|don't\\s+want|dont\\s+want|do\\s+not\\s+want|nahi\\s+chahiye|mat\\s+bhejo|मत\\s+भेजो|வேண்டாம்",
);

/**
 * Picks a fixed, PII-free RTO reason from what the customer said/did — never courier remarks.
 */
export function resolveBotRtoReason(rawText: string, reasonCode: string): FixedRtoReason {
  const text = normalizeText(rawText);
  if (NOT_ORDERED_RTO_RE.test(text)) {
    return "Customer says they did not order";
  }
  if (REFUSED_RTO_RE.test(text) || reasonCode === "CUSTOMER_REFUSED") {
    return "Customer refused delivery";
  }
  return "Customer requested return";
}

export function parseFixedRtoReason(rawReason: unknown): FixedRtoReason | null {
  if (typeof rawReason !== "string") return null;
  const trimmed = rawReason.trim();
  return (FIXED_RTO_REASONS as readonly string[]).includes(trimmed)
    ? (trimmed as FixedRtoReason)
    : null;
}
