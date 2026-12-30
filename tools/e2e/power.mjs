// Simulate suspend notifications inside an isolated app. Never suspend the test machine.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const wait = async (test, label, timeout = 20000) => {
  const end = Date.now() + timeout;
  do {
    if (await test()) return;
    await sleep(100);
  } while (Date.now() < end);
  throw Error(label);
};
const composer = page.locator(".composer textarea");
const send = async (text) => {
  await composer.fill(text);
  await composer.press("Enter");
};
const wake = () =>
  app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit("suspend");
    powerMonitor.emit("resume");
  });
const blocked = () =>
  app.evaluate(({ powerSaveBlocker }) => {
    // A fresh instance starts with no other requests.
    for (let id = 0; id < 32; id++) if (powerSaveBlocker.isStarted(id)) return true;
    return false;
  });
const released = () => wait(async () => !(await blocked()), "sleep request not released");
const shot = async (name) => {
  if (!process.env.PICO_POWER_SHOTS) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(process.env.PICO_POWER_SHOTS, name + ".png"), Buffer.from(png, "base64"));
};

page.setDefaultTimeout(18000);
try {
  assert.equal(await blocked(), false);
  // First-run image preparation can temporarily cover the sidebar footer.
  await button("Settings").waitFor();
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Sessions", exact: true }).click();
  const mode = page.getByLabel("Keep awake during turns");
  assert.equal(await mode.inputValue(), "ac");
  await mode.selectOption("always");
  await wait(() => read(join(data, "app.json")).keepAwake === "always", "setting not saved");
  for (const [uiScale, theme] of [
    [1, "dark"],
    [1.4, "light"],
    [2, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(250);
    await mode.scrollIntoViewIfNeeded();
    assert.equal(
      await page.evaluate(() =>
        [...document.querySelectorAll(".settings-layout,.page,.setting-row,.setting-row .label")].some((e) => e.scrollWidth > e.clientWidth + 1),
      ),
      false,
    );
    await shot("power-" + uiScale);
  }
  await call("app:setSettings", { uiScale: 1, sidebarCollapsed: false });
  const { id: sessionId } = await call("sessions:create", { title: "Laptop test" });
  const dir = join(data, "profiles/personal/sessions", sessionId);
  const bridge = () => read(join(dir, "state/bridge.json"));
  const status = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
  await page.locator(".s-item").filter({ hasText: "Laptop test" }).first().click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await wait(async () => (await status()).status === "idle", "startup", 50000);
  const original = bridge().driverId;
  assert.equal(await blocked(), false);
  await send("Count slowly");
  await page
    .getByText(/Counting slowly/)
    .first()
    .waitFor();
  await wait(blocked, "active turn did not request sleep prevention");
  await call("app:setSettings", { keepAwake: "off" });
  await released();
  await call("app:setSettings", { keepAwake: "always" });
  await wait(blocked, "mode change did not take effect");
  await composer.fill("unfinished draft");
  assert.equal(bridge().busy, true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  await wake();
  await wait(blocked, "sleep request lost on wake");
  // No renderer calls while hidden. Confirm completion on disk before showing the window.
  await wait(() => bridge().busy === false, "driver did not finish in the background", 30000);
  assert.equal(bridge().aborted, false);
  await released();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
  await wait(async () => (await status()).status === "finished", "view did not catch up");
  assert.equal(await composer.inputValue(), "unfinished draft");
  assert.equal(bridge().driverId, original);
  assert.equal(await button("Stop turn").count(), 0);
  console.log("The hidden session finished once. Its driver and draft survived simulated sleep.");

  await send("Simulate a stalled stream");
  await page.getByText("Waiting for more tokens", { exact: false }).first().waitFor();
  await wait(blocked, "no request during silent turn");
  await call("session:pause", { sessionId });
  await released();
  await wake();
  assert.equal((await status()).status, "paused");
  // The session flag alone cannot tell us whether Podman froze the worker.
  const [paused] = await call("containers:list");
  assert.equal(paused.session.id, sessionId);
  assert.equal(paused.state, "paused");
  await call("session:resume", { sessionId });
  await wait(blocked, "no request after unpausing");
  const [resumed] = await call("containers:list");
  assert.equal(resumed.id, paused.id);
  assert.equal(resumed.state, "running");
  await wake();
  await button("Keep waiting").waitFor({ timeout: 26000 });
  assert.equal((await status()).wakeIssue.kind, "quiet");
  await shot("wake");
  await button("Stop turn").click();
  await wait(async () => (await status()).status === "interrupted", "stalled turn did not stop");
  await released();
  await send("Answer again");
  await wait(async () => (await status()).status === "finished", "could not continue");
  await released();
  assert.equal(bridge().driverId, original);
  const file = join(dir, "pi", read(join(dir, "session.json")).activeTranscript);
  const entries = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(entries.filter((e) => e.message?.role === "user").length, 3);
  assert.match(readFileSync(join(data, "logs/pico.log"), "utf8"), /\[power\] System resumed/);
  console.log("Pause, wake, a stalled stream, explicit Stop and the next turn worked without replay or restarting pi.");
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-900));
  console.error(
    readFileSync(join(data, "logs/pico.log"), "utf8")
      .split("\n")
      .filter((x) => x.includes("[power]"))
      .slice(-8),
  );
  throw error;
} finally {
  await installation.cleanup(app);
}
