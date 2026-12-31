import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data, dir } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL, extraProfiles: ["Work"] });
const zip = process.env.PICO_TEST_SKILL_ARCHIVE || join(dir, "examples.zip");
if (!process.env.PICO_TEST_SKILL_ARCHIVE)
  execFileSync("python3", [
    "-c",
    `
import zipfile,sys
with zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED) as z:
 for name,description in [("project-survey","Read the project and explain the module layout."),("test-plan","Create a focused regression test plan.")]:
  z.writestr("skills/"+name+"/SKILL.md","---\\nname: "+name+"\\ndescription: "+description+"\\n---\\n# Instructions\\n\\n"+description)
  z.writestr("skills/"+name+"/references/notes.md","More information")
 z.writestr("extras/README.md","Not a skill")
`,
    zip,
  ]);
const original = readFileSync(zip);
const { app, page } = await launch(installation, process.argv[2]);
page.setDefaultTimeout(18000);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const layouts = async (label) => {
  for (const [uiScale, theme] of [
    [1, "dark"],
    [1.4, "light"],
    [2, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme });
    await sleep(220);
    const clipped = await page
      .locator(".skill-library,.skill-entry,.skill-library .card,.skill-library .btn,.skill-folder,.skill-bulk,.skill-tools,.skill-dialog,.skill-dialog .field")
      .evaluateAll((els) => els.filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
    assert.deepEqual(clipped, []);
    if (process.env.PICO_REVIEW_DIR)
      writeFileSync(
        join(process.env.PICO_REVIEW_DIR, label + "-" + uiScale + ".png"),
        Buffer.from(
          await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")),
          "base64",
        ),
      );
  }
  await call("app:setSettings", { uiScale: 1, theme: "dark" });
};
try {
  const { id: sessionId } = await call("sessions:create", { title: "Project review" });
  await page.locator(".s-item").first().click();
  await call("session:commands", { sessionId, start: true });
  await button("Permissions").click();
  await button("Import & manage skills").click();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, zip);
  await button("Import ZIP or SKILL.md").click();
  await button("Import selected (2)").waitFor();
  await page.locator(".skill-candidate summary").first().click();
  await page.locator(".skill-candidate .md").first().waitFor();
  await page.locator(".skill-candidate summary").first().click();
  await page.getByLabel("Group", { exact: true }).fill("Engineering");
  await layouts("skill-import");
  await button("Import selected (2)").click();
  await button("Disable group").waitFor();
  await layouts("skill-session");
  const skills = async (id) => (await call("policy:get", { sessionId: id })).inventory.skills.filter((s) => s.group === "Engineering");
  const imported = await skills(sessionId);
  assert.equal(imported.length, 2);
  const { name, path } = imported[0];
  const file = readFileSync(path, "utf8");
  assert.ok(imported.some((s) => existsSync(join(s.path, "../references"))));
  const policy = await call("policy:get", { sessionId: null });
  assert.ok(imported.every((sk) => !policy.effective.skills[sk.id]));
  await button("Restart pi when idle").click();
  await button("Restart pi when idle").waitFor({ state: "hidden", timeout: 60000 });
  const commands = async () => (await call("session:commands", { sessionId, start: true })).map((x) => x.name);
  const active = await commands();
  assert.ok(
    imported.every((sk) => active.includes("skill:" + sk.name)),
    JSON.stringify(active.filter((s) => s.startsWith("skill:"))),
  );
  await button("Disable group").click();
  await button("Enable group").waitFor();
  await button("Restart pi when idle").click();
  await button("Restart pi when idle").waitFor({ state: "hidden", timeout: 60000 });
  assert.ok(!(await commands()).includes("skill:" + name));
  // A session-only bulk reset follows the profile. Undo restores the previous overrides.
  await button("Select all").click();
  await button("Use defaults").click();
  await page.locator(".skill-default").first().waitFor();
  const reset = await call("policy:get", { sessionId });
  assert.ok(imported.every((sk) => reset.override?.skills?.[sk.id] === undefined));
  await button("Undo").click();
  await button("Undo").waitFor({ state: "hidden" });
  const overridden = await call("policy:get", { sessionId });
  assert.ok(imported.every((sk) => overridden.override?.skills?.[sk.id] === false));
  const scope = (name) => page.getByRole("radiogroup", { name: "Skill scope" }).getByRole("radio", { name, exact: true });
  await scope("Profile defaults").click();
  await button("New group").waitFor();
  await scope("This session").click();
  await button("New group").waitFor({ state: "hidden" });
  await button("Close").last().click();
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Skills", exact: true }).click();
  await page.locator(".skill-link").first().waitFor();
  await layouts("skills");
  await page.locator(".skill-link").first().click();
  await page.getByRole("radio", { name: "Edit", exact: true }).click();
  await page.getByLabel("SKILL.md").fill(file + "\nNew instruction");
  await page.getByLabel("Group", { exact: true }).fill("Planning");
  await button("Save changes").click();
  await page.getByText("Planning", { exact: true }).waitFor();
  assert.ok(readFileSync(path, "utf8").includes("New instruction"));
  assert.ok(original.equals(readFileSync(zip)));
  assert.equal((await skills(null)).length, 1);
  await page.getByRole("switch", { name: "Use " + name, exact: true }).click();
  await page.getByRole("switch", { name: "Use " + name, exact: true, checked: true }).waitFor();
  assert.ok((await call("policy:get", { sessionId: null })).effective.skills[imported[0].id]);
  assert.equal((await call("policy:get", { sessionId })).effective.skills[imported[0].id], false);
  const folder = (label) => page.locator(".skill-folder").filter({ has: page.getByText(label, { exact: true }) });
  const field = (label) => page.getByLabel(label, { exact: true });
  const choice = (label) => page.getByRole("menuitem", { name: label, exact: true });
  const profile = () => call("policy:get", { sessionId: null });
  const managed = async () => (await profile()).inventory.skills.filter((s) => s.group !== undefined);
  const assertGroup = async (name) => {
    const rows = await managed();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((s) => s.group === name));
  };
  const drag = async (source, target) => {
    await source.dragTo(target);
    await page.waitForFunction(() => !document.querySelector(".skill-folder.drop"));
  };

  await button("Select all").click();
  await button("Move to…").click();
  await page.getByRole("combobox", { name: "Destination", exact: true }).selectOption("");
  await button("Move here").click();
  await folder("Ungrouped").waitFor();
  await assertGroup("");
  await field("Select all in Ungrouped").check();
  await button("New group").click();
  await field("Group name").fill("Development/Workflows");
  await layouts("skill-new-group");
  await button("Create group").click();
  await folder("Workflows").waitFor();
  await assertGroup("Development/Workflows");
  assert.deepEqual(
    (await managed()).map((s) => s.id),
    imported.map((s) => s.id),
  );
  assert.ok((await profile()).effective.skills[imported[0].id]);
  assert.equal((await call("policy:get", { sessionId })).effective.skills[imported[0].id], false);
  await folder("Development").getByRole("button", { name: "Enable group", exact: true }).click();
  await folder("Workflows").getByRole("button", { name: "Disable group", exact: true }).waitFor();
  const enabled = await profile();
  assert.ok(imported.every((sk) => enabled.effective.skills[sk.id]));
  await button("Undo").click();
  await button("Undo").waitFor({ state: "hidden" });
  await field("Skill state").selectOption("on");
  assert.equal(await page.locator(".skill-link").count(), 1);
  await button("Select matches").click();
  await button("Disable").click();
  await page.getByText("No matching skills.").waitFor();
  await button("Clear filters").click();
  await button("Undo").click();
  await button("Undo").waitFor({ state: "hidden" });
  await field("Search skills or groups").fill(imported[1].name);
  await page
    .locator(".skill-link")
    .filter({ hasText: "/skill:" + imported[1].name })
    .waitFor();
  await field("Search skills or groups").fill("/skill:" + imported[1].name);
  assert.equal(await page.locator(".skill-link").count(), 1);
  await field("Search skills or groups").fill("");
  await button("Restart running sessions when idle").click();
  await button("Restart running sessions when idle").waitFor({ state: "hidden", timeout: 60000 });
  const afterMove = await commands();
  assert.ok(imported.every((sk) => !afterMove.includes("skill:" + sk.name)));
  await field("Select all in Development").check();
  await page.locator(".skill-link").first().click();
  await button("Library").click();
  await page.getByText("2 selected", { exact: true }).waitFor();
  await layouts("skill-bulk");
  await drag(page.locator(".skill-link").first(), folder("Planning"));
  await folder("Planning").getByText("1 of 2 on").waitFor();
  await assertGroup("Planning");
  await button("Undo").click();
  await folder("Workflows").getByText("1 of 2 on").waitFor();
  await drag(folder("Workflows").locator(".skill-folder-name"), folder("Planning"));
  await button("Manage Planning › Workflows").waitFor();
  await assertGroup("Planning/Workflows");
  await button("Manage Planning › Workflows").click();
  await choice("Move group…").click();
  await page.getByRole("combobox", { name: "Inside", exact: true }).selectOption("Development");
  await button("Move here").click();
  await button("Manage Development › Workflows").waitFor();
  await drag(page.locator(".skill-link").first(), folder("Engineering"));
  await folder("Engineering").getByText("1 of 1 on").waitFor();
  await button("Undo").click();
  await folder("Workflows").getByText("1 of 2 on").waitFor();
  await button("Manage Development").click();
  await choice("New subgroup").click();
  await field("Group name").fill("Design");
  await button("Create group").click();
  await button("Manage Development › Design").click();
  await choice("Rename group").click();
  await field("Group name").fill("Review");
  await button("Save name").click();
  await button("Manage Development › Review").click();
  await choice("Dissolve group…").click();
  await button("Dissolve group").click();
  await folder("Review").waitFor({ state: "hidden" });
  await field("Select all in Development").check();
  const archive = join(dir, "selected.zip");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, archive);
  await button("Export ZIP").click();
  await page.getByText("Exported 2 skills").waitFor();
  assert.ok(existsSync(archive));
  await button("Remove").click();
  await button("Cancel").click();
  await assertGroup("Development/Workflows");
  await button("Remove").click();
  await button("Remove skills").click();
  await page.locator(".skill-link").first().waitFor({ state: "hidden" });
  assert.equal((await managed()).length, 0);
  await button("Undo").click();
  await folder("Workflows").getByText("0 of 2 on").waitFor();
  const back = await managed();
  assert.ok(back.every((s) => !imported.some((sk) => sk.id === s.id)));
  await field("Select all in Development").check();
  await button("Remove").click();
  await button("Remove skills").click();
  await page.locator(".skill-link").first().waitFor({ state: "hidden" });
  await button("Removed").click();
  await button("Restore " + name).click();
  await page.locator(".skill-link").waitFor();
  const restored = (await managed())[0];
  assert.equal(restored.group, "Development/Workflows");
  assert.notEqual(restored.id, imported[0].id);
  assert.ok(!(await profile()).effective.skills[restored.id]);
  await button("Undo").click();
  await page.locator(".skill-link").first().waitFor({ state: "hidden" });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, archive);
  await button("Import ZIP or SKILL.md").click();
  assert.ok(await field("Keep groups from ZIP").isChecked());
  await button("Import selected (2)").click();
  await folder("Workflows").getByText("0 of 2 on").waitFor();
  await assertGroup("Development/Workflows");
  assert.ok(readFileSync(path, "utf8").includes("New instruction"));
  assert.ok(original.equals(readFileSync(zip)));
  console.log("Live commands, overrides, undo, nested groups, filters, drag and drop, recovery and ZIP round-trip passed.");
} catch (error) {
  if (process.env.PICO_REVIEW_DIR) await page.screenshot({ path: join(process.env.PICO_REVIEW_DIR, "skills-error.png") });
  console.error((await page.locator("body").innerText()).slice(-400));
  throw error;
} finally {
  await installation.cleanup(app);
}
