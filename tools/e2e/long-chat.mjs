// Benchmark a real terminal-to-chat switch against the same large transcript on any build.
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
  const dir = join(data, "profiles/personal/sessions", id);
  const history = [{ type: "session", version: 3, id, cwd: "/workspace", timestamp: new Date().toISOString() }];
  let parentId = null;
  const append = (fields) => {
    const id = "e" + history.length;
    const timestamp = new Date(1760000000000 + history.length * 1000).toISOString();
    history.push({ id, parentId, timestamp, ...fields });
    parentId = id;
  };
  const msg = (role, content, extra = {}) =>
    append({ type: "message", message: { timestamp: 1760000000000 + history.length * 1000, role, content, ...extra } });
  append({ type: "model_change", provider: "lan", modelId: "qwen3-coder-30b" });
  append({ type: "thinking_level_change", thinkingLevel: "medium" });
  for (let i = 1; i <= 300; i++) {
    if (i === 251) append({ type: "compaction", summary: "Reviewed 250 prompts.", tokensBefore: 76000, firstKeptEntryId: parentId });
    msg("user", i === 215 ? "Please review. ".repeat(30) + "Neptune" : "Inspect module " + i);
    for (let j = 1; j <= 3; j++) {
      const key = "t" + i + "_" + j;
      msg("assistant", [
        { type: "thinking", thinking: "Checking the module." },
        { type: "toolCall", id: key, name: "read", arguments: { path: "src/module" + i + ".ts" } },
      ]);
      msg("toolResult", [{ type: "text", text: "export const ok = true;\n".repeat(12) }], { toolCallId: key, toolName: "read", isError: false });
    }
    msg("assistant", [{ type: "text", text: "**Module " + i + "** is ready. Verified exports and type checks." }], {
      provider: "lan",
      model: "qwen3-coder-30b",
      stopReason: "stop",
    });
  }
  writeFileSync(join(dir, "pi", "history.jsonl"), history.map((x) => JSON.stringify(x)).join("\n") + "\n");
  await page.locator(".s-item").filter({ hasText: "Long conversation" }).first().click();
  await page.getByText("Module 300", { exact: true }).last().waitFor({ timeout: 60000 });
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
  const group = page.locator("[data-row='fold-" + history.find((e) => e.message?.content === "Inspect module 241").id + "'] button");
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
  await page.getByLabel("Conversation display").selectOption("detailed");
  await visible(241);
  assert.equal(await page.locator(".turn-fold").count(), 0);
  await page.getByLabel("Conversation display").selectOption("compact");
  await visible(241);
  const scroll = page.locator(".chat-scroll");
  await scroll.evaluate((el) => (el.scrollTop = 0));
  await page.getByText("Load earlier messages").click();
  await visible(240);
  await page.getByLabel("Jump to latest").click();
  await visible(300);
  assert.ok(await scroll.evaluate((el) => el.scrollWidth === el.clientWidth));
  console.log("Older pages, jumps, folds, view modes, scroll and draft retained.");
} finally {
  await installation.cleanup(app);
}
