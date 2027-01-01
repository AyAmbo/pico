// Editing a draft or an incomplete limit must never dispatch it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, params) => page.evaluate(([k, p]) => window.pico.invoke(k, p), [key, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
const podman = (...args) => execFileSync("podman", args, { env: installation.env, encoding: "utf8", timeout: 30000 }).trim();
try {
  const { id: sessionId } = await call("sessions:create", { title: "Draft protection" });
  const sid = { sessionId };
  await page.locator(".s-item").filter({ hasText: "Draft protection" }).first().click();
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("Keep these notes");
  await input.press("F6");
  assert.ok(await page.locator('.s-tabs [aria-current="page"]').evaluate((el) => document.activeElement === el));
  await input.focus();
  await page.getByTitle("Commands", { exact: true }).click();
  // An old blur callback used to dismiss the new list after 120 ms.
  await sleep(250);
  checkBehavior("commands-focus", await page.locator(".popup-item.active").isVisible(), true);
  await input.press("Escape");
  assert.equal(await page.locator(".popup-item.active").count(), 0);
  assert.equal(await input.inputValue(), "Keep these notes");
  await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })));
  assert.equal(await input.inputValue(), "Keep these notes");
  await input.fill("/mod keep my arguments");
  await input.evaluate((el) => {
    el.setSelectionRange(4, 4);
    el.setRangeText("e", 4, 4, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator(".popup-item.active").waitFor();
  await input.press("Tab");
  assert.match(await input.inputValue(), /^\/model keep my arguments/);
  await page.waitForFunction(() => document.querySelector(".composer textarea").selectionStart === "/model ".length);
  // Select all immediately after accepting a completion, before the next
  // paint. No deferred cursor callback should undo the newer selection.
  await input.fill("/mode");
  await page.locator(".popup-item.active").waitFor();
  const selected = await input.evaluate(async (el) => {
    document.querySelector(".popup-item.active").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    if (el.value !== "/model ") throw new Error("Command completion did not commit");
    el.select();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return [el.selectionStart, el.selectionEnd];
  });
  checkBehavior("completion-selection", selected, [0, "/model ".length]);
  await input.fill("/mode");
  await page.locator(".popup-item.active").click();
  assert.equal(await input.inputValue(), "/model ");
  await input.fill("/mode");
  await page.locator(".popup-item.active").waitFor();
  await input.blur();
  assert.equal(await page.locator(".popup-item.active").count(), 0);

  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (file) {
      setTimeout(() => read.call(this, file), 600);
    };
  });
  await input.fill("Check the attached image");
  await page.locator(".composer input[type=file]").setInputFiles({
    name: "check.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==", "base64"),
  });
  await input.press("Enter");
  assert.equal(await input.inputValue(), "Check the attached image");
  assert.ok(await button("Send").isDisabled());
  await page.locator(".attachment").waitFor();
  assert.equal((await call("sessions:list")).find((s) => s.id === sessionId).driver, "none");
  await button("Remove image").click();

  await call("container:setOverride", { sessionId, override: { memoryMb: 2048 } });
  await call("session:start", sid);
  const { name } = await call("session:containerInfo", sid);
  const worker = () => JSON.parse(podman("inspect", "--type", "container", name))[0];
  const original = worker();
  assert.equal(original.Config.Labels["pico.session"], sessionId);
  podman("exec", original.Id, "touch", "/var/tmp/keep-marker");
  await button("Container").click();
  const field = page.getByLabel("Memory (MB)", { exact: true });
  await field.waitFor();
  assert.equal(await field.inputValue(), "2048");
  await field.focus();
  await field.press("Control+a");
  await field.pressSequentially("4096", { delay: 140 });
  assert.equal(worker().HostConfig.Memory, 2048 * 1048576);
  await page.locator(".field").filter({ hasText: "Memory (MB)" }).getByRole("button", { name: "Apply", exact: true }).click();
  for (let i = 0; i < 120; i++) {
    if ((await call("sessions:list")).find((s) => s.id === sessionId).status === "idle" && worker().HostConfig.Memory === 4096 * 1048576) break;
    await sleep(250);
  }
  assert.equal(worker().Id, original.Id);
  assert.equal(worker().HostConfig.Memory, 4096 * 1048576);
  podman("exec", original.Id, "test", "-e", "/var/tmp/keep-marker");
  console.log("IME, command completion, delayed uploads and container limit edits passed.");
} finally {
  await installation.cleanup(app);
}
