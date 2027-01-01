// Benchmark a real terminal-to-chat switch against the same large transcript on any build.
import { longChat } from "../fixtures/long-chat.mjs";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
try {
  const { id } = await call("sessions:create", { title: "Long conversation" });
  const { id: other } = await call("sessions:create", { title: "Other conversation" });
  const dir = join(data, "profiles/personal/sessions", id);
  const history = longChat(id);
  history.at(-1).message.content[0].text += "\n\n$z^2$\n\n~~~js\nconst answer = 42;\n~~~";
  writeFileSync(join(dir, "pi", "history.jsonl"), history.map((x) => JSON.stringify(x)).join("\n") + "\n");
  // Only the combined profile has enough samples for a time-to-first-token estimate.
  const rows = [1, 2, 3, 4, 5].map(
    (n) =>
      JSON.stringify({
        type: "assistant",
        provider: "lan",
        model: "qwen3-coder-30b",
        messageTs: history.at(-1).message.timestamp - (5 - n) * 1000,
        requestStart: 10,
        firstTokenAt: 110 + 100 * n,
        endAt: 1000,
        usage: { input: n * 1000, output: 100 },
      }) + "\n",
  );
  writeFileSync(join(dir, "state/metrics.jsonl"), rows.pop());
  writeFileSync(join(dir, "..", other, "state/metrics.jsonl"), rows.join(""));
  await page.locator(".s-item").filter({ hasText: "Long conversation" }).first().click();
  await page.getByText("Module 300", { exact: true }).last().waitFor({ timeout: 60000 });
  await page.locator(".md .katex").last().waitFor({ timeout: 3000 });
  await page.locator(".md .hljs-keyword").filter({ hasText: "const" }).first().waitFor({ timeout: 3000 });
  const estimate = page.locator(".metrics-line .est").filter({ hasText: "600 ms" });
  await estimate.waitFor();
  const pill = page.locator(".s-head .model-pill");
  const composer = page.locator(".composer textarea");
  const sidebar = (sid) => page.locator('[data-session="' + sid + '"] .s-open');
  await composer.fill("Draft before switching");
  await pill.click();
  await page.getByRole("menuitem", { name: "lan/devstral-small", exact: true }).click();
  await sidebar(other).click();
  await pill.filter({ hasText: "Qwen" }).waitFor();
  assert.equal(await composer.inputValue(), "");
  await sidebar(id).click();
  await pill.filter({ hasText: "Devstral" }).waitFor();
  await estimate.waitFor();
  assert.equal(await composer.inputValue(), "Draft before switching");
  assert.ok((await call("sessions:list")).every((s) => s.driver === "none"));
  await composer.fill("");
  await pill.click();
  await page.getByRole("menuitem", { name: "lan/qwen3-coder-30b", exact: true }).click();
  await pill.filter({ hasText: "Qwen" }).waitFor();
  console.log("Switched immediately after a stopped model change. Model, timing estimate and draft restored offline.");
  const mode = (name) => page.locator(".segmented button").filter({ hasText: name }).first();
  const trials = [];
  for (let i = 0; i < 3; i++) {
    await mode("Terminal").click();
    await page.locator(".xterm-rows").waitFor({ timeout: 60000 });
    await sleep(i === 0 ? 800 : 200);
    trials.push(
      await page.evaluate(async () => {
        const el = [...document.querySelectorAll(".segmented button")].find((b) => b.textContent.trim() === "Chat");
        const start = performance.now();
        el.click();
        while (!document.querySelector(".chat-scroll")?.textContent.includes("Module 300") && performance.now() - start < 20000)
          await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return { ms: Math.round(performance.now() - start), nodes: document.querySelectorAll(".chat-scroll *").length };
      }),
    );
  }
  console.log("Terminal to chat", JSON.stringify(trials));
  assert.ok(trials.every((t) => t.nodes > 0 && t.nodes < 3000 && t.ms < 5000));
  page.setDefaultTimeout(7500);
  const title = (n) => page.getByText("Inspect module " + n, { exact: true }).first();
  const visible = async (n) => {
    await title(n).waitFor();
    await sleep(250);
    assert.ok(
      await title(n).evaluate((el) => {
        const box = el.closest(".chat-scroll").getBoundingClientRect();
        const top = el.getBoundingClientRect().top;
        return top >= box.top - 2 && top < box.bottom;
      }),
      "Visible prompt " + n,
    );
  };
  await visible(300);
  if (process.env.PICO_REVIEW_DIR) await page.screenshot({ path: join(process.env.PICO_REVIEW_DIR, "timeline.png") });
  await page.locator(".composer textarea").fill("Keep this draft");
  await page.getByLabel("Jump to prompt", { exact: true }).click();
  await page.locator(".prompt-search").fill("Neptune");
  assert.equal(await page.locator(".prompt-list button").count(), 1);
  assert.match(await page.locator(".prompt-list button").innerText(), /Neptune/);
  await page.locator(".prompt-search").fill("Inspect module 241");
  await page.locator(".prompt-list button").first().click();
  await visible(241);
  await page.keyboard.press("Alt+ArrowUp");
  await visible(240);
  await page.keyboard.press("Alt+ArrowDown");
  await visible(241);
  const prompt = history.findIndex((e) => e.message?.content === "Inspect module 241");
  const group = page.locator("[data-row='fold-" + history[prompt].id + "'] button");
  await group.click();
  await page.locator(".tool-head").first().click();
  await mode("Terminal").click();
  await page.locator(".xterm-rows").waitFor();
  await sleep(350);
  await mode("Chat").click();
  await visible(241);
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".tool-head").first().getAttribute("aria-expanded"), "true");
  await page.locator(".tool-head").first().click();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Keep this draft");
  const display = page.getByLabel("Conversation display");
  await display.click();
  await page.locator(".chat-navigator select:open").waitFor();
  assert.ok(await display.evaluate((select) => [...select.options].every((o) => o.getAttribute("aria-description") && o.scrollWidth <= o.clientWidth + 1)));
  await page.keyboard.press("Escape");
  await display.selectOption("detailed");
  await visible(241);
  assert.equal(await page.locator(".turn-fold").count(), 0);
  await display.selectOption("compact");
  await visible(241);
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  await group.click();
  const switchAt = async (node, next) => {
    // The top row itself disappears during these mode switches.
    await node.evaluate((el) => {
      const scroller = el.closest(".chat-scroll");
      scroller.scrollTop += el.closest("[data-row]").getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    });
    await sleep(150);
    await display.selectOption(next);
    await visible(241);
    assert.equal(await page.locator(".prompt-jump").innerText(), "241 / 300");
  };
  await switchAt(group, "detailed");
  await switchAt(page.locator('[data-row="' + history[prompt + 3].id + '"]'), "standard");
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  console.log("Switching from summaries and individual tool steps kept the same prompt in view.");
  const scroll = page.locator(".chat-scroll");
  await scroll.evaluate((el) => (el.scrollTop = 0));
  await page.getByText("Load earlier messages").click();
  await visible(240);
  await page.getByLabel("Jump to latest").click();
  await visible(300);
  assert.ok(await scroll.evaluate((el) => el.scrollWidth === el.clientWidth));
  await call("app:setSettings", { uiScale: 2, sidebarCollapsed: true });
  await page.waitForFunction(() => innerWidth <= 720);
  await display.focus();
  await page.keyboard.press("Space");
  await page.locator(".chat-navigator select:open").waitFor();
  assert.ok(
    await display.evaluate((select) =>
      [...select.options].every((option) => {
        const box = option.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.top >= 0 &&
          box.left >= 0 &&
          box.bottom <= innerHeight + 1 &&
          box.right <= innerWidth + 1 &&
          option.scrollWidth <= option.clientWidth + 1
        );
      }),
    ),
    "All three view descriptions should fit at 200% zoom",
  );
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Escape");
  assert.equal(await display.inputValue(), "standard");
  assert.ok(await display.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Space");
  await page.locator(".chat-navigator select:open").waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".chat-navigator select")?.value === "detailed");
  assert.equal(await page.locator(".turn-fold").count(), 0);
  console.log("Older pages, jumps, folds, view modes, scroll and draft retained.");
} finally {
  await installation.cleanup(app);
}
