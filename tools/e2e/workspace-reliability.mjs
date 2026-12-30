// Exercise a saved project's real editor, previews and composer without starting pi.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (k, v) => page.evaluate(([key, payload]) => window.pico.invoke(key, payload), [k, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const select = (name) => page.locator(".files-list").getByText(name, { exact: true }).click();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(10000);
try {
  const { id } = await call("sessions:create", { title: "Shared draft" });
  const other = await call("sessions:create", { title: "Other" });
  const visit = (sid) => page.locator('[data-session="' + sid + '"] .s-open').click();
  const dir = join(test.data, "profiles/personal/sessions", id, "workspace");
  const file = join(dir, "draft.md");
  const original = "Top\nOld\r\nLast\n";
  writeFileSync(file, original);
  chmodSync(file, 0o664);
  writeFileSync(join(dir, "long.md"), Array.from({ length: 624 }, (_, i) => "Project record " + (i + 1)).join("\n"));
  const png = join(dir, "incoming.png");
  writeFileSync(png, Buffer.from("89504e470d0a1a0a00000000", "hex"));
  const git = (...args) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "demo");
  git("add", "draft.md");
  await visit(id);
  await button("Files").click();
  await select("draft.md");
  await button("Edit file").click();
  const editor = page.getByLabel("File content");
  const draft = "Top\nNew\nLast\n";
  await editor.fill(draft);
  for (const leave of [
    () => select("long.md"),
    () => button("Close").click(),
    async () => {
      await button("Conversation").click();
      await button("Files").click();
    },
    async () => {
      await visit(other.id);
      await page.locator(".composer textarea").waitFor();
      await visit(id);
    },
  ]) {
    await leave();
    await select("draft.md");
    assert.equal(await editor.inputValue(), draft);
    assert.equal(readFileSync(file, "utf8"), original);
  }
  await button("Save file").click();
  const count = page.locator(".checkout summary");
  await count.filter({ hasText: "1 difference" }).waitFor();
  assert.equal(readFileSync(file, "utf8"), original.replace("Old", "New"));
  assert.equal(statSync(file).mode & 0o777, 0o664);

  writeFileSync(file, "Changed");
  await button("Refresh").click();
  const lines = page.locator(".source-lines");
  await lines.getByText("Changed", { exact: true }).waitFor();
  writeFileSync(file, "Changed again");
  await select("draft.md");
  await lines.getByText("Changed again", { exact: true }).waitFor();
  await button("Edit file").click();
  await editor.fill("Keep me");
  await button("Close").click();
  writeFileSync(file, "Edited elsewhere");
  await page.getByLabel("Unsaved files").selectOption("0");
  await page.getByRole("alert").filter({ hasText: "File changed" }).waitFor();
  assert.equal(await editor.inputValue(), "Keep me");
  assert.ok(await button("Save file").isDisabled());
  await button("Discard and reload").click();
  await page.locator("dialog").getByRole("button", { name: "Discard edits", exact: true }).click();
  await lines.getByText("Edited elsewhere", { exact: true }).waitFor();
  await button("Delete draft.md").click();
  await page.locator("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.locator(".files-preview").waitFor({ state: "detached" });
  assert.ok(!existsSync(file));

  await select("incoming.png");
  await button("Retry preview").waitFor();
  copyFileSync("docs/screenshots/chat.png", png);
  await button("Retry preview").click();
  await page.waitForFunction(() => document.querySelector(".file-image img")?.naturalWidth > 0);
  await select("long.md");
  const search = page.getByLabel("Search file");
  await search.fill("Project record 415");
  const visibleLine = async () =>
    page.waitForFunction(() => {
      const row = document.querySelector('[data-line="415"].current');
      if (!row) return false;
      const rect = row.getBoundingClientRect();
      const box = row.parentElement.getBoundingClientRect();
      return rect.top >= box.top && rect.bottom <= box.bottom && row.contains(document.elementFromPoint(rect.left + 10, rect.top + rect.height / 2));
    });
  await visibleLine();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await call("app:setSettings", { uiScale: 2 });
  await page.waitForFunction(() => innerWidth <= 725);
  await visibleLine();
  await call("app:setSettings", { uiScale: 1 });
  await page.waitForFunction(() => innerWidth > 1000);
  const quote = async (line) => {
    await page.locator('[data-line="' + line + '"]').evaluate((el) => {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el.firstChild);
      sel.removeAllRanges();
      sel.addRange(range);
      if (sel.isCollapsed) throw Error("Expected a text selection");
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await button("Quote to draft").waitFor();
  };
  await quote(415);
  await search.fill("Project record 416");
  assert.equal(await button("Quote to draft").count(), 0);
  await quote(416);
  await button("Quote to draft").click();
  await button("Files").click();
  await select("long.md");
  await quote(1);
  await button("Quote to draft").click();
  await button("Draft and attachments").click();
  assert.equal(await button("Remove").count(), 2);
  await button("Remove").last().click();
  const text = await page.getByLabel("Draft preview").inputValue();
  assert.ok(text.includes("Project record 416") && !text.includes("Project record 1"));
  await page.keyboard.press("Escape");

  const attach = page.locator(".composer input[type=file]");
  const image = { name: "view.png", mimeType: "image/png", buffer: readFileSync(png) };
  await attach.setInputFiles(Array.from({ length: 11 }, () => image));
  await page.getByText("Skipped 1 of 11.", { exact: false }).waitFor();
  assert.equal(await page.locator(".composer .attachment").count(), 10);
  await attach.setInputFiles(image);
  await page.getByText("Skipped 1 of 1. ", { exact: false }).last().waitFor();
  assert.equal(await page.locator(".composer .attachment").count(), 10);
  assert.deepEqual(await call("containers:list"), []);
  assert.deepEqual(errors, []);
  console.log("Edits, refresh, Git, image retry, zoom, quotes and attachment limits passed while pi stayed stopped.");
} finally {
  await test.cleanup(app);
}
