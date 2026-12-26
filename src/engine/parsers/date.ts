import { normalizeText, unicodeWordRegex } from "../normalize";
import type { DateRef } from "../types";

export interface DateParseResult {
  date_ref: DateRef;
  negated_values: string[];
}

const NEGATED_TOMORROW_RE = unicodeWordRegex(
  "kal\\s+(?:nahi|nhi|mat|nahin)|not\\s+tomorrow|tomorrow\\s+(?:no|nahi|not)|कल\\s+(?:नहीं|मत)|நாளை\\s+(?:இல்லை|வேண்டாம்)",
  "giu",
);
const NEGATED_TODAY_RE = unicodeWordRegex(
  "aaj\\s+(?:nahi|nhi|mat|nahin)|not\\s+today|आज\\s+(?:नहीं|मत)|இன்று\\s+(?:இல்லை|வேண்டாம்)",
  "giu",
);
const NEGATED_DAY_AFTER_RE = unicodeWordRegex(
  "parso\\s+(?:nahi|nhi|mat|nahin)|not\\s+day\\s+after|परसों\\s+(?:नहीं|मत)|நாளை மறுநாள்\\s+(?:இல்லை|வேண்டாம்)",
  "giu",
);

const OUT_OF_RANGE_RE = unicodeWordRegex(
  "next\\s+week|agle\\s+hafte|agle\\s+week|agla\\s+hafta|next\\s+month|अगले\\s+(?:हफ्ते|सप्ताह|महीने)|அடுத்த\\s+(?:வாரம்|மாதம்)",
);

// Match longer phrases BEFORE shorter ones ("day after tomorrow" before "tomorrow", "நாளை மறுநாள்" before "நாளை")
const DAY_AFTER_RE = unicodeWordRegex(
  "day\\s+after\\s+tomorrow|day\\s+after|parso|parson|परसों|நாளை\\s+மறுநாள்|naalai\\s+marunaal|nalai\\s+marunal",
);
const TOMORROW_RE = unicodeWordRegex("tomorrow|tmrw|tmw|kal|कल|நாளை|naalai|nalai");
const TODAY_RE = unicodeWordRegex("today|aaj|आज|இன்று|indru|inniku");

const ISO_DATE_RE = /(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)/;
const DMY_NUMERIC_RE = /(?<!\d)(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)(?!\d)/;
const DAY_MONTH_RE =
  /(?<!\d)(\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*)(?![\p{L}\p{M}])/iu;

const WEEKDAY_PATTERNS: Array<[string, RegExp]> = [
  ["monday", unicodeWordRegex("monday|mon|somwar|somvaar|सोमवार|திங்கள்|திங்கட்கிழமை")],
  ["tuesday", unicodeWordRegex("tuesday|tue|tues|mangalwar|mangalvaar|मंगलवार|செவ்வாய்")],
  ["wednesday", unicodeWordRegex("wednesday|wed|budhwar|budhvaar|बुधवार|புதன்")],
  ["thursday", unicodeWordRegex("thursday|thu|thur|guruwar|veerwar|गुरुवार|வியாழன்")],
  ["friday", unicodeWordRegex("friday|fri|shukrawar|shukravaar|शुक्रवार|வெள்ளி")],
  ["saturday", unicodeWordRegex("saturday|sat|shaniwar|shanivaar|शनिवार|சனி")],
  ["sunday", unicodeWordRegex("sunday|sun|raviwar|ravivaar|इतवार|रविवार|ஞாயிறு|ஞாயிற்றுக்கிழமை")],
];

export function parseDateRef(raw: string): DateParseResult {
  const original = normalizeText(raw);
  if (!original) {
    return { date_ref: { type: "none", value: null }, negated_values: [] };
  }

  const negated_values: string[] = [];
  let text = original;

  if (NEGATED_DAY_AFTER_RE.test(text)) {
    negated_values.push("day_after");
    text = text.replace(NEGATED_DAY_AFTER_RE, " ");
  }
  if (NEGATED_TOMORROW_RE.test(text)) {
    negated_values.push("tomorrow");
    text = text.replace(NEGATED_TOMORROW_RE, " ");
  }
  if (NEGATED_TODAY_RE.test(text)) {
    negated_values.push("today");
    text = text.replace(NEGATED_TODAY_RE, " ");
  }

  if (OUT_OF_RANGE_RE.test(text)) {
    return { date_ref: { type: "date", value: "OUT_OF_RANGE" }, negated_values };
  }

  if (DAY_AFTER_RE.test(text)) {
    return { date_ref: { type: "day_after", value: null }, negated_values };
  }
  if (TOMORROW_RE.test(text)) {
    return { date_ref: { type: "tomorrow", value: null }, negated_values };
  }
  if (TODAY_RE.test(text)) {
    return { date_ref: { type: "today", value: null }, negated_values };
  }

  const isoMatch = text.match(ISO_DATE_RE);
  if (isoMatch?.[1]) {
    return { date_ref: { type: "date", value: isoMatch[1] }, negated_values };
  }

  const dayMonthMatch = text.match(DAY_MONTH_RE);
  if (dayMonthMatch?.[1]) {
    return { date_ref: { type: "date", value: dayMonthMatch[1] }, negated_values };
  }

  const dmyMatch = text.match(DMY_NUMERIC_RE);
  if (dmyMatch?.[1]) {
    return { date_ref: { type: "date", value: dmyMatch[1] }, negated_values };
  }

  for (const [weekday, regex] of WEEKDAY_PATTERNS) {
    if (regex.test(text)) {
      return { date_ref: { type: "weekday", value: weekday }, negated_values };
    }
  }

  return { date_ref: { type: "none", value: null }, negated_values };
}
