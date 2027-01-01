import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (k, v) => page.evaluate(([key, value]) => window.pico.invoke(key, value), [k, v]);
const profileId = "p1personal";
const edit = (change) => call("pico:change", { profileId, change });
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
const browser = page.locator(".group-files");
const close = async () => {
  await page.keyboard.press("Escape");
  await browser.waitFor({ state: "detached" });
};
const ungroup = async () => {
  await button("Group actions").click();
  await page.getByRole("menuitem", { name: "Ungroup sessions" }).click();
  await button("Apply changes").click();
};
page.setDefaultTimeout(10000);
try {
  const {
    groups: [{ id }],
  } = await edit({ kind: "create", name: "Draft check", workspace: { enabled: true, notify: false, defaultMode: "rw", access: {} } });
  const dir = join(test.data, "profiles/personal/shared", id);
  const file = join(dir, "guide.md");
  writeFileSync(file, "Open [target](target.txt), [absent](missing.txt) or [outside](/workspace/test.txt).");
  writeFileSync(join(dir, "target.txt"), "Test page");
  await button("Browse shared files").click();
  const open = () => browser.locator(".file-row").getByText("guide.md", { exact: true }).click();
  await open();
  await button("Markdown preview", browser).click();
  const links = browser.locator(".file-ref");
  await links
    .first()
    .waitFor({ timeout: 2500 })
    .catch(() => {});
  const labels = await links.allTextContents();
  if (labels.length) {
    await links.first().click();
    await browser.locator(".source-lines").getByText("Test page").waitFor();
    await open();
  }
  await button("Edit file", browser).click();
  await browser.getByLabel("File content").fill("Unsaved owner text");
  await browser.locator("select.unsaved-files").waitFor();
  await close();
  await ungroup();
  const dialog = page.getByRole("dialog", { name: "Unsaved shared file" });
  await dialog.waitFor({ timeout: 2500 }).catch(() => {});
  const prompted = await dialog.isVisible();
  if (prompted) {
    await button("Cancel", dialog).click();
    await button("Browse shared files").click();
    await browser.locator("select.unsaved-files").waitFor();
    await close();
    writeFileSync(file, "Changed externally");
    await ungroup();
    await button("Save file", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await sleep(250);
    assert.equal(readFileSync(file, "utf8"), "Changed externally");
    const copy = join(test.dir, "recovered.md");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, copy);
    // Keep an independent member draft. Losing its write access must prompt too.
    const { id: sessionId } = await call("sessions:create", { title: "Member" });
    await edit({ kind: "move", sessionId, id });
    await page
      .locator('[data-session="' + sessionId + '"]')
      .first()
      .click();
    await button("Files").click();
    await button("Shared").click();
    await page.locator(".file-row").getByText("target.txt").click();
    await button("Edit file").click();
    await page.getByLabel("File content").fill("Member text");
    await page.locator("select.unsaved-files").waitFor();
    await button("Access").click();
    await page.getByLabel("Group workspace access").selectOption("ro");
    await button("Save file", dialog).click();
    await page.waitForFunction(
      async () => (await window.pico.invoke("files:roots", { sessionId: (await window.pico.invoke("sessions:list"))[0].id }))[1].mode === "ro",
    );
    assert.equal(readFileSync(join(dir, "target.txt"), "utf8"), "Member text");
    await ungroup();
    await button("Save a copy", dialog).click();
    await button("Browse shared files").waitFor({ state: "detached" });
    assert.equal(readFileSync(copy, "utf8"), "Unsaved owner text");
    assert.equal(readFileSync(file, "utf8"), "Changed externally");
  }
  try {
    checkBehavior("group-links", labels, ["target"]);
  } finally {
    checkBehavior("group-drafts", prompted, true);
  }
} finally {
  await test.cleanup(app);
}
