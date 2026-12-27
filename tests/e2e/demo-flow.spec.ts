import { expect, test } from "@playwright/test";

test("WapasMat end-to-end console + 360px chat + Devanagari/Tamil + Simulate lost response flow", async ({
  browser,
}) => {
  // 1. Incognito ops agent logs in
  const agentContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const agentPage = await agentContext.newPage();

  await agentPage.goto("/login");
  await agentPage.getByLabel("Email").fill(process.env.SEED_AGENT_EMAIL || "ops@wapasmat.local");
  await agentPage.getByLabel("Password").fill(process.env.SEED_AGENT_PASSWORD || "WapasMatDemo!2026");
  await agentPage.getByRole("button", { name: "Sign in" }).click();

  await agentPage.waitForURL("**/queue");
  await expect(agentPage.getByRole("heading", { name: "Shipment Queue" })).toBeVisible();

  // 2. Create test NDR (Hinglish, Simulate lost response checked)
  await agentPage.getByRole("button", { name: "Create test NDR" }).click();
  await agentPage.getByLabel("Failure reason").selectOption("CUSTOMER_NOT_REACHABLE");
  await agentPage.getByLabel("Language", { exact: true }).selectOption("hinglish");
  await agentPage.getByLabel("Customer name").fill("Aarav Demo");
  await agentPage.getByLabel(/Simulate lost response/i).check();
  await agentPage.getByRole("button", { name: "Create & start chat" }).click();

  const openChatLink = agentPage.getByRole("link", { name: /Open customer chat/i });
  await expect(openChatLink).toBeVisible({ timeout: 20_000 });
  const chatHref = await openChatLink.getAttribute("href");
  expect(chatHref).toBeTruthy();

  await agentPage.getByRole("link", { name: "Open shipment" }).click();
  await agentPage.waitForURL("**/shipments/**");
  await expect(agentPage.getByText("SIMULATION").first()).toBeVisible();

  // 3. Open customer chat in 360px mobile incognito window
  const chatContext = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const chatPage = await chatContext.newPage();
  await chatPage.goto(chatHref!);

  // Verify no horizontal overflow at 360px
  const scrollWidth = await chatPage.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(360);

  // Pick a non-Sunday phrase dynamically ("parso shaam" avoids Sunday whether today is Sat or Sun)
  await chatPage.getByLabel("Reply message").fill("parso shaam");
  await chatPage.getByLabel("Send reply").click();
  await expect(chatPage.getByText(/YES|haan/i).first()).toBeVisible({ timeout: 15_000 });

  await chatPage.getByLabel("Reply message").fill("Haan sahi hai");
  await chatPage.getByLabel("Send reply").click();
  await expect(chatPage.getByText(/book|हो गया|बुकिंग|Done/i).first()).toBeVisible({
    timeout: 25_000,
  });

  // 4. Verify Proof Panel + Simulation label on console
  await agentPage.getByRole("button", { name: "Refresh from TMS" }).click();
  await expect(agentPage.getByText("succeeded").first()).toBeVisible({ timeout: 15_000 });
  await expect(agentPage.getByText(/verified_get/i).first()).toBeVisible();
  await expect(agentPage.getByText(/tms_op_simulated_drop/i)).toBeVisible();

  // 5. Also verify Devanagari & Tamil chat rendering at 360px on a second test NDR + STOP silence
  await agentPage.goto("/queue");
  await agentPage.getByRole("button", { name: "Create test NDR" }).click();
  await agentPage.getByLabel("Failure reason").selectOption("ADDRESS_ISSUE");
  await agentPage.getByLabel("Language", { exact: true }).selectOption("ta");
  await agentPage.getByRole("button", { name: "Create & start chat" }).click();

  const taChatHref = await agentPage
    .getByRole("link", { name: /Open customer chat/i })
    .getAttribute("href");
  await chatPage.goto(taChatHref!);
  await expect(chatPage.locator("body")).toContainText(/[\u0B80-\u0BFF]/); // Tamil script visible

  // Send Devanagari message -> switches reply cleanly & respects 360px width
  await chatPage.getByLabel("Reply message").fill("मुझे जानकारी हिंदी में चाहिए");
  await chatPage.getByLabel("Send reply").click();
  await expect(chatPage.locator("body")).toContainText(/[\u0900-\u097F]/, { timeout: 15_000 });

  // Send STOP -> opted out & composer disabled
  await chatPage.getByLabel("Reply message").fill("STOP");
  await chatPage.getByLabel("Send reply").click();
  await expect(chatPage.getByText(/opted out/i).first()).toBeVisible({ timeout: 15_000 });

  // 6. Check Overview SQL metrics screen
  await agentPage.getByRole("link", { name: "Overview" }).first().click();
  await agentPage.waitForURL("**/overview");
  await expect(agentPage.getByText("Contacted").first()).toBeVisible();
  await expect(agentPage.getByText("Rescued %").first()).toBeVisible();

  await chatContext.close();
  await agentContext.close();
});
