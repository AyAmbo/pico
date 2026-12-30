import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL, extraProfiles: ["Logins"] });
const login = join(data, "profiles/logins/agent");
rmSync(join(login, "models.json"));
writeFileSync(join(login, "settings.json"), JSON.stringify({ defaultProvider: "openai", defaultModel: "gpt-4o" }));
writeFileSync(join(login, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "offline-placeholder" } }));
const profile = join(data, "profiles/personal");
const profileId = "p1personal";
mkdirSync(join(profile, "agent/credentials"), { recursive: true });
writeFileSync(join(profile, "agent/credentials/auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "synthetic-check" } }));
const ext = join(profile, "agent/extensions");
mkdirSync(ext, { recursive: true });
for (const name of ["included", "excluded"])
  writeFileSync(join(ext, name + ".ts"), 'export default pi=>pi.registerCommand("' + name + '",{handler:async()=>{}})');
const { app, page } = await launch(installation, process.argv[2]);
const call = (k, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [k, v]);
async function wait(fn, msg) {
  for (let i = 0; i < 500; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error(msg);
}
const status = async (id) => (await call("sessions:list")).find((s) => s.id === id);
const sessionDir = (id) => join(profile, "sessions", id);
const transcript = (id) =>
  readFileSync(join(sessionDir(id), "pi", JSON.parse(readFileSync(join(sessionDir(id), "session.json"), "utf8")).activeTranscript), "utf8");
try {
  const { id: sessionId } = await call("sessions:create", { title: "Boundary test" });
  const params = { sessionId };
  page.setDefaultTimeout(8000);
  await page
    .locator('[data-session="' + sessionId + '"]')
    .first()
    .click();
  const more = async (text) => {
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByText(text, { exact: true }).click();
  };
  async function layout(name) {
    const dialog = page.locator("dialog[open]").last();
    await dialog.waitFor();
    for (const [w, h, uiScale, theme] of [
      [1210, 860, 1, "dark"],
      [980, 790, 1.6, "light"],
    ]) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]);
      await call("app:setSettings", { uiScale, theme });
      await sleep(220);
      const bad = await dialog.evaluate((el) =>
        [...el.querySelectorAll(".modal,.modal-body,.modal-foot,.row,.delegate-grid")].filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
      );
      assert.deepEqual(bad, [], name + " overflows at " + uiScale);
      const fits = await dialog.evaluate((el) => {
        const rect = el.querySelector(".modal").getBoundingClientRect();
        return rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1;
      });
      assert.ok(fits, "Dialog exceeds the visible area");
      if (process.env.PICO_REVIEW_DIR) {
        const data = await app.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
        );
        writeFileSync(join(process.env.PICO_REVIEW_DIR, name + "-" + theme + ".png"), Buffer.from(data, "base64"));
      }
    }
    await call("app:setSettings", { uiScale: 1, theme: "dark" });
  }
  await more("System instructions…");
  await layout("instructions");
  await page.getByLabel("Additional instructions", { exact: true }).fill("Independent note");
  await page.getByRole("button", { name: "Save for next run" }).click();
  await wait(async () => (await call("pico:get")).overrides[sessionId]?.instructions === "Independent note", "Editor did not save");
  await more("Delegate task & reports…");
  await layout("delegate");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  assert.equal((await status(sessionId)).driver, "none");
  console.log("The new dialogs fit at 100% and 160%. Browsing and saving did not start pi.");
  const get = () => call("policy:get", params);
  await wait(async () => (await get()).inventory.extensions.some((e) => e.label.includes("excluded")), "Extension inventory");
  const excluded = (await get()).inventory.extensions.find((e) => e.label.includes("excluded"));
  await call("policy:setOverride", { sessionId, override: { extensions: { [excluded.id]: false } } });
  const note = "A project rule. ".repeat(265) + "ONLY-RUNTIME-4711";
  const edit = (patch) => call("pico:change", { profileId, change: { kind: "policy", sessionId, patch } });
  await edit({ guide: false, instructions: note, basePrompt: "CUSTOM-BASE-064" });
  const draft = { instructions: note, basePrompt: "CUSTOM-BASE-064" };
  const inspect = () => call("session:instructions", { sessionId, draft });
  assert.deepEqual(await inspect(), {});
  assert.equal((await status(sessionId)).driver, "none");
  await call("session:start", params);
  const { name } = await call("session:containerInfo", params);
  const inside = (script) => execFileSync("podman", ["exec", name, "node", "-e", script], { env: installation.env, encoding: "utf8", timeout: 10000 });
  const files = JSON.parse(
    inside(
      'console.log(JSON.stringify(["extensions/included.ts","extensions/excluded.ts","models.json","credentials"].map(k=>require("fs").existsSync("/pico/agent/"+k))))',
    ),
  );
  assert.deepEqual(files, [true, false, false, false]);
  // pi may initialize an empty local auth store. It must not be the profile store.
  assert.equal(
    inside(
      'const fs=require("fs"),file="/pico/agent/auth.json";process.stdout.write(String(fs.existsSync(file)?Object.keys(JSON.parse(fs.readFileSync(file,"utf8"))).length:0))',
    ),
    "0",
  );
  const query = (body) =>
    JSON.parse(
      inside(
        'const s=require("net").connect("/pico/models/model.sock",()=>s.write(' + JSON.stringify(JSON.stringify(body) + "\n") + "));s.pipe(process.stdout)",
      ),
    );
  assert.equal(query({ type: "models" }).models.length, 1);
  assert.match(query({ type: "stream", key: "lan/devstral-small", messages: [] }).failure, /denied/);
  console.log("The real worker has only enabled extensions and no profile credentials or models.json. The service denied a second model.");
  const preview = await inspect();
  assert.ok(preview.text?.includes(note) && preview.text.includes("CUSTOM-BASE-064"), "Missing preview");
  await call("session:prompt", { sessionId, text: "Verify instruction projection" });
  await wait(async () => (await status(sessionId)).status === "finished", "Projection run did not finish");
  const last = (await inspect()).last;
  assert.ok(last?.includes(note) && last.includes("CUSTOM-BASE-064"), "Missing run snapshot");
  assert.ok(!transcript(sessionId).includes("ONLY-RUNTIME-4711"), "Instruction leaked into transcript");
  assert.ok(transcript(sessionId).includes("Note received. Custom base."), "Provider did not receive instructions");
  await edit({ instructions: "New rule", basePrompt: "" });
  assert.equal((await inspect()).last, last);
  await call("session:setModel", { sessionId, provider: "lan", modelId: "devstral-small" });
  assert.equal(query({ type: "models" }).primary, "lan/devstral-small");
  assert.match(query({ type: "stream", key: "lan/qwen3-coder-30b", messages: [] }).failure, /denied/);
  await call("session:stop", params);
  console.log("Guide-off instructions over 3k reached the provider and last-run view without a transcript copy. Desktop model changes revoked the old model.");
  writeFileSync(join(sessionDir(sessionId), "workspace", "transfer.txt"), "test");
  const assignment = { sessionId, text: "Return a short report", instructions: note, folders: [], copyWorkspace: true, archive: true };
  const report = await call("tasks:start", assignment);
  const tasks = () => call("tasks:list", params);
  await wait(async () => (await tasks())[0].status !== "running", "No report");
  const result = (await tasks())[0];
  assert.equal(result.status, "completed");
  assert.match(result.result, /Note received/);
  assert.equal((await status(sessionId)).driver, "none");
  assert.ok(existsSync(join(sessionDir(report.target), "workspace", "transfer.txt")));
  assert.ok(!existsSync(join(sessionDir(report.target), ".agent-view/extensions/excluded.ts")));
  await wait(async () => (await status(report.target)).archived, "No auto archive");
  const existing = await call("sessions:create", { title: "Existing target" });
  await call("tasks:start", { ...assignment, target: existing.id });
  await wait(async () => (await tasks())[0].status !== "running", "No report for existing session");
  assert.match((await tasks())[0].result, /No note/);
  assert.equal((await status(existing.id)).archived, false);
  await call("tasks:start", { ...assignment, target: existing.id, text: "Slow task to interrupt" });
  await wait(async () => (await status(existing.id)).status === "running", "No interruptible task");
  await call("session:abort", { sessionId: existing.id });
  await wait(async () => (await tasks())[0].status === "interrupted", "Task did not stop");
  assert.equal((await tasks())[0].result, undefined, "A stopped task reused an earlier result");
  assert.equal((await status(sessionId)).driver, "none");
  console.log("Temporary and existing workers returned separate reports. Only the temporary worker was archived. The source stayed stopped.");
  await call("profiles:activate", { id: "p2logins" });
  const signedIn = await call("sessions:create", { title: "Built-in provider" });
  const payload = { sessionId: signedIn.id };
  await call("container:setOverride", { ...payload, override: { network: "lan", lanSubnets: ["192.0.2.0/24"] } });
  await call("session:start", payload);
  const models = await call("session:models", { ...payload, approvedOnly: true });
  assert.equal(models.length, 1, "Only one built-in model should be available");
  assert.equal(models[0].provider, "openai");
  console.log("A login-only profile started with one authorized built-in model on LAN. No external inference was used.");
} finally {
  await installation.cleanup(app);
}
