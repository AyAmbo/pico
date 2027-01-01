// Real pi, isolated model service and worker. Only the HTTP provider is simulated.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const profile = join(test.data, "profiles/personal");
const settings = join(profile, "agent/settings.json");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
// Transient provider retries are separate from overflow recovery.
writeFileSync(settings, JSON.stringify({ ...json(settings), retry: { enabled: false } }));
const { app, page } = await launch(test, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
page.setDefaultTimeout(15000);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Context limits" });
  const dir = join(profile, "sessions", sessionId);
  const status = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
  const history = () => {
    const file = join(dir, "pi", json(join(dir, "session.json")).activeTranscript);
    if (!existsSync(file)) return [];
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /PRIVATE_PROVIDER_DETAILS/);
    return text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  const live = async () => (await call("session:open", { sessionId })).live;
  const wait = async (test, label) => {
    for (let i = 0; i < 450; i++) {
      if (await test()) return;
      await sleep(100);
    }
    throw Error(label + " " + JSON.stringify(await status()));
  };
  const prompt = async (mode) => {
    const text = "Compaction fixture " + mode;
    const start = json(join(dir, "session.json")).activeTranscript ? history().length : 0;
    await call("session:prompt", { sessionId, text });
    await wait(
      async () =>
        (await status()).status === "finished" &&
        history()
          .slice(start)
          .some((e) => e.message?.role === "user" && JSON.stringify(e.message.content).includes(text)),
      mode,
    );
    return history()
      .filter((e) => e.message?.role === "assistant")
      .at(-1).message;
  };
  const summaries = () => history().filter((e) => e.type === "compaction");
  const withCompactionIcon = async (action) => {
    const [result] = await Promise.all([
      action(),
      page.waitForFunction((id) => {
        const row = `[data-session="${id}"]`;
        const working = (root) => document.querySelector(root + ' .si-running[aria-label="Compacting"]');
        return (
          working(".s-head") &&
          working(row) &&
          working(".group-label[aria-expanded=false]") &&
          document.querySelector(".s-head .status-text")?.textContent === "Compacting" &&
          document.querySelector(row + " .s-live")?.textContent === "Compacting" &&
          !!document.querySelector('.s-head [aria-label="Stop agent"]:enabled')
        );
      }, sessionId),
    ]);
    await page.locator(".s-head .si-finished").waitFor();
    return result;
  };
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Sessions", exact: true }).click();
  const card = page.locator(".compaction-settings");
  const toggle = card.getByRole("switch", { name: "Automatic compaction" });
  const save = card.getByRole("button", { name: "Save compaction settings" });
  const reserve = card.getByRole("spinbutton", { name: "Reserved tokens" });
  const keep = card.getByRole("spinbutton", { name: "Recent tokens to keep" });
  assert.equal(await toggle.isChecked(), true);
  await card.locator("summary").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert.ok(await reserve.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Tab");
  assert.ok(await keep.evaluate((el) => document.activeElement === el));
  assert.equal(await reserve.inputValue(), "16384");
  assert.equal(await keep.inputValue(), "20000");
  await toggle.click();
  await reserve.fill("-1");
  assert.equal(await save.isDisabled(), true);
  await reserve.fill("32768");
  await keep.fill("24");
  // Simulate pi holding the profile lock while saving another preference.
  const beforeHostWrite = json(settings);
  mkdirSync(settings + ".lock");
  try {
    await save.click();
    await sleep(250);
    writeFileSync(settings, JSON.stringify({ ...beforeHostWrite, defaultThinkingLevel: "low" }));
  } finally {
    rmdirSync(settings + ".lock");
  }
  await save.waitFor({ state: "hidden" });
  checkBehavior(
    "compaction-lock",
    [json(settings).defaultThinkingLevel, json(settings).compaction],
    ["low", { enabled: false, reserveTokens: 32768, keepRecentTokens: 24 }],
  );
  assert.deepEqual(await call("containers:list"), []);
  // Older host preparations could link to a transient profile lock directory.
  const host = join(profile, ".host-agent");
  mkdirSync(host, { recursive: true });
  const alias = join(host, "settings.json");
  if (!lstatSync(alias, { throwIfNoEntry: false })) symlinkSync("../agent/settings.json", alias);
  symlinkSync("../agent/settings.json.lock", alias + ".lock");
  const persist = () => call("profiles:setCompaction", { profileId: "p1personal", settings: json(settings).compaction });
  const lockRecovered = await persist().then(
    () => true,
    () => false,
  );
  checkBehavior("compaction-stale-lock", [lockRecovered, !!lstatSync(alias + ".lock", { throwIfNoEntry: false })], [true, false]);
  assert.deepEqual(await persist(), { deferred: 0 });

  await call("session:start", { sessionId });
  await wait(async () => (await status()).status === "idle", "start");
  assert.equal((await live()).autoCompactionEnabled, false);
  await prompt("threshold");
  assert.equal(summaries().length, 0);
  await prompt("seed");
  const driver = () => json(join(dir, "state/bridge.json")).driverId;
  const before = driver();
  await page.locator('[data-session="' + sessionId + '"] .s-open').click();
  await page.getByRole("button", { name: /Context usage and compaction settings/ }).click();
  const modal = page.getByRole("dialog", { name: "Context usage" });
  await modal.getByText(/off in this session/).waitFor();
  assert.equal(await reserve.inputValue(), "32768");
  assert.equal(await keep.inputValue(), "24");
  await card.getByRole("button", { name: "Restore compaction defaults" }).click();
  assert.equal(await keep.inputValue(), "20000");
  await card.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await toggle.isChecked(), false);
  await toggle.click();
  for (const [uiScale, theme] of [
    [2, "light"],
    [1, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(250);
    await save.scrollIntoViewIfNeeded();
    assert.deepEqual(
      await modal
        .locator(".modal-body,.card,.setting-row,.settings-actions")
        .evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)),
      [],
    );
    if (process.env.PICO_COMPACTION_SHOTS) {
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(process.env.PICO_COMPACTION_SHOTS, theme + ".png"), Buffer.from(png, "base64"));
    }
  }
  await save.click();
  await modal.waitFor({ state: "hidden" });
  assert.equal((await live()).autoCompactionEnabled, true);
  assert.equal(driver(), before);
  await call("session:setThinking", { sessionId, level: "high" });

  const group = await call("pico:change", { profileId: "p1personal", change: { kind: "create", name: "Summaries", sessionId } });
  await call("pico:change", { profileId: "p1personal", change: { kind: "group", id: group.groups[0].id, patch: { collapsed: true } } });
  await page.locator('.group-label[aria-expanded="false"]').waitFor();
  const recovered = await withCompactionIcon(() => prompt("overflow"));
  assert.equal(recovered.stopReason, "stop", recovered.errorMessage);
  assert.match(JSON.stringify(recovered.content), /Recovered after compaction/);
  assert.equal(summaries().length, 1);
  await page.getByText("Recovered after compaction", { exact: true }).first().waitFor();
  assert.match(summaries()[0].summary, /Pico fixture summary/);
  assert.equal(history().filter((e) => e.type === "context_edit").length, 1);
  const display = page.getByLabel("Conversation display");
  const continuation = page.locator('[data-row="fold-' + summaries()[0].id + '"] .turn-fold');
  await continuation.waitFor();
  assert.match(await continuation.innerText(), /1 tool call/);
  assert.equal(await page.locator(".tool-card").count(), 0);
  await display.selectOption("detailed");
  await page.locator(".tool-card").getByText("echo resumed").waitFor();
  await display.selectOption("compact");
  await page.getByText("Load earlier messages").click();
  await continuation.waitFor();
  assert.equal(await continuation.getAttribute("aria-expanded"), "false");
  await display.selectOption("standard");
  console.log("Work after recovery folds independently of older history.");

  // 100k is below pi's default threshold on a 131072-token model, above the configured one.
  await prompt("seed");
  await withCompactionIcon(() => prompt("threshold"));
  assert.equal(summaries().length, 2);
  assert.equal(history().filter((e) => JSON.stringify(e.message?.content ?? "").includes("Threshold answer")).length, 2);
  const throttled = await prompt("throttle");
  assert.match(throttled.errorMessage, /rate limit/i);
  assert.equal(summaries().length, 2);
  await prompt("seed");
  const errors = () => history().filter((e) => e.message?.errorMessage?.includes("context window")).length;
  const prior = errors();
  const failed = await prompt("persistent");
  assert.match(failed.errorMessage, /context window/i);
  assert.equal(summaries().length, 3);
  assert.equal(errors() - prior, 2, "one failed request and one failed retry");
  await call("session:pause", { sessionId });
  const disabled = { enabled: false, reserveTokens: 32768, keepRecentTokens: 24 };
  const update = await call("profiles:setCompaction", { profileId: "p1personal", settings: disabled });
  assert.equal(update.deferred, 1);
  assert.equal((await status()).status, "paused");
  await call("session:resume", { sessionId });
  await call("session:stop", { sessionId });
  await call("session:start", { sessionId });
  await wait(async () => (await status()).driver === "shared" && (await status()).status !== "starting", "restart");
  assert.deepEqual(json(join(dir, ".agent-view/settings.json")).compaction, disabled);
  assert.equal((await live()).autoCompactionEnabled, false);
  await prompt("seed");
  const beforeDisabled = errors();
  await prompt("persistent");
  assert.equal(errors() - beforeDisabled, 1, "automatic replay is off");
  assert.equal(summaries().length, 3);
  await prompt("seed");
  await withCompactionIcon(() => call("session:compact", { sessionId }));
  assert.equal(summaries().length, 4, "manual compaction remains available");
  await call("session:stop", { sessionId });
  console.log("Compaction controls, threshold, recovery, rate limit, bounded retry and redaction passed");
} finally {
  await test.cleanup(app);
}
