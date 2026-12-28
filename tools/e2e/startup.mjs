// Run on a real compositor too. A loaded renderer alone does not mean the user can see it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
const { data, dir, env } = installation;
const image = process.argv[2];
const gate = join(dir, "wait");
const interrupted = join(data, "runtime", ".pico-seed-ABC123");
let app;

async function visibleWindow() {
  for (let i = 0; i < 50; i++) {
    const id = await app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows();
      return wins.length === 1 && wins[0].isVisible() && wins[0].id;
    });
    if (id) return id;
    await sleep(50);
  }
  assert.fail("pico loaded but did not show a single visible window");
}

try {
  mkdirSync(interrupted, { recursive: true });
  env.PICO_PODMAN = join(dir, "test-podman");
  writeFileSync(
    env.PICO_PODMAN,
    `#!/bin/sh
case "$1" in
  info)
    echo info >> "$0.calls"
    while test -f "$(dirname "$0")/wait"; do sleep 0.1; done
    echo "Podman unavailable in startup test" >&2
    exit 1 ;;
  ps) echo '[]' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  const first = await launch(installation, image);
  app = first.app;
  await visibleWindow();
  const state = await first.page.evaluate(() => window.pico.invoke("app:state"));
  assert.ok(state.runtime.activeVersion);
  assert.ok(!existsSync(interrupted));
  await first.page.evaluate(() => window.pico.invoke("app:setSettings", { hardwareAcceleration: false }));
  await app.close();
  app = undefined;

  // Restore a saved high zoom with the sidebar expanded on a previously wider screen.
  const prefs = join(data, "app.json");
  writeFileSync(
    prefs,
    JSON.stringify({ ...JSON.parse(readFileSync(prefs, "utf8")), uiScale: 2, sidebarCollapsed: false, window: { width: 950, height: 600 } }),
  );
  writeFileSync(gate, "");
  writeFileSync(env.PICO_PODMAN + ".calls", "");
  const restarted = await launch(installation, image);
  app = restarted.app;
  const id = await visibleWindow();
  const next = await restarted.page.evaluate(() => window.pico.invoke("app:state"));
  assert.equal(next.info.accelerationAtLaunch, false);
  assert.equal(next.podman.checking, true);
  assert.equal(next.activeProfile.id, state.activeProfile.id);
  await restarted.page.getByText("Checking Podman…").waitFor();
  rmSync(gate);
  await restarted.page.getByText("Podman unavailable in startup test").waitFor();
  assert.equal(readFileSync(env.PICO_PODMAN + ".calls", "utf8"), "info\n");
  if (await restarted.page.evaluate(() => matchMedia("(max-width: 760px)").matches)) {
    await restarted.page.locator(".welcome-cta").click();
    await restarted.page.locator(".view-title").filter({ hasText: "Containers" }).waitFor();
    await restarted.page.keyboard.press("Control+b");
    await restarted.page.locator(".sb-foot").getByRole("button", { name: "Settings" }).click();
    await restarted.page.locator(".view-title").filter({ hasText: "Appearance" }).waitFor();
    await restarted.page.locator(".sb-backdrop").waitFor({ state: "detached" });
  }

  await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].hide();
    app.emit("second-instance", {}, [], "", {});
  });
  assert.equal(await visibleWindow(), id, "ordinary launch should reveal the same window");
  const replacement = app.waitForEvent("window");
  await restarted.page.evaluate(() => window.pico.invoke("app:recoverWindow"));
  await (await replacement).waitForSelector(".app");
  assert.notEqual(await visibleWindow(), id);
  console.log("Visible after first launch, software-rendered restart, reactivation and recovery. Slow Podman did not block the UI.");
} finally {
  rmSync(gate, { force: true });
  await installation.cleanup(app);
}
