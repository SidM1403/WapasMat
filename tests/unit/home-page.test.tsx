import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HomePage from "@/app/page";

describe("HomePage", () => {
  it("renders sticky navigation, sample confirmation chat, 4 language greetings, bands, test login, and footer", () => {
    const html = renderToStaticMarkup(<HomePage />);

    expect(html).toContain("WapasMat");
    expect(html).toContain('src="/icon.svg"');
    expect(html).toContain("#how-it-works");
    expect(html).toContain("#safety");
    expect(html).toContain("max-w-[1200px]");
    expect(html).toContain("Delivery fails");
    expect(html).toContain("Customer chats in their language");
    expect(html).toContain("TMS update is verified");
    expect(html).toContain("Lost-reply protection");
    expect(html).toContain("Human takeover");
    expect(html).toContain("Open ops desk");
    expect(html).toContain('href="/login"');

    // Sample chat follows time choice -> confirmation prompt -> haan -> booked, with no "TMS" in chat
    expect(html).toContain("Kal subah bhej dijiye");
    expect(html).toContain("Confirm karne ke liye haan likhein.");
    expect(html).toContain("haan");
    expect(html).toContain("Kal subah ka re-attempt book ho gaya hai.");
    const chatStart = html.indexOf('aria-label="Sample Hinglish customer chat"');
    const chatEnd = html.indexOf("</aside>", chatStart);
    expect(html.slice(chatStart, chatEnd)).not.toContain("TMS");

    // Greetings strip across English, Hinglish, Hindi, Tamil
    expect(html).toContain("English");
    expect(html).toContain("Hinglish");
    expect(html).toContain("Hindi");
    expect(html).toContain("Tamil");
    expect(html).toContain("नमस्ते");
    expect(html).toContain("வணக்கம்");

    // Test login, footer copy, and plain-language check (no "never")
    expect(html).toContain("ops@wapasmat.local");
    expect(html).toContain("WapasMatDemo!2026");
    expect(html).toContain("Prototype built for the Dellivery NDR Rescue brief");
    expect(html).toContain("https://github.com/SidM1403/WapasMat");
    expect(html).not.toMatch(/\bnever\b/i);
  });
});
