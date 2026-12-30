// Read and edit an offline project, customize the UI and manage drafts without waking pi.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { launch, testInstallation, prepareDataDir, sleep } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (k, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [k, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(7500);
async function shot(name) {
  if (process.env.PICO_REVIEW_DIR) {
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(process.env.PICO_REVIEW_DIR, name + ".png"), Buffer.from(png, "base64"));
  }
}
try {
  const { id: sessionId } = await call("sessions:create", { title: "Review a workspace" });
  const { id: other } = await call("sessions:create", { title: "Second session" });
  const dir = join(test.data, "profiles/personal/sessions", sessionId);
  const source = join(dir, "workspace", "notes.md");
  writeFileSync(source, "# Release plan\nDraft\nCheck this line\nFinal\n");
  const ts = Date.now() - 4000;
  const history = [{ type: "session", version: 3, id: sessionId, cwd: "/workspace", timestamp: new Date(ts).toISOString() }];
  const msg = (role, content, extra = {}) => {
    const t = ts + history.length;
    history.push({
      id: "e" + history.length,
      parentId: history.length === 1 ? null : history.at(-1).id,
      type: "message",
      timestamp: new Date(t).toISOString(),
      message: { timestamp: t, role, content, ...extra },
    });
  };
  msg("user", "Where should we start?");
  msg("assistant", [{ type: "toolCall", name: "write", id: "draft", arguments: { path: "notes.md", content: "Draft" } }], { stopReason: "toolUse" });
  msg("toolResult", [{ type: "text", text: "Saved" }], { toolName: "write", toolCallId: "draft", isError: false });
  msg("assistant", [{ type: "text", text: "Read [the plan](/workspace/notes.md:3) before the next release." }], { stopReason: "stop" });
  writeFileSync(join(dir, "pi", "history.jsonl"), history.map((x) => JSON.stringify(x)).join("\n") + "\n");
  const open = () => page.locator('[data-session="' + sessionId + '"] .s-open').click();
  await open();
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("Keep this draft");
  await page.getByText("Reported edits", { exact: false }).first().waitFor();
  await button("the plan").click();
  const line = page.locator(".source-lines .current");
  assert.equal(await line.innerText(), "Check this line");
  await sleep(250);
  await shot("review");
  await button("Open in Files").click();
  await page.locator(".files-preview").waitFor();
  assert.equal(await line.innerText(), "Check this line");
  await button("Markdown preview").click();
  await page.getByRole("heading", { name: "Release plan" }).waitFor();
  await button("Source").click();
  await button("Edit file").click();
  const editor = page.getByLabel("File content");
  await editor.waitFor();
  assert.ok(
    await editor.evaluate((el) => el.clientHeight > 80 && el.value.slice(el.selectionStart).startsWith("Check this line")),
    "Editor opens at the linked line with room to type",
  );
  await editor.fill("My edit");
  writeFileSync(source, "Agent edit");
  await button("Save file").click();
  await page.locator(".reader [role=alert]").filter({ hasText: "File changed" }).waitFor();
  assert.equal(readFileSync(source, "utf8"), "Agent edit");
  const exportPath = join(test.dir, "review-copy.md");
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog;
    let count = 0;
    dialog.showSaveDialog = async () => {
      if (++count === 2) dialog.showSaveDialog = original;
      return { canceled: false, filePath };
    };
  }, exportPath);
  for (const [action, expected] of [
    ["Save draft as…", "My edit"],
    ["Download disk copy…", "Agent edit"],
  ]) {
    await button(action).click();
    for (let i = 0; i < 80; i++) {
      if (existsSync(exportPath) && readFileSync(exportPath, "utf8") === expected) break;
      await sleep(50);
    }
    assert.equal(readFileSync(exportPath, "utf8"), expected);
  }
  await button("Discard and reload").click();
  await page.locator("dialog").getByRole("button", { name: "Discard edits", exact: true }).click();
  await page.getByText("Agent edit", { exact: true }).first().waitFor();
  await button("Edit file").click();
  await page.getByLabel("File content").fill("Saved");
  await button("Save file").click();
  await page.locator(".source-lines").filter({ hasText: "Saved" }).waitFor();
  assert.equal(readFileSync(source, "utf8"), "Saved");
  await page
    .locator(".source-lines")
    .getByText("Saved", { exact: true })
    .evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild, 0);
      range.setEnd(el.firstChild, 5);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  await button("Quote to draft").click();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value.includes("Keep this draft\n> [/workspace/notes.md:1-1]\n> Saved"));
  await input.fill("Keep this draft");
  const answer = page.locator(".assistant .md p").last();
  await answer.evaluate((el) => window.getSelection().selectAllChildren(el));
  await button("Quote to draft").click();
  await page.waitForFunction(() => document.querySelector(".composer textarea").value.includes("Keep this draft\n> [Assistant]"));
  await call("app:setSettings", { persistStashes: true });
  await button("Draft and attachments").click();
  await button("Stash draft").click();
  await button("Restore").waitFor();
  assert.ok(existsSync(join(dir, "draft-stashes.json")));
  await page.getByLabel("Draft preview").fill("Next idea");
  await button("Restore").click();
  await page.waitForFunction(() => document.querySelector(".composer textarea").value.startsWith("Next idea\n\nKeep this draft"));
  await page.keyboard.press("Escape");
  await call("app:setSettings", { persistStashes: false });
  await input.focus();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "password=" + "x".repeat(12));
    document.querySelector(".composer textarea").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
  });
  await page.getByLabel("Paste preview").waitFor();
  await button("Cancel").click();
  assert.ok(!(await input.inputValue()).includes("password="));
  await page.getByLabel("Filter sessions").selectOption("waiting");
  await page.getByText("No matching sessions").waitFor();
  await button("Clear session filter").click();
  await button("Select").click();
  await page.getByRole("checkbox", { name: "Review a workspace" }).check();
  await page.getByRole("checkbox", { name: "Second session" }).check();
  const group = await call("pico:change", { profileId: "p1personal", change: { kind: "create", name: "Reviews" } });
  await page.getByLabel("Move selected sessions").selectOption(group.groups[0].id);
  await page.waitForFunction(async () => (await window.pico.invoke("pico:get")).groups[0].members.length === 2);
  assert.deepEqual(new Set((await call("pico:get")).groups[0].members), new Set([sessionId, other]));
  const shared = join(test.dir, "shared.txt");
  writeFileSync(shared, "Folder consent check.");
  await call("grants:add", { sessionId, hostPath: shared, mode: "ro" });
  const grant = (await call("files:roots", { sessionId })).find((x) => x.id !== "workspace");
  const duplicate = async (share) => {
    await page.locator('[data-session="' + sessionId + '"] .s-open').click({ button: "right" });
    await page.getByRole("menuitem", { name: "New session like this…" }).click();
    const checkbox = page.getByRole("checkbox", { name: /shared.txt/ });
    assert.equal(await checkbox.isChecked(), false);
    if (share) await checkbox.check();
    const before = (await call("sessions:list")).map((x) => x.id);
    await button("Create session").click();
    if (share) await button("Share folders").click();
    await page.waitForFunction(async (ids) => (await window.pico.invoke("sessions:list")).length > ids.length, before);
    const copy = (await call("sessions:list")).find((x) => !before.includes(x.id));
    assert.equal(copy.driver, "none");
    assert.equal(copy.activeTranscript, undefined);
    assert.ok(!existsSync(join(test.data, "profiles/personal/sessions", copy.id, "workspace", "notes.md")));
    const roots = await call("files:roots", { sessionId: copy.id });
    assert.equal(roots.length, share ? 2 : 1);
    if (share) {
      assert.equal(roots[1].mode, "ro");
      assert.notEqual(roots[1].id, grant.id);
    }
  };
  await duplicate(false);
  await duplicate(true);
  await call("grants:remove", { sessionId, grantId: grant.id });
  await assert.rejects(call("files:read", { sessionId, rootId: grant.id, rel: "" }), /inactive file root/);
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("Search commands").fill("Choose theme");
  await page.keyboard.press("Enter");
  await button("Harbor dark").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await button("Create theme").click();
  await page.getByLabel("Theme name").fill("Studio");
  await button("Save theme").click();
  await button("Studio dark").waitFor();
  await shot("appearance");
  const exported = join(test.dir, "colors.json");
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ filePath: f, canceled: false });
  }, exported);
  await button("Export JSON").click();
  await button("Save JSON file").click();
  for (let i = 0; i < 30 && !existsSync(exported); i++) await sleep(50);
  assert.equal(JSON.parse(readFileSync(exported, "utf8")).name, "Studio");
  await page.locator(".theme-upload").setInputFiles(exported);
  await page.getByLabel("Theme name").waitFor();
  assert.equal(await page.getByLabel("Theme name").inputValue(), "Studio copy");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("Search commands").fill("Keyboard shortcuts");
  await page.keyboard.press("Enter");
  await button("Change shortcut for Search sessions").click();
  await page.keyboard.press("Control+Shift+K");
  await page.keyboard.press("Control+Shift+K");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search sessions");
  await page.keyboard.press("Control+,");
  await sleep(250);
  for (const theme of ["light", "dark"]) {
    for (const uiScale of [1, 1.4, 2]) {
      await call("app:setSettings", { uiScale, theme });
      await sleep(250);
      await shot("custom-" + theme + "-" + uiScale);
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll(".theme-grid,.theme-card,.themes,.settings-nav")]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className),
      );
      assert.deepEqual(overflow, []);
    }
  }
  assert.equal((await call("app:state")).settings.appearance.dark, "Studio");
  assert.deepEqual(await call("containers:list"), []);
  assert.deepEqual(errors, []);
  console.log("File links, edits, conflict handling, quotes, stashes, filters, groups, theme gallery and shortcuts from 100% to 200% zoom passed without pi.");
} catch (error) {
  await shot("review-failed");
  console.error((await page.locator("body").innerText()).slice(-520), errors);
  throw error;
} finally {
  await test.cleanup(app);
}
