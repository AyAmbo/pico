// Advance only this disposable app's activity clock. The host clock stays unchanged.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL, extraProfiles: ["Work"] });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
const toggle = (name) => page.getByRole("switch", { name, exact: true });
const archive = toggle("Archive inactive sessions");
const remove = toggle("Delete stopped containers");
const hours = page.getByRole("spinbutton", { name: /hours/ });
const days = page.getByRole("spinbutton", { name: /days/ });
const save = button("Save cleanup settings");
page.setDefaultTimeout(15000);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Keep my work" });
  await call("session:start", { sessionId });
  const workspace = join(installation.data, "profiles/personal/sessions", sessionId, "workspace", "keep.txt");
  writeFileSync(workspace, "sample project");
  await call("session:stop", { sessionId });
  const [before] = await call("containers:list");
  assert.equal(before.state, "exited");
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Sessions", exact: true }).click();
  assert.equal(await hours.inputValue(), "42");
  assert.equal(await days.inputValue(), "14");
  assert.equal(await archive.isChecked(), false);
  assert.equal(await remove.isChecked(), false);
  await archive.click();
  await remove.click();
  await hours.fill("0");
  assert.equal(await save.isDisabled(), true);
  await hours.fill("48");
  await days.fill("7");
  for (const [uiScale, theme] of [
    [1, "dark"],
    [1.4, "light"],
    [2, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(250);
    await save.evaluate((el) => el.scrollIntoView({ block: "end" }));
    await sleep(100);
    const overflow = await page
      .locator(".page,.card,.setting-row,.cleanup-rule,.settings-actions")
      .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
    assert.deepEqual(overflow, []);
    if (process.env.PICO_CLEANUP_SHOTS) {
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(process.env.PICO_CLEANUP_SHOTS, "cleanup-" + uiScale + ".png"), Buffer.from(png, "base64"));
    }
  }
  await call("app:setSettings", { uiScale: 1, sidebarCollapsed: false });
  await save.click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual((await call("app:state")).settings.cleanupByProfile, {});
  await app.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 8 * 86400000;
  });
  await save.click();
  await button("Enable automatic deletion").click();
  await save.waitFor({ state: "detached" });
  const settings = (await call("app:state")).settings.cleanupByProfile;
  assert.deepEqual(settings, { p1personal: { autoArchive: true, archiveHours: 48, autoDelete: true, deleteDays: 7 } });
  for (let i = 0; i < 50 && (await call("containers:list")).length; i++) await sleep(150);
  assert.deepEqual(await call("containers:list"), []);
  assert.equal((await call("sessions:list"))[0].archived, true);
  await days.fill("1");
  await save.click();
  await button("Shorten deletion interval").waitFor();
  await page.keyboard.press("Escape");
  await button("Cancel").click();
  assert.equal(await days.inputValue(), "7");
  await call("profiles:activate", { id: "p2work" });
  assert.equal(await remove.isChecked(), false);
  assert.equal(await days.inputValue(), "14");
  await call("profiles:activate", { id: "p1personal" });
  assert.equal(await remove.isChecked(), true);
  await call("session:update", { sessionId, patch: { archived: false } });
  await call("session:start", { sessionId });
  const [after] = await call("containers:list");
  assert.notEqual(after.id, before.id);
  assert.equal(after.state, "running");
  assert.equal(readFileSync(workspace, "utf8"), "sample project");
  console.log("Opt-in, confirmation, profile settings, cleanup, unarchive and workspace recovery passed.");
} finally {
  await installation.cleanup(app);
}
