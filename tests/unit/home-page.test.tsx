import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HomePage from "@/app/page";

describe("HomePage", () => {
  it("renders WapasMat summary, three steps, safety/takeover highlights, test login, /login CTA, and GitHub link", () => {
    const html = renderToStaticMarkup(<HomePage />);

    expect(html).toContain("WapasMat");
    expect(html).toContain("Delivery fails");
    expect(html).toContain("Customer chats in their language");
    expect(html).toContain("TMS update is verified");
    expect(html).toContain("Lost-reply protection");
    expect(html).toContain("Human takeover");
    expect(html).toContain("Open ops desk");
    expect(html).toContain('href="/login"');
    expect(html).toContain("ops@wapasmat.local");
    expect(html).toContain("WapasMatDemo!2026");
    expect(html).toContain("https://github.com/SidM1403/WapasMat");
  });
});
