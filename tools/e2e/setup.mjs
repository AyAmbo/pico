// A disposable installation with a controlled Podman outage, first build and recovery.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "./harness.mjs";

const installation = testInstallation();
const { data, dir, env } = installation;
const path = (name) => join(dir, name);
const flag = (name) => writeFileSync(path(name), "");
const probes = () => readFileSync(path("calls"), "utf8").trim().split("\n").length;
prepareDataDir(data, { mockUrl: "http://example.invalid/v1" });
env.PICO_PODMAN = path("podman-test");
writeFileSync(
  env.PICO_PODMAN,
  `#!/bin/sh
d=$(dirname "$0")
if test "$1" = info; then echo info >> "$d/calls"; fi
if test -e "$d/real"; then exec podman "$@"; fi
case "$1" in
  info)
    if ! test -e "$d/up"; then echo 'Podman offline for test' >&2; exit 1; fi
    echo '{"version":{"Version":"5.4.0"},"host":{"security":{"rootless":true}}}' ;;
  ps) echo '[]' ;;
  image) test -e "$d/image" ;;
  build)
    echo 'Build log for test'
    while ! test -e "$d/image"; do sleep 0.1; done ;;
  run)
    if test -e "$d/model"; then printf 'Provider  Model\\nexample  text\\n'; fi ;;
  *) exit 1 ;;
esac
`,
  { mode: 0o700 },
);

