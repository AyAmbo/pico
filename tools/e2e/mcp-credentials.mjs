// Edit disabled servers in a disposable profile. No real credentials or connections.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkBehavior, launch, prepareDataDir, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const profileId = "p1personal";
const call = (key, v) => page.evaluate(([k, p]) => window.pico.invoke(k, p), [key, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const connection = page.getByRole("combobox", { name: "Connection", exact: true });
const password = page.getByLabel("Private value 1");
const stored = () => JSON.parse(readFileSync(join(test.data, "profiles/personal/pico-mcp.json"), "utf8"));
const edit = (name) =>
  page
    .locator(".mcp-entry")
    .filter({ has: button("Duplicate " + name) })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
const save = async () => {
  await button("Save server").click();
  await connection.waitFor({ state: "hidden" });
};
try {
  const kinds = ["session", "managed", "http"];
  for (const kind of kinds) {
    const draft = {
      name: kind,
      kind,
      command: "node",
      args: ["server.js"],
      cwd: "",
      url: "https://example.org/mcp",
      exposure: "direct",
      timeout: 8,
      enabled: false,
    };
    await call("mcp:change", { profileId, action: { type: "save", draft, values: { TOKEN: "synthetic-" + kind } } });
  }
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "MCP", exact: true }).click();
  await edit("session");
  await save();
  assert.equal(stored().find((s) => s.kind === "session").values.TOKEN, "synthetic-session");
  const retained = [];
  for (const kind of kinds) {
    await edit(kind);
    assert.equal(await password.inputValue(), "");
    await connection.selectOption(kind === "http" ? "session" : "http");
    await connection.selectOption(kind);
    await save();
    retained.push(stored().find((s) => s.name === kind).values.TOKEN === "synthetic-" + kind);
  }
  checkBehavior("mcp-saved-credentials", retained, [true, true, true]);

  await call("app:setSettings", { uiScale: 2 });
  await edit("http");
  await password.fill("only-for-original");
  await connection.selectOption("session");
  assert.equal(await password.inputValue(), "");
  await page.getByLabel("Executable", { exact: true }).fill("node");
  const original = stored();
  await button("Save server").click();
  const error = page.locator(".mcp-form [role=alert]");
  await error.waitFor();
  assert.match(await error.innerText(), /credentials/i);
  await page.waitForFunction(() => document.activeElement?.matches(".mcp-form [role=alert]"));
  assert.ok(
    await error.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }),
  );
  assert.deepEqual(stored(), original);
  await password.fill("replacement");
  await save();
  const updated = () => stored().find((s) => s.name === "http");
  assert.equal(updated().kind, "session");
  assert.equal(updated().values.TOKEN, "replacement");
  await edit("http");
  await connection.selectOption("managed");
  await button("Remove credential 1").click();
  await save();
  assert.equal(updated().kind, "managed");
  assert.deepEqual(updated().values, {});
  assert.doesNotMatch(JSON.stringify(await call("mcp:list", { profileId })), /synthetic-|replacement/);
  console.log("Switching back retained credentials. Changing the destination required replacement or explicit removal.");
} finally {
  await test.cleanup(app);
}
