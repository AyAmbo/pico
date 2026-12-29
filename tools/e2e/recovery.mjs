// Exercise a closed-app backup, file-manager transfer, built-in import and a
// new machine's approval boundary. Use only disposable data and fake Podman.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "./harness.mjs";

const source = testInstallation(),
  target = testInstallation();
const sourceProfile = join(source.data, "profiles", "personal");
const backup = join(source.dir, "backup");
const offline = join(target.dir, "unreachable");
const errors = [];
let app, page;
async function open(installation) {
  installation.env.PICO_PODMAN = join(installation.dir, "podman-test");
  writeFileSync(
    installation.env.PICO_PODMAN,
    `#!/bin/sh
case "$1" in
  info) echo '{"version":{"Version":"5.4.0"},"host":{"security":{"rootless":true}}}' ;;
  ps) if test -f "$(dirname "$0")/unreachable"; then echo 'Inventory unavailable' >&2; exit 1; fi; echo '[]' ;;
  image) exit 0 ;;
  run) echo 'Provider  Model' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  ({ app, page } = await launch(installation, process.argv[2]));
  page.on("pageerror", (err) => errors.push(err.message));
  page.setDefaultTimeout(10000);
}
const call = (channel, params) => page.evaluate(([k, p]) => window.pico.invoke(k, p), [channel, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
try {
  prepareDataDir(source.data, { mockUrl: "http://example.invalid/v1", profileName: "Project" });
  await open(source);
  const stamp = new Date().toISOString();
  const path = join(source.dir, "sample.jsonl");
  writeFileSync(
    path,
    [
      { type: "session", version: 3, id: "sample", timestamp: stamp, cwd: "/workspace" },
      {
        type: "message",
        timestamp: stamp,
        id: "example",
        parentId: null,
        message: { role: "user", timestamp: Date.now(), content: [{ type: "text", text: "Remember this example" }] },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n"),
  );
  const { id: sessionId } = await call("sessions:import", { path });
  const project = join(source.dir, "linked");
  mkdirSync(project);
  const grant = await call("grants:add", { sessionId, hostPath: project, mode: "ro" });
  assert.equal(grant.effective.grants[0].active, true);
  await call("app:setSettings", { allowHostSessions: true });
  const host = await call("sessions:create", { runtime: "host", title: "Host example" });
  assert.equal(host.hostApproved, true);
  const files = ["workspace/plan.md", "attachments/example.png", "workspace/.notes"];
  const file = (profile, name) => join(profile, "sessions", sessionId, name);
  for (const name of files) writeFileSync(file(sourceProfile, name), "sample-" + name);
  await app.close();
  app = undefined;
  const copy = { recursive: true, verbatimSymlinks: true };
  cpSync(sourceProfile, backup, copy);
  writeFileSync(file(sourceProfile, files[0]), "after backup");
  const restored = join(target.data, "profiles", "restored");
  cpSync(backup, restored, copy);
  writeFileSync(offline, "");
  await open(target);
  const unknown = page.locator(".container-warning");
  await unknown.waitFor();
  const list = () => call("sessions:list");
  const state = async () => (await list()).find((s) => s.id === sessionId);
  assert.equal((await state()).status, "unknown");
  assert.equal((await list()).find((s) => s.id === host.id).status, "stopped");
  await assert.rejects(call("session:start", { sessionId }), /status unknown/);
  await unknown.getByRole("button", { name: "Retry" }).click();
  await unknown.getByRole("button", { name: "Retry" }).waitFor();
  assert.equal((await state()).status, "unknown");
  await page.locator(".welcome-cta").filter({ hasText: "Check containers" }).click();
  await page.getByRole("heading", { name: "Containers" }).waitFor();
  await page.getByText("Use Retry above to check previous containers", { exact: false }).waitFor();
  assert.equal(await button("Retry").count(), 1);
  rmSync(offline);
  await unknown.getByRole("button", { name: "Retry" }).click();
  await unknown.waitFor({ state: "hidden" });
  assert.equal((await state()).status, "stopped");
  console.log("Inventory failure, blocked start, host independence and retry passed.");
  const verify = async (profile) => {
    for (const name of files) assert.equal(readFileSync(file(profile, name), "utf8"), "sample-" + name);
    assert.deepEqual(readFileSync(join(profile, "agent/models.json")), readFileSync(join(backup, "agent/models.json")));
    const session = await call("session:open", { sessionId });
    assert.equal(session.entries.at(-1).message.content[0].text, "Remember this example");
    const policy = await call("policy:get", { sessionId });
    assert.equal(policy.effective.grants[0].active, false);
    assert.equal((await list()).find((s) => s.id === host.id).hostApproved, false);
  };
  await verify(restored);
  const imported = await call("profiles:import", { path: backup });
  assert.notEqual(imported.id, "p1personal");
  await call("profiles:activate", { id: imported.id });
  const importedDir = join(target.data, "profiles", imported.folder);
  await verify(importedDir);
  writeFileSync(file(importedDir, files[0]), "independent changes");
  assert.equal(readFileSync(file(restored, files[0]), "utf8"), "sample-" + files[0]);
  assert.equal(readFileSync(file(backup, files[0]), "utf8"), "sample-" + files[0]);
  console.log("File-manager restore and built-in import preserve data and require fresh host and folder approvals.");
  await button("Containers").click();
  const actions = page.locator(".s-item").filter({ hasText: "Host example" }).getByRole("button", { name: "Session actions" });
  await actions.press("Enter");
  await page.waitForSelector(".menu-item:focus");
  const focusedItem = () => page.locator(".menu-item:focus").textContent();
  const firstItem = await focusedItem();
  await page.keyboard.press("ArrowDown");
  assert.notEqual(await focusedItem(), firstItem);
  await page.keyboard.press("Escape");
  assert.ok(await actions.evaluate((el) => el === document.activeElement));
  assert.ok(await page.getByRole("heading", { name: "Containers" }).isVisible(), "menu opened a session");
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: /Delete/ }).click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  await modal.waitFor();
  await page.waitForSelector("dialog button:focus:text-is('Cancel')");
  await page.keyboard.press("Enter");
  await modal.waitFor({ state: "hidden" });
  assert.equal((await list()).length, 2);
  await button("Settings").click();
  await button("Providers & models").click();
  await button("Add provider").click();
  const dialog = page.getByRole("dialog", { name: "Add provider" });
  await dialog.waitFor();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send("toast", { id: "test", kind: "error", title: "Example validation failure" }),
  );
  const alert = dialog.getByRole("alert").filter({ hasText: "Example validation failure" });
  await alert.waitFor();
  await alert.getByRole("button", { name: "Dismiss" }).click();
  await page.keyboard.press("Control+n");
  await page.keyboard.press("Control+k");
  for (const key of ["Shift+Tab", "Tab", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)), "focus left dialog on " + key);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await button("Add provider").evaluate((el) => el === document.activeElement));
  assert.equal((await list()).length, 2);
  await page.keyboard.press("Control+b");
  await page.locator(".sidebar[inert]").waitFor({ state: "attached" });
  assert.ok(
    await page.evaluate(() => {
      const s = document.querySelector(".sidebar");
      s.querySelector("input").focus();
      return !s.contains(document.activeElement);
    }),
  );
  await page.keyboard.press("Control+k");
  await page.waitForSelector(".sidebar input:focus");
  assert.deepEqual(errors, []);
  console.log("Safe Enter, modal keyboard navigation, focus restoration and collapsed sidebar passed.");
} finally {
  try {
    await target.cleanup(app);
  } finally {
    await source.cleanup();
  }
}
