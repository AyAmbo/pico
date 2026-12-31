// Open saved history after a restart. PICO_PREVIOUS_IMAGE also exercises an actual upgrade.
import { strict as assert } from "node:assert";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
let { app, page } = await launch(test, process.env.PICO_PREVIOUS_IMAGE || process.argv[2]);
const call = (k, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [k, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const errors = [];
try {
  const { id: sessionId } = await call("sessions:create", { title: "Saved project" });
  const dir = join(test.data, "profiles", "personal", "sessions", sessionId);
  const workspace = join(dir, "workspace");
  const shared = join(test.dir, "shared");
  mkdirSync(shared);
  writeFileSync(join(shared, "plan.md"), "Shared notes\nSecond line");
  await call("grants:add", { sessionId, hostPath: shared, mode: "ro" });
  const grant = (await call("files:roots", { sessionId })).find((r) => r.id !== "workspace");
  await app.close();

  mkdirSync(join(workspace, "test"), { recursive: true });
  mkdirSync(join(workspace, "shots", "inspect"), { recursive: true });
  copyFileSync(new URL("../../docs/screenshots/chat.png", import.meta.url), join(workspace, "shots", "inspect", "car-1.png"));
  writeFileSync(join(workspace, "test", "saved.js"), "First line\nOriginal line\nLast line");
  writeFileSync(join(workspace, "test", "guide.md"), "[Sibling](notes.md) and [Parent](../notes.md)");
  writeFileSync(join(shared, "guide.md"), "[Team notes](./notes.md) and [Unavailable](../notes.md)");
  writeFileSync(join(shared, "notes.md"), "Team copy");
  writeFileSync(join(workspace, "test", "notes.md"), "Nested copy");
  writeFileSync(join(workspace, "notes.md"), "Root copy");
  writeFileSync(join(workspace, "manual%20draft.md"), "Literal percent");
  writeFileSync(join(workspace, "manual draft.md"), "Space");
  const temporary = join(workspace, "old file.md");
  writeFileSync(temporary, "Temporary");
  const missing = ["/workspace/shots/inspect/car-*.png", "window.GAME", "0.45/0.45", "test/shot.js"];
  const text = [
    missing.map((s) => "`" + s + "`").join("  \n"),
    "See /workspace and `/workspace/test/`.",
    "Read `test/saved.js:2` or [the last line](/workspace/test/saved.js#L3).",
    "[Temporary file](old%20file.md) and [deleted](test/shot.js).",
    "![Car screenshot](/workspace/shots/inspect/car-1.png)",
    "[Shared folder](" + grant.agentPath + ") and [shared note](" + grant.agentPath + "/plan.md:2).",
    "Read [guide](test/guide.md) and [shared guide](" + grant.agentPath + "/guide.md).",
    "`manual%20draft.md` and [encoded](manual%20draft.md)",
    "/workspace/test/*.js and /workspace/test/*.md",
    "**Emphasis** and *normal italics*. **/workspace/test/saved.js** and */workspace/test/*.js*.",
    "A link to [documentation](https://example.org/).",
    "```\ntest/saved.js\n```",
  ].join("\n\n");
  const at = Date.now() - 86400000,
    timestamp = new Date(at).toISOString();
  const messages = [
    { type: "session", version: 3, id: sessionId, cwd: "/workspace", timestamp },
    { type: "message", id: "e1", parentId: null, timestamp, message: { role: "user", timestamp: at, content: "Review the project" } },
    {
      type: "message",
      id: "e2",
      parentId: "e1",
      timestamp,
      message: { role: "assistant", timestamp: at + 250, content: [{ type: "text", text }], stopReason: "stop" },
    },
  ];
  writeFileSync(join(dir, "pi", "history.jsonl"), messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
  ({ app, page } = await launch(test, process.argv[2]));
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.locator('[data-session="' + sessionId + '"] .s-open').click();
  await button("the last line").waitFor();
  const md = page.locator(".assistant .md").last();
  for (const name of [...missing, "deleted"]) {
    await md.getByText(name, { exact: true }).waitFor();
    assert.equal(await button(name).count(), 0, name);
  }
  assert.equal(await md.locator("pre .file-ref").count(), 0);
  // Capture the browser handoff in Electron without opening the test machine's browser.
  await app.evaluate(({ shell }) => {
    globalThis.openedLinks = [];
    shell.openExternal = async (url) => {
      globalThis.openedLinks.push(url);
    };
  });
  const opened = () => app.evaluate(() => globalThis.openedLinks);
  const link = md.getByRole("link", { name: "documentation" });
  const prompt = page.getByRole("dialog", { name: "Open external link?" });
  const address = prompt.locator(".external-link-url");
  const original = page.url();
  await link.click();
  await prompt.waitFor();
  assert.equal(await address.textContent(), "https://example.org/");
  assert.equal(await prompt.locator(":focus").innerText(), "Cancel");
  await page.keyboard.press("Enter");
  await prompt.waitFor({ state: "hidden" });
  assert.deepEqual(await opened(), []);

  await link.click();
  await prompt.waitFor();
  await call("app:openExternal", { url: "https://example.org/other" });
  assert.equal(await address.textContent(), "https://example.org/");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.copiedLink = value;
    };
  });
  await button("Copy link").click();
  await button("Copied").waitFor();
  assert.equal(await page.evaluate(() => window.copiedLink), "https://example.org/");
  assert.deepEqual(await opened(), []);
  await button("Open in browser").click();
  await prompt.waitFor({ state: "hidden" });
  assert.deepEqual(await opened(), ["https://example.org/"]);

  const longUrl = "http://127.0.0.1:8080/" + "a".repeat(3000);
  await page.evaluate((url) => void window.open(url), longUrl);
  await prompt.waitFor();
  assert.equal(await address.textContent(), longUrl);
  assert.ok(await address.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button("Cancel").click();
  await prompt.waitFor({ state: "hidden" });
  const patterns = md.getByText("/workspace/test/*.js and /workspace/test/*.md", { exact: true });
  await patterns.waitFor();
  assert.equal(await patterns.locator(".file-ref").count(), 0);
  assert.deepEqual(await md.locator("strong").allInnerTexts(), ["Emphasis", "/workspace/test/saved.js"]);
  assert.deepEqual(await md.locator("em").allInnerTexts(), ["normal italics", "/workspace/test/*.js"]);
  const line = page.locator("dialog .source-lines .current");
  for (const [label, expected] of [
    ["test/saved.js:2", "Original line"],
    ["the last line", "Last line"],
    ["shared note", "Second line"],
    ["manual%20draft.md", "Literal percent"],
    ["encoded", "Space"],
  ]) {
    await button(label).click();
    assert.equal(await line.innerText(), expected);
    await page.keyboard.press("Escape");
  }

  for (const [doc, label, expected] of [
    ["guide", "Sibling", "Nested copy"],
    ["guide", "Parent", "Root copy"],
    ["shared guide", "Team notes", "Team copy"],
  ]) {
    await button(doc).click();
    await button("Markdown preview").click();
    await button(label).waitFor();
    assert.equal(await button("Unavailable").count(), 0);
    await button(label).click();
    await line.filter({ hasText: expected }).waitFor();
    assert.equal(await line.innerText(), expected);
    await page.keyboard.press("Escape");
  }

  await button("Car screenshot").click();
  await page.waitForFunction(() => document.querySelector("dialog .file-image img")?.naturalWidth > 0);
  await button("Enlarge car-1.png").click();
  await button("Zoom in").click();
  await page.getByText("125% of fit").waitFor();
  await page.keyboard.press("Escape");
  await button("Open in Files").click();
  await page.locator(".files-preview .file-image img").waitFor();
  await button("Conversation").click();

  for (const [name, child] of [
    ["/workspace", "test"],
    ["/workspace/test/", "saved.js"],
    ["Shared folder", "plan.md"],
  ]) {
    await button(name).click();
    await page.locator(".files-list").getByText(child, { exact: true }).waitFor();
    assert.equal(await page.locator(".files-preview, dialog[open]").count(), 0);
    await button("Conversation").click();
  }

  await button("Temporary file").waitFor();
  rmSync(temporary);
  await button("Temporary file").click();
  await page.getByText("Path no longer available", { exact: true }).waitFor();
  assert.equal(await button("Temporary file").count(), 0);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.ok(!(await page.locator("body").innerText()).includes(test.dir));
  await call("grants:remove", { sessionId, grantId: grant.id });
  writeFileSync(join(workspace, "test", "shot.js"), "Recreated");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button("shared note").waitFor({ state: "detached" });
  await button("test/shot.js").click();
  assert.equal(await line.innerText(), "Recreated");
  await page.keyboard.press("Escape");
  assert.deepEqual(await call("containers:list"), []);
  // Electron cancels the navigation. Inspect the existing document directly
  // because locator actions can wait for a navigation that will never commit.
  await page.evaluate(() => location.assign("https://example.org/navigate"));
  await page.waitForFunction(() => document.querySelector("dialog[open] .external-link-url")?.textContent === "https://example.org/navigate");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  assert.equal(page.url(), original);
  assert.deepEqual(await opened(), ["https://example.org/"]);
  console.log("Web links waited for confirmation, including new windows and direct navigation.");
  assert.deepEqual(errors, []);
  console.log(
    "Saved chat skipped false links, opened cited lines, folders and a zoomable screenshot, and handled deletion, recreation and grant revocation without pi.",
  );
} catch (err) {
  console.error(
    (
      await page
        .locator("body")
        .innerText()
        .catch(() => "")
    ).slice(-700),
    errors,
  );
  throw err;
} finally {
  await test.cleanup(app);
}
