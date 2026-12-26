import { describe, expect, it } from "vitest";
import { detectLanguage, parsePreferredLanguage } from "@/engine/language";
import { convertIndicDigits, normalizeText, unicodeWordRegex } from "@/engine/normalize";

describe("normalizeText", () => {
  it("normalizes NFC, collapses whitespace, converts Indic digits, and joins spaced pincodes", () => {
    expect(convertIndicDigits("५६००३८")).toBe("560038");
    expect(convertIndicDigits("௬௦௦௦௨௦")).toBe("600020");
    expect(normalizeText("  pin   560 038 \n  ")).toBe("pin 560038");
    expect(normalizeText("पिनकोड ५६० ०३८")).toBe("पिनकोड 560038");
  });

  it("matches Devanagari and Tamil words safely with unicodeWordRegex", () => {
    const taRe = unicodeWordRegex("நாளை மறுநாள்|நாளை");
    expect("நாளை மறுநாள் வாருங்கள்".match(taRe)?.[0]).toBe("நாளை மறுநாள்");
    expect("நாளை வாருங்கள்".match(taRe)?.[0]).toBe("நாளை");

    const hiRe = unicodeWordRegex("परसों|कल");
    expect("परसों शाम में".match(hiRe)?.[0]).toBe("परसों");
  });
});

describe("detectLanguage", () => {
  const cases: Array<[string, "en" | "hinglish" | "hi" | "ta", "en" | "hinglish" | "hi" | "ta"]> = [
    ["Deliver tomorrow morning please", "en", "en"],
    ["Kal subah bhej do bhaiya", "en", "hinglish"],
    ["कल सुबह भेज दीजिए", "en", "hi"],
    ["நாளை காலை வாருங்கள்", "en", "ta"],
    ["naalai kaalai vanga", "en", "ta"],
    ["560038", "hi", "hi"],
    ["ok", "ta", "ta"],
    ["yes", "hinglish", "hinglish"],
    ["STOP", "ta", "ta"],
    ["👍", "hinglish", "hinglish"],
  ];

  it.each(cases)("detectLanguage(%j, %s) -> %s", (input, current, expected) => {
    expect(detectLanguage(input, current)).toBe(expected);
  });

  it("normalizes preferred_language", () => {
    expect(parsePreferredLanguage("hi")).toBe("hi");
    expect(parsePreferredLanguage("ta")).toBe("ta");
    expect(parsePreferredLanguage(null)).toBe("en");
  });
});
