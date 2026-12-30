// Browse a real Podman session before first launch, after Stop and after deletion.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const profile = join(test.data, "profiles/personal");
const configPath = join(profile, "agent/models.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
config.providers.lan.models[1].reasoning = true;
writeFileSync(configPath, JSON.stringify(config));
const { app, page } = await launch(test, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
page.setDefaultTimeout(15000);
try {
  assert.equal((await call("app:state")).settings.sessionStartup, "on-demand");
  const { id: sessionId } = await call("sessions:create", { title: "Saved project" });
  const dir = join(profile, "sessions", sessionId);
  const meta = () => JSON.parse(readFileSync(join(dir, "session.json"), "utf8"));
  const status = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
  const containers = () => call("containers:list");
  const snapshot = () => call("session:open", { sessionId });
  const waitForPi = async (target) => {
    for (let i = 0; i < 500; i++) {
      const current = await status();
      if (current.status === "error") throw Error(current.statusDetail);
      if (current.status === target && current.driver === "shared") return;
      await sleep(100);
    }
    throw Error("Did not reach " + target + " from " + (await status()).status);
  };
  const open = async () => {
    await page.locator('[data-session="' + sessionId + '"] .s-open').click();
    await page.locator(".s-tabs").waitFor();
  };
  const settings = async () => {
    await page.keyboard.press("Control+,");
    await page.locator(".settings-nav").waitFor();
  };
  const checkStopped = async (id) => {
    await page
      .locator(".container-status")
      .filter({ hasText: id ? "Stopped" : "No container" })
      .waitFor();
    assert.equal((await status()).driver, "none");
    assert.deepEqual(
      (await containers()).map((c) => [c.id, c.state]),
      id ? [[id, "exited"]] : [],
    );
  };
  const composer = page.locator(".composer textarea").first();
  const pill = page.locator(".s-head .model-pill");
  const choose = async (name) => {
    await pill.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const first = meta().lastUsedAt;
  await open();
  await checkStopped();
  await choose("lan/devstral-small");
  await choose("high");
  await composer.fill("/mod");
  await settings();
  await open();
  await pill.filter({ hasText: /Devstral.*high/ }).waitFor();
  assert.equal(await composer.inputValue(), "/mod");
  await checkStopped();
  assert.ok(meta().lastViewedAt);
  assert.equal(meta().lastUsedAt, first);
  console.log("New session, model and thinking selection, slash completion and draft stayed offline.");

  const message = "Please describe a simple trail project.";
  await composer.fill(message);
  await composer.press("Enter");
  await waitForPi("finished");
  const { live, entries } = await snapshot();
  assert.equal(live.model.id, "devstral-small");
  assert.equal(live.thinkingLevel, "high");
  assert.equal(entries.find((e) => e.message?.role === "assistant").message.model, "devstral-small");
  const [worker] = await containers();
  assert.equal(worker.state, "running");
  await settings();
  await open();
  assert.equal((await containers())[0].id, worker.id);
  assert.equal((await status()).driver, "shared");
  await settings();
  await call("containers:manage", { containerId: worker.id, action: "stop" });
  const activity = meta().lastUsedAt;
  await open();
  await checkStopped(worker.id);
  await settings();
  await call("containers:manage", { containerId: worker.id, action: "delete" });
  writeFileSync(join(dir, "workspace/sample-file.txt"), "Kept in the workspace.");
  await open();
  await page.locator(".session").getByText(message, { exact: false }).first().waitFor();
  await call("policy:setOverride", { sessionId, override: { tools: { write: "ask" } } });
  await call("container:setOverride", { sessionId, override: { idleStopMinutes: 45 } });
  for (const name of ["Files", "Access", "Permissions", "Container", "Metrics", "Conversation"]) {
    await page.locator(".s-tabs").getByRole("button", { name, exact: true }).click();
    if (name === "Files") {
      await page.locator(".file-row").filter({ hasText: "sample-file.txt" }).click();
      await page.locator(".files-preview .source-lines").filter({ hasText: "Kept in the workspace." }).waitFor();
    }
  }
  for (const [uiScale, theme] of [
    [1.4, "light"],
    [2, "dark"],
    [1, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(250);
    const overflow = await page
      .locator(".s-head,.s-head-sub,.s-head-actions,.s-tabs")
      .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
    assert.deepEqual(overflow, []);
    if (process.env.PICO_REVIEW_DIR) {
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(process.env.PICO_REVIEW_DIR, "browse-" + uiScale + ".png"), Buffer.from(png, "base64"));
    }
  }
  await choose("lan/qwen3-coder-30b");
  await choose("low");
  await settings();
  await open();
  await button("Side chat").click();
  const input = page.getByLabel("Side question", { exact: true });
  await input.waitFor();
  await checkStopped();
  assert.equal(meta().lastUsedAt, activity);
  console.log("Browsing a stopped or deleted session did not start a container or refresh work activity.");

  await input.fill("What is the current project?");
  await input.press("Enter");
  await page.locator(".side-answer").first().waitFor({ timeout: 60000 });
  const resumed = await snapshot();
  assert.equal(resumed.live.model.id, "qwen3-coder-30b");
  assert.equal(resumed.live.thinkingLevel, "low");
  assert.equal(resumed.entries.filter((e) => e.message?.role === "user").length, 1);
  const [replacement] = await containers();
  assert.notEqual(replacement.id, worker.id);
  assert.equal(replacement.state, "running");
  await button("Side chat").click();
  await call("session:stop", { sessionId });
  await settings();
  await open();
  await button("Side chat").click();
  await page.getByLabel("Side chat history").selectOption({ index: 1 });
  await page.locator(".side-answer").first().waitFor();
  await checkStopped(replacement.id);
  await button("Side chat").click();
  console.log("A side question recreated the container with the saved model. Side history stayed offline.");

  await page.keyboard.press("Control+j");
  await waitForPi("idle");
  await page.locator(".xterm-rows").waitFor();
  await call("session:stop", { sessionId });
  await settings();
  await open();
  await button("Start pi").waitFor();
  await checkStopped(replacement.id);
  await page.keyboard.press("Control+j");
  await composer.fill("!printf 'cold command works'");
  await composer.press("Enter");
  await waitForPi("idle");
  await page.getByText("cold command works", { exact: true }).first().waitFor();
  await call("session:stop", { sessionId });
  await settings();
  await page.locator(".settings-nav").getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByLabel("Start pi", { exact: true }).selectOption("on-open");
  await open();
  await waitForPi("idle");
  await call("session:stop", { sessionId });
  await checkStopped(replacement.id);
  console.log("Explicit Terminal, restored Terminal, opt-in startup and Stop passed.");
} finally {
  await test.cleanup(app);
}
