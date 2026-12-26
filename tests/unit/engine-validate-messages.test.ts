import { describe, expect, it } from "vitest";
import { MESSAGE_CATALOGS } from "@/engine/messages";
import { validateAddressFields, validateDeliveryDate, validateDeliverySlot } from "@/engine/validate";

describe("message template parity & banned promises", () => {
  it("keeps identical template keys across en, hinglish, hi, and ta", () => {
    const enKeys = Object.keys(MESSAGE_CATALOGS.en).sort();
    for (const lang of ["hinglish", "hi", "ta"] as const) {
      expect(Object.keys(MESSAGE_CATALOGS[lang]).sort()).toEqual(enKeys);
    }
  });

  it("never promises discounts, refunds, or free delivery in any template", () => {
    const sampleParams = {
      brand: "Wakefit",
      awbLast4: "0001",
      awb: "DLV0001",
      pincode: "400013",
      codAmount: 499,
      paymentMode: "COD",
      dateLabel: "Mon 28 Dec",
      slotLabel: "morning",
      suggestedLabel: "Mon 28 Dec",
      validRangeLabel: "Sat 26 Dec – Tue 29 Dec",
      addressLine: "Flat 101, Mumbai 400013",
      pendingPrompt: "Which day?",
    };

    const bannedPromiseRe =
      /(?:we(?:'ll| will) give (?:a )?(?:discount|refund)|free delivery|10% off|50% off|refund approved)/i;

    for (const [lang, catalog] of Object.entries(MESSAGE_CATALOGS)) {
      for (const [key, fn] of Object.entries(catalog)) {
        const rendered = (fn as (p: typeof sampleParams) => string)(sampleParams);
        expect(rendered.length, `${lang}.${key} should be non-empty`).toBeGreaterThan(0);
        expect(rendered, `${lang}.${key} contains banned promise`).not.toMatch(bannedPromiseRe);
      }
    }
  });
});

describe("date & slot validation with injected IST clock", () => {
  it("catches Saturday -> Sunday trap and offers Monday", () => {
    // Sat 26 Dec 2026 10:00 IST
    const satNow = new Date("2026-12-26T10:00:00+05:30");
    const res = validateDeliveryDate({ type: "tomorrow", value: null }, satNow);
    expect(res.ok).toBe(false);
    if (!res.ok && res.reason === "sunday") {
      expect(res.suggestedDate).toBe("2026-12-28");
    } else {
      throw new Error("Expected sunday rejection");
    }
  });

  it("handles 23:55 IST rollover correctly", () => {
    // Fri 25 Dec 2026 23:55 IST (= 18:25 UTC)
    const friLate = new Date("2026-12-25T23:55:00+05:30");
    const todayRes = validateDeliveryDate({ type: "today", value: null }, friLate);
    expect(todayRes.ok).toBe(true);
    if (todayRes.ok) {
      expect(todayRes.dateStr).toBe("2026-12-25");
    }
    const tomorrowRes = validateDeliveryDate({ type: "tomorrow", value: null }, friLate);
    expect(tomorrowRes.ok).toBe(true);
    if (tomorrowRes.ok) {
      expect(tomorrowRes.dateStr).toBe("2026-12-26");
    }
  });

  it("rejects slots on today that have already ended (12:00 / 16:00 / 20:00 IST)", () => {
    const morningEnded = new Date("2026-12-28T12:05:00+05:30");
    expect(validateDeliverySlot("2026-12-28", "morning", morningEnded)).toBe(false);
    expect(validateDeliverySlot("2026-12-28", "afternoon", morningEnded)).toBe(true);

    const afternoonEnded = new Date("2026-12-28T16:00:00+05:30");
    expect(validateDeliverySlot("2026-12-28", "afternoon", afternoonEnded)).toBe(false);
    expect(validateDeliverySlot("2026-12-28", "evening", afternoonEnded)).toBe(true);

    const eveningEnded = new Date("2026-12-28T20:00:00+05:30");
    expect(validateDeliverySlot("2026-12-28", "evening", eveningEnded)).toBe(false);

    // Future day allows all slots
    expect(validateDeliverySlot("2026-12-29", "morning", eveningEnded)).toBe(true);
  });

  it("rejects out-of-range dates beyond today+3", () => {
    const mon = new Date("2026-12-28T10:00:00+05:30");
    const res = validateDeliveryDate({ type: "date", value: "2027-01-05" }, mon);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("out_of_range");
    }
  });

  it("enforces grounding check on line1 and landmark", () => {
    expect(
      validateAddressFields({
        rawText: "Flat 42, Sector 9, near Park, 400013",
        line1: "Flat 42, Sector 9",
        landmark: "Park",
        requireLandmark: true,
      }),
    ).toBe(true);

    expect(
      validateAddressFields({
        rawText: "Flat 42, Sector 9, 400013",
        line1: "Hallucinated Street",
        landmark: null,
        requireLandmark: false,
      }),
    ).toBe(false);
  });
});
