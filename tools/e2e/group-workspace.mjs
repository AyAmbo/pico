// Exercise the owner, the agent tools and the actual Podman mounts independently.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (k, v) => page.evaluate(([key, value]) => window.pico.invoke(key, value), [k, v]);
const profileId = "p1personal";
const profile = join(test.data, "profiles/personal");
const edit = (change) => call("pico:change", { profileId, change });
const group = async () => (await call("pico:get")).groups[0];
const status = async (id) => (await call("sessions:list")).find((s) => s.id === id);
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
const select = (id) =>
  page
    .locator('[data-session="' + id + '"]')
    .first()
    .click();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(12000);
async function wait(check, label) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await sleep(100);
  }
  throw Error(label);
}
const shell = (sessionId, command) => call("session:bash", { sessionId, command, requestId: "test", excludeFromContext: true });
function history(id) {
  const dir = join(profile, "sessions", id);
  const name = JSON.parse(readFileSync(join(dir, "session.json"), "utf8")).activeTranscript;
  return name ? readFileSync(join(dir, "pi", name), "utf8") : "";
}
async function prompt(sessionId, text) {
  const start = history(sessionId).length;
  await call("session:prompt", { sessionId, text });
  await wait(async () => (await status(sessionId)).status === "finished" && history(sessionId).slice(start).includes(text), text);
  return history(sessionId).slice(start);
}
async function shot(name) {
  if (!process.env.PICO_REVIEW_DIR) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(process.env.PICO_REVIEW_DIR, name + ".png"), Buffer.from(png, "base64"));
}
async function layout(name) {
  for (const [uiScale, theme] of [
    [1.8, "light"],
    [1, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(320);
    const bad = await page.evaluate(() =>
      [...document.querySelectorAll(".modal-body, .group-workspace, .group-members, .files, .files-top, .files-preview, .file-row, .group-head")]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
    );
    await shot(name + "-" + theme);
    assert.deepEqual(bad, []);
  }
}
try {
  await button("More new-session options").click();
  await page.getByText("New group…", { exact: true }).click();
  await page.getByLabel("Group name").fill("Release team");
  const toggle = page.getByRole("switch", { name: "Shared workspace", exact: true });
  assert.equal(await toggle.isChecked(), false);
  await toggle.click();
  assert.equal(await page.getByLabel("New members").inputValue(), "ro");
  await button("Create group").click();
  await wait(group, "create group");
  const { id } = await group();
  const file = join(profile, "shared", id, "team/handoff.md");
  await button("Browse shared files").click();
  const browser = page.locator(".group-files");
  await button("Folder", browser).click();
  await page.getByRole("textbox", { name: "New folder" }).fill("team");
  await button("Create").click();
  await browser.getByText("team", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await browser.waitFor({ state: "detached" });
  await page.locator(".sb-new .grow").filter({ hasText: "New session" }).waitFor({ timeout: 30000 });
  await button("New session in group").click();
  await wait(async () => (await group()).members.length === 1, "new member");
  const a = (await group()).members[0];
  await call("session:update", { sessionId: a, patch: { title: "Writer" } });
  const b = (await call("sessions:create", { title: "Reviewer" })).id;
  const other = (await call("sessions:create", { title: "Unrelated" })).id;
  await edit({ kind: "move", id, sessionId: b });
  assert.equal((await group()).workspace.access[a], "ro");
  await button("Group actions").click();
  await page.getByRole("menuitem", { name: "Shared workspace…" }).click();
  await page.getByLabel("Access for Writer").selectOption("rw");
  assert.equal(await page.getByLabel("Access for Reviewer").inputValue(), "ro");
  await layout("workspace");
  await button("Save").click();
  await wait(async () => (await group()).workspace.access[a] === "rw", "save member settings");
  assert.deepEqual(await call("containers:list"), []);
  const roots = (sessionId) => call("files:roots", { sessionId });
  const rootId = "shared-" + id;
  assert.equal((await roots(a))[1].mode, "rw");
  assert.equal((await roots(b))[1].mode, "ro");
  assert.equal((await roots(other)).length, 1);
  await assert.rejects(call("files:list", { sessionId: other, rootId, rel: "" }), /inactive file root/);
  await assert.rejects(call("files:mkdir", { sessionId: b, rootId, rel: "blocked" }), /read.only/i);
  await assert.rejects(call("files:roots", { groupId: id, profileId: "different" }), /no longer available/);
  console.log("The empty group browser, defaults and access settings worked without starting containers.");

  await call("session:start", { sessionId: a });
  assert.match(await prompt(a, "Group folder reminder"), /Shared folder announced/);
  await prompt(a, "Group write fixture");
  assert.equal(readFileSync(file, "utf8"), "Group handoff");
  assert.equal((await shell(a, "echo private > /workspace/private.txt")).exitCode, 0);
  await call("session:start", { sessionId: b });
  assert.match(await prompt(b, "Group read fixture"), /Group handoff/);
  assert.ok((await call("files:complete", { sessionId: b, prefix: "handoff" })).includes("/shared/team/handoff.md"));
  assert.match(await prompt(b, "Group write fixture"), /read-only in pico/);
  const read = await shell(b, "test ! -e /workspace/private.txt && cat /shared/team/handoff.md");
  assert.equal(read.exitCode, 0);
  assert.match(read.output, /Group handoff/);
  assert.notEqual((await shell(b, "echo blocked > /shared/team/handoff.md")).exitCode, 0);
  assert.equal(readFileSync(file, "utf8"), "Group handoff");
  console.log("Agent tools and Podman enforce member modes. /workspace stayed private.");

  await button("Browse shared files").click();
  await browser.getByText("team", { exact: true }).click();
  await browser.getByText("handoff.md", { exact: true }).click();
  await browser.getByText("Group handoff", { exact: true }).waitFor();
  await layout("browser");
  await button("Edit file", browser).click();
  await browser.getByLabel("File content").fill("Updated by owner");
  await button("Save file", browser).click();
  await wait(() => readFileSync(file, "utf8") === "Updated by owner", "owner edit");
  await page.keyboard.press("Escape");
  await browser.waitFor({ state: "detached" });
  await select(b);
  await button("Files").click();
  await button("Shared").click();
  await page.locator(".file-row").getByText("team").click();
  await page.locator(".file-row").getByText("handoff.md").click();
  await page.locator(".source-lines").getByText("Updated by owner").waitFor();
  assert.equal(await button("Edit file").count(), 0);
  assert.equal((await call("files:references", { profileId, sessionId: b, paths: ["/shared/team/handoff.md"] }))[0].root.id, rootId);
  await button("Access").click();
  const access = page.getByLabel("Group workspace access");
  await access.selectOption("off");
  await button("Cancel", page.getByRole("dialog")).click();
  assert.equal((await roots(b))[1].mode, "ro");
  await access.selectOption("off");
  await button("Apply changes").click();
  await wait(async () => (await roots(b)).length === 1 && (await status(b)).status === "idle", "remove while running");
  assert.equal((await shell(b, "test ! -e /shared/team/handoff.md")).exitCode, 0);
  assert.match(await prompt(b, "Group folder reminder"), /No group reminder/);
  console.log("The owner and member views agree. Revocation removed the live mount and reminder.");

  await call("session:prompt", { sessionId: b, text: "Wait for the agent message test" });
  await wait(async () => (await call("side:activity", { sessionId: b })).tools.length, "running command");
  const ws = (await group()).workspace;
  await edit({ kind: "group", id, patch: { workspace: { ...ws, notify: false, access: { ...ws.access, [b]: "ro" } } } });
  assert.equal((await status(b)).pendingMountChange, true);
  const policy = () => JSON.parse(readFileSync(join(profile, "sessions", b, "policy/policy.json"), "utf8"));
  assert.ok(!policy().paths.some((p) => p.path === "/shared"));
  writeFileSync(join(profile, "sessions", b, "workspace/release-tool"), "release");
  await wait(async () => {
    const updated = await status(b);
    return !updated.pendingMountChange && updated.driver === "shared" && updated.status === "finished";
  }, "apply after a completed turn");
  assert.equal(policy().paths.find((p) => p.path === "/shared").mode, "ro");
  assert.match((await shell(b, "cat /shared/team/handoff.md")).output, /Updated by owner/);
  assert.match(await prompt(b, "Group folder reminder"), /No group reminder/);
  console.log("The extra mount waited for the tool to finish. Reminders can be disabled independently.");

  await edit({ kind: "move", sessionId: a, id: null });
  assert.equal((await shell(a, "test ! -e /shared/team/handoff.md && cat /workspace/private.txt")).exitCode, 0);
  await call("session:stop", { sessionId: a });
  await call("session:stop", { sessionId: b });
  await edit({ kind: "move", sessionId: a, id });
  assert.equal((await roots(a))[1].mode, "ro");
  await edit({ kind: "group", id, patch: { workspace: { ...(await group()).workspace, enabled: false } } });
  assert.equal((await roots(a)).length, 1);
  assert.equal((await status(a)).status, "stopped");
  assert.equal((await call("files:read", { groupId: id, profileId, rootId, rel: "team/handoff.md" })).text, "Updated by owner");
  await edit({ kind: "remove", id });
  assert.ok(existsSync(file));
  await assert.rejects(call("files:roots", { groupId: id, profileId }), /no longer available/);
  assert.deepEqual(errors, []);
  console.log("Leaving the group revoked shell access. Disabling and ungrouping kept all files.");
} catch (error) {
  await shot("failure");
  console.error((await page.locator("body").innerText()).slice(-800));
  throw error;
} finally {
  await test.cleanup(app);
}
