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
      .locator(".skill-library,.skill-entry,.skill-library .card,.skill-library .btn")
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
  await sleep(160);
  assert.ok((await call("policy:get", { sessionId: null })).effective.skills[imported[0].id]);
  assert.equal((await call("policy:get", { sessionId })).effective.skills[imported[0].id], false);
  console.log("Two nested skills, references, profile and session toggles, live pi commands, group changes and editing passed.");
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-400));
  throw error;
} finally {
  await installation.cleanup(app);
}