let app;
try {
  const started = await launch(installation, process.argv[2]);
  app = started.app;
  const { page } = started;
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const call = (channel, params) => page.evaluate(([k, p]) => window.pico.invoke(k, p), [channel, params]);
  const screenshot = async (name) => {
    if (!process.env.PICO_REVIEW_DIR) return;
    mkdirSync(process.env.PICO_REVIEW_DIR, { recursive: true });
    const image = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
    );
    writeFileSync(join(process.env.PICO_REVIEW_DIR, name + ".png"), Buffer.from(image, "base64"));
  };
  const resize = async (w, h) => app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), [w, h]);
  const section = (name) => page.locator(".settings-nav").getByRole("button", { name, exact: true });
  const cta = page.locator(".sb-new .grow");
  await page.locator(".welcome-cta").filter({ hasText: "Set up Podman" }).waitFor();
  assert.match(await cta.innerText(), /Set up Podman/);
  await screenshot("setup-missing");
  await page.keyboard.press("Control+n");
  await page.locator(".view-title").filter({ hasText: "Containers" }).waitFor();
  assert.deepEqual(await call("sessions:list"), []);
  flag("up");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.locator(".task summary").first().click();
  await page.getByText("Build log for test").waitFor();
  assert.ok(await page.getByRole("button", { name: /Build now/ }).isDisabled());
  for (const [width, height] of [
    [1210, 780],
    [850, 560],
  ]) {
    await resize(width, height);
    await page.waitForFunction((w) => window.innerWidth === w, width);
    for (const name of ["Switch profile", "Containers", "Metrics", "Extensions", "Settings"]) {
      assert.ok(
        await page
          .locator(".sb-foot")
          .getByRole("button", { name, exact: true })
          .evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          }),
        name + " covered during build",
      );
    }
    await screenshot("setup-build-" + width);
  }
  flag("image");
  await page
    .locator(".pill")
    .filter({ hasText: /^built$/ })
    .first()
    .waitFor();
  await cta.filter({ hasText: "Connect a model" }).waitFor();
  await cta.click();
  await page.locator(".view-title").filter({ hasText: "Providers & models" }).waitFor();
  assert.deepEqual(await call("sessions:list"), []);
  flag("model");
  await section("Appearance").click();
  await cta.filter({ hasText: "New session" }).waitFor();
  for (const lightShade of [0, 1]) {
    await call("app:setSettings", { theme: "light", lightShade });
    await page.waitForFunction(
      (shade) =>
        document.documentElement.dataset.theme === "light" &&
        getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() === (shade ? "#d6d6d6" : "#ffffff"),
      lightShade,
    );
    const contrast = await page.evaluate(() => {
      // Render the actual badge tint over the selected neutral surfaces before measuring.
      const ctx = document.createElement("canvas").getContext("2d");
      function luminance(...colors) {
        for (const color of colors) {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data)
          .map((c) => c / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const root = getComputedStyle(document.documentElement);
      const host = document.createElement("div");
      host.className = "segmented tri";
      document.body.append(host);
      const values = [];
      const syntax = ["keyword", "string", "number", "comment", "title", "attr", "type"].map((kind) => "hljs-" + kind);
      for (const name of ["pill ok", "pill warn", "pill danger", "on ask", "on allow", ...syntax]) {
        const el = document.createElement(name.startsWith("hljs-") ? "span" : "button");
        (name.startsWith("on ") ? host : document.body).append(el);
        el.className = name;
        const css = getComputedStyle(el);
        for (const prop of ["--bg", "--bg-elev", "--bg-hover"]) {
          const a = luminance(root.getPropertyValue(prop), css.backgroundColor);
          const b = luminance(css.color);
          values.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
        }
        el.remove();
      }
      host.remove();
      return Math.min(...values);
    });
    console.log("Minimum light status and syntax contrast", lightShade, contrast);
    assert.ok(contrast >= 4.5);
  }
  await resize(720, 480);
  await call("app:setSettings", { uiScale: 2, theme: "light", lightShade: 1 });
  await page.getByText(/109% applied/).waitFor();
  const size = page.getByRole("slider", { name: "Interface size" });
  assert.equal(await size.inputValue(), "2");
  await size.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector(".sidebar").offsetWidth < 2);
  await screenshot("setup-zoom");
  const content = page.locator(".settings-layout .page");
  assert.ok(
    await content.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0;
    }),
  );
  await section("Containers").click();
  await page.locator(".view-title").filter({ hasText: "Containers" }).waitFor();
  assert.equal(await content.evaluate((el) => el.scrollTop), 0);
  await screenshot("setup-containers");
  assert.ok(await content.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await resize(1280, 890);
  await section("Appearance").click();
  await page.waitForFunction(() => window.pico.zoomFactor() > 1.99);
  assert.equal(await page.getByText(/% applied/).count(), 0);
  await call("app:setSettings", { uiScale: 1, sidebarCollapsed: false });
  await page.waitForFunction(() => window.pico.zoomFactor() === 1);

  const stamp = new Date().toISOString();
  const records = [
    { type: "session", version: 3, id: "test", timestamp: stamp, cwd: "/workspace" },
    ...["user", "assistant"].map((role, i) => ({
      type: "message",
      timestamp: stamp,
      id: "m" + i,
      parentId: i ? "m0" : null,
      message: { role, timestamp: Date.now(), content: [{ type: "text", text: "Message " + i }] },
    })),
  ];
  const text = records.map((r) => JSON.stringify(r)).join("\n");
  writeFileSync(path("broken.jsonl"), text + '\n{"type":');
  await assert.rejects(call("sessions:import", { path: path("broken.jsonl") }), /invalid JSON/);
  assert.deepEqual(await call("sessions:list"), []);
  for (const name of ["chat.txt", "no-newline.jsonl", "complete.jsonl"]) {
    const source = text + (name === "complete.jsonl" ? "\n" : "");
    writeFileSync(path(name), source);
    const s = await call("sessions:import", { path: path(name) });
    const opened = await call("session:open", { sessionId: s.id });
    assert.deepEqual(
      opened.entries.map((e) => e.id),
      ["m0", "m1"],
    );
    assert.equal(readFileSync(path(name), "utf8"), source);
    await call("session:close", { sessionId: s.id });
  }
  rmSync(path("up"));
  await call("app:refreshPodman");
  const item = page.locator(".s-item").first();
  await item.click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await retry.waitFor();
  const before = probes();
  await retry.click();
  await page.waitForFunction(() => [...document.querySelectorAll(".banner button")].some((b) => b.innerText.includes("Retry") && !b.disabled));
  assert.equal(probes(), before + 1);
  assert.equal(await page.getByText(/Podman offline for test/).count(), 1);
  await screenshot("setup-retry");
  flag("real");
  await retry.click();
  // The old error disappears when the probe begins. Wait for the replacement
  // driver to be ready before checking the result of the probe.
  await page.locator(".s-head-sub .st-idle").waitFor({ timeout: 90000 });
  assert.ok((await call("sessions:list")).some((s) => s.driver === "shared" && s.status === "idle"));
  await page.getByText(/Podman offline for test/).waitFor({ state: "detached" });
  await screenshot("setup-restored");
  assert.equal((await call("app:state")).podman.available, true);
  assert.deepEqual(errors, []);
  console.log("Setup, build navigation, zoom, transcript imports and Podman retry passed");
} finally {
  flag("image");
  await installation.cleanup(app);
}
