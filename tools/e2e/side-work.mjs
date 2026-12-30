// Exercise side tools in a real running container while its main turn stays live.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.setDefaultTimeout(12000);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Review the project" });
  const dir = join(data, "profiles/personal/sessions", sessionId);
  const ws = join(dir, "workspace");
  const file = join(ws, "report.txt");
  writeFileSync(join(ws, "project.txt"), "A project sample for the review");
  await call("policy:setOverride", { sessionId, override: { tools: { ls: "allow", grep: "allow" } } });
  await page.locator(".s-item").filter({ hasText: "Review the project" }).first().click();
  await call("session:prompt", { sessionId, text: "Check all screenshots" });
  await page.locator(".running-time").waitFor({ timeout: 60000 });
  const side = page.locator(".side-chat");
  await page.getByRole("button", { name: "Side chat", exact: true }).click();
  const input = side.getByLabel("Side question", { exact: true });
  const mode = side.getByLabel("Side chat mode", { exact: true });
  const ask = async (text, answer, approve) => {
    const count = await side.locator(".side-answer").count();
    await input.fill(text);
    await input.press("Enter");
    if (approve) {
      const approval = side.locator(".side-approve");
      await approval.waitFor();
      if (text === "New report" && approve === "Allow once") {
        await page.keyboard.press("Control+,");
        await page.locator(".side-job").filter({ hasText: "Needs input" }).waitFor();
        await page.keyboard.press("Control+Shift+Y");
        await approval.waitFor();
      }
      assert.ok((await approval.innerText()).includes(text === "New report" ? "report.txt" : "printf"));
      if (process.env.PICO_REVIEW_DIR) await page.screenshot({ path: join(process.env.PICO_REVIEW_DIR, "side-approval.png") });
      await approval.getByRole("button", { name: approve, exact: true }).click();
    }
    const el = side.locator(".side-answer").nth(count);
    await el.waitFor();
    assert.match(await el.innerText(), answer);
  };
  await mode.selectOption("diagnostics");
  assert.equal(await input.count(), 0);
  await mode.selectOption("ask");
  await side.getByLabel("Side thinking level").selectOption("low");
  await ask("Read project", /project sample/);
  await ask("Retry empty answer", /Recovered after empty/);
  await ask("Search project", /project.txt:1/);
  await ask("Read protected path", /No access|currently mounted|denied/);
  await ask("New report", /No write tool/);
  assert.equal(existsSync(file), false);
  await mode.selectOption("work");
  await ask("New report", /declined/, "Deny");
  assert.equal(existsSync(file), false);
  await ask("New report", /Saved/, "Allow once");
  assert.equal(readFileSync(file, "utf8"), "Side report");
  await ask("Check command", /worked in container/, "Allow once");
  assert.equal((await call("side:activity", { sessionId })).status, "running");
  assert.ok(!JSON.stringify((await call("session:open", { sessionId })).entries).includes("New report"));
  await call("session:abort", { sessionId });
  await sleep(600);
  await input.fill("Empty every time");
  await input.press("Enter");
  await side.getByText(/empty answer after retrying/).waitFor();
  assert.equal(await input.inputValue(), "Empty every time");
  unlinkSync(file);
  await side.getByLabel("New side chat").click();
  await mode.selectOption("work");
  await side.locator(".side-options summary").click();
  await side.getByLabel("Use a private project copy").check();
  await side.getByLabel("Use session rules", { exact: false }).check();
  await ask("Read project", /project sample/);
  await ask("New report", /Saved/);
  assert.equal(existsSync(file), false);
  await ask("Check command", /No bash tool/);
  await side.getByLabel("Promote side chat").click();
  // Promotion copies the workspace asynchronously before publishing the new session.
  await page.locator(".s-item").nth(1).waitFor();
  const next = (await call("sessions:list")).find((s) => s.id !== sessionId);
  assert.ok(next);
  assert.match(readFileSync(join(data, "profiles/personal/sessions", next.id, "workspace/project.txt"), "utf8"), /project sample/);
  assert.equal(readFileSync(join(data, "profiles/personal/sessions", next.id, "workspace/report.txt"), "utf8"), "Side report");
  assert.deepEqual(errors, []);
  console.log("Side project, empty retry, diagnostics, consent, shared shell, private copy and promotion passed.");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1800));
  throw e;
} finally {
  await installation.cleanup(app);
}
