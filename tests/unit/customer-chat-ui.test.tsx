import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomerChatClient } from "@/components/customer-chat-client";

describe("CustomerChatClient layout & state visibility", () => {
  it("hides internal engine state badge when open and keeps input + send button constrained cleanly for desktop and 360px phones", () => {
    const html = renderToStaticMarkup(
      <CustomerChatClient
        token="tok_1234567890abcdef"
        initial={{
          brand: "Wakefit",
          awbLast4: "5F88",
          state: "AWAITING_REPLY",
          closed: false,
          optedOut: false,
          messages: [
            {
              id: "m1",
              direction: "outbound",
              sender: "bot",
              body: "Delivery attempt failed. Reply with preferred date and slot or https://pay.dellivery.example/very-long-unbroken-token-path-that-must-wrap-at-360px.",
              createdAt: "2026-12-27T09:00:00.000Z",
            },
          ],
        }}
      />,
    );

    expect(html).not.toContain("AWAITING_REPLY");
    expect(html).not.toContain("Chat closed");
    expect(html).toContain("h-[100dvh]");
    expect(html).toContain("max-h-[100dvh]");
    expect(html).toContain("overflow-hidden");
    expect(html).toContain("max-w-[360px]");
    expect(html).toContain("min-h-0 flex-1");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain('src="/icon.svg"');
    expect(html).toContain("rounded-2xl");
    expect(html).toContain('aria-label="Reply message"');
    expect(html).toContain('aria-label="Send reply"');
    expect(html).toContain("w-0 min-w-0 flex-1");
  });

  it("shows 'Chat closed' only when closed without exposing raw enum state names", () => {
    const html = renderToStaticMarkup(
      <CustomerChatClient
        token="tok_1234567890abcdef"
        initial={{
          brand: "Wakefit",
          awbLast4: "5F88",
          state: "OPTED_OUT",
          closed: true,
          optedOut: true,
          messages: [],
        }}
      />,
    );

    expect(html).toContain("Chat closed");
    expect(html).not.toContain("OPTED_OUT");
    expect(html).not.toContain("CLOSED");
    expect(html).toContain('aria-label="Reply message"');
    expect(html).toContain('aria-label="Send reply"');
  });
});
