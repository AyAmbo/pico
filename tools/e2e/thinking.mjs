import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep, checkBehavior } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Read a live response" });
  writeFileSync(join(installation.data, "profiles/personal/sessions", sessionId, "workspace/notes.txt"), "A short note");
  await page.locator(".s-item").first().click();
  await call("session:prompt", { sessionId, text: "Inspect the live steps" });
  const live = page.locator(".streaming .thinking-head");
  await live.waitFor({ timeout: 60000 });
  await live.click();
  const first = page.locator(".thinking-body").first();
  await page.waitForFunction(() => document.querySelector(".thinking-body")?.scrollHeight > 500);
  await first.evaluate((el) => (el.scrollTop = 92));
  const position = () => first.evaluate((el) => [Math.round(el.getBoundingClientRect().top), el.scrollTop]);
  const before = await position();
  await page.locator(".tool-head").first().waitFor();
  await live.waitFor();
  assert.equal(await live.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".thinking.open").count(), 1, "The first step must stay open");
  const saved = await position();
  console.log("First step before and after the tool", before, saved);
  assert.ok(Math.abs(before[0] - saved[0]) < 3);
  assert.equal(saved[1], before[1]);
  await live.click();
  const secondTop = () =>
    page
      .locator(".thinking-body")
      .nth(1)
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await sleep(120);
  const reading = await secondTop();
  await page.locator(".msg.assistant:not(.streaming)").getByText("Here is how I would approach this:", { exact: true }).first().waitFor();
  await sleep(350);
  assert.equal(await page.locator(".thinking.open").count(), 2);
  assert.equal(await page.locator(".turn-fold").first().getAttribute("aria-expanded"), "true");
  const after = await position();
  const final = await secondTop();
  console.log("Second step before and after completion", reading, final);
  assert.ok(Math.abs(reading - final) < 3);
  assert.equal(after[1], before[1]);
  await page.getByLabel("Jump to latest").click();
  await sleep(150);
  assert.ok(await page.locator(".chat-scroll").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 3));
  await page.locator(".turn-fold").first().click();
  assert.equal(await page.locator(".turn-fold").first().getAttribute("aria-expanded"), "false");
  await page.locator(".turn-fold").first().click();
  assert.equal(await page.locator(".thinking.open").count(), 2, "Reopening a turn restores the reader's choices");
  await page.locator(".thinking-head").first().click();
  assert.equal(await page.locator(".turn-fold").first().getAttribute("aria-expanded"), "true", "An explicitly opened turn stays open");
  await page.locator(".turn-fold").first().click();

  const display = page.getByLabel("Conversation display");
  await display.selectOption("detailed");
  await call("session:prompt", { sessionId, text: "Check the conversation views" });
  await live.click();
  await live.click();
  assert.equal(await live.getAttribute("aria-expanded"), "false");
  await page.locator(".tool-card.running .tool-sum").filter({ hasText: "release-view" }).waitFor();
  const tools = () => page.locator(".tool-name").allTextContents();
  assert.deepEqual(await tools(), ["read", "read", "bash"]);
  await display.selectOption("standard");
  assert.deepEqual(await tools(), ["read", "bash"]);
  await display.selectOption("compact");
  checkBehavior("compact-live", await tools(), ["bash"]);
  writeFileSync(join(installation.data, "profiles/personal/sessions", sessionId, "workspace/release-view"), "go");
  await page.locator(".timeline-row").getByText("Finished the view check.", { exact: true }).waitFor();
  await page.locator(".tool-card").first().waitFor({ state: "detached" });
  assert.deepEqual(await page.locator(".turn-fold").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-expanded"))), ["false", "false"]);
  console.log("A closed live thought did not override Compact or Standard. Both completed turns folded.");
} finally {
  await installation.cleanup(app);
}
