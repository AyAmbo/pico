// Copies only. These files represent formats shipped to users, including missing fields.
import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, testInstallation, checkBehavior } from "./harness.mjs";

for (const version of ["0.1.26", "0.1.34"]) {
  const installation = testInstallation();
  const base = join(import.meta.dirname, "../fixtures/versions", version);
  cpSync(base, installation.data, { recursive: true, errorOnExist: true, force: false });
  const sessionId = version === "0.1.26" ? "000000000026" : "000000000034";
  const folder = join("profiles/personal/sessions", sessionId);
  let app;
  try {
    for (const phase of ["upgrade", "restart"]) {
      const result = await launch(installation, process.argv[2]);
      app = result.app;
      const { page } = result;
      const call = (key, v) => page.evaluate(([key, v]) => window.pico.invoke(key, v), [key, v]);
      const { settings } = await call("app:state");
      assert.equal(settings.chatFontSize, 16);
      assert.equal(settings.theme, version === "0.1.26" ? "light" : "dark");
      const [session] = await call("sessions:list");
      assert.equal(session.id, sessionId);
      assert.equal(session.pinned, true);
      const inventory = await call("policy:rescan");
      assert.ok(inventory.extensions.some((e) => e.id === "auto|extensions/example.js"));
      assert.ok(inventory.skills.some((s) => s.id === "auto|release-notes"));
      const { effective } = await call("policy:get", { sessionId });
      assert.equal(effective.tools.write, "deny");
      assert.equal(effective.tools.bash, "ask");
      assert.equal(effective.workspaceMode, "ro");
      assert.equal(effective.extensions["auto|extensions/example.js"], false);
      assert.equal(effective.skills["auto|release-notes"], false);
      await page.locator('[data-session="' + sessionId + '"] .s-open').click();
      const chat = page.locator(".chat-scroll");
      const reply = (text) => chat.getByText(text, { exact: true });
      if (version === "0.1.34") {
        await reply("The follow-up answer.").waitFor();
        checkBehavior("summary-fold-" + phase, await chat.locator('.turn-fold[aria-expanded="false"]').count(), 2);
        assert.equal(await chat.locator(".tool-card").count(), 0);
        await reply("The original answer.").waitFor();
        await page.getByText("Load earlier messages").click();
        await reply("Inspect the project notes").waitFor();
        assert.equal(await chat.locator(".turn-fold").count(), 3);
      } else {
        await reply("The original answer.").waitFor();
        const error = chat.locator(".tool-card.error").filter({ hasText: "missing.txt" });
        checkBehavior("error-visible-" + phase, await error.count(), 1);
        await error.locator(".tool-head").click();
        await error.getByText("File unavailable", { exact: true }).waitFor();
      }
      assert.equal((await call("sessions:list"))[0].driver, "none");
      await app.close();
      app = undefined;
      for (const file of ["pi/history.jsonl", "workspace/notes.txt"]) {
        assert.deepEqual(readFileSync(join(installation.data, folder, file)), readFileSync(join(base, folder, file)));
      }
    }
    console.log("Verified saved profile", version, "on upgrade and restart");
  } finally {
    await installation.cleanup(app);
  }
}
