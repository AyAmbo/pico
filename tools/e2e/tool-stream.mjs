// Check what is visible while pi is still receiving tool arguments, before
// execution or a saved transcript could supply the missing information.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Live file changes" });
  const file = join(installation.data, "profiles/personal/sessions", sessionId, "workspace/preview.py");
  await page.locator(".s-item").first().click();
  await call("session:prompt", { sessionId, text: "Stream a Python file" });
  const card = page.locator(".streaming .tool-card");
  const head = card.locator(".tool-head");
  const preview = card.locator(".tool-preview pre");
  await preview.filter({ hasText: /print\("sample \d+"\)\nprint/ }).waitFor({ timeout: 60000 });
  assert.equal(await head.locator(".tool-name").innerText(), "write");
  assert.equal(await head.locator(".tool-sum").innerText(), "preview.py");
  const initial = await preview.textContent();
  const progress = await head.locator(".tool-progress").innerText();
  await head.click();
  assert.equal(await head.getAttribute("aria-expanded"), "false");
  await page.waitForFunction((old) => document.querySelector(".tool-progress")?.innerText !== old, progress);
  assert.equal(await preview.count(), 0);
  await head.click();
  assert.notEqual(await preview.textContent(), initial);
  assert.equal(existsSync(file), false);

  await page.locator(".turn-fold").click();
  await page.locator(".tool-head").filter({ hasText: "preview.py" }).click();
  const saved = readFileSync(file, "utf8");
  assert.ok(saved.startsWith('print("sample 0")\n') && saved.endsWith('print("sample 99")\n'));
  assert.equal(await page.locator(".tool-body .tool-out pre").first().textContent(), saved);
  assert.equal(await card.count(), 0);

  await call("session:prompt", { sessionId, text: "Stream a Python edit" });
  await preview.filter({ hasText: 'print("revision' }).waitFor();
  assert.equal(await head.locator(".tool-name").innerText(), "edit");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 880));
  await call("app:setSettings", { uiScale: 2 });
  await page.waitForFunction(() => window.innerWidth <= 650);
  await page.waitForFunction(() => {
    const pane = document.querySelector(".chat-scroll").getBoundingClientRect();
    const tool = document.querySelector(".streaming .tool-card")?.getBoundingClientRect();
    return tool && tool.top >= pane.top - 1 && tool.bottom <= pane.bottom + 1;
  });
  await call("session:abort", { sessionId });
  await page.locator(".working-time").waitFor({ state: "detached" });
  assert.equal(await card.count(), 0);
  assert.equal(readFileSync(file, "utf8"), saved);
  console.log("Live file preview, disclosure, completed write and interrupted edit passed.");
} finally {
  await installation.cleanup(app);
}
