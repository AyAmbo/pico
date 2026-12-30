// Packaged smoke test: launch the AppImage itself, check portable data + a container session.
//   xvfb-run -a node tools/e2e/appimage-smoke.mjs "/path with spaces/pico.AppImage" <outDir>
// Set PICO_TEST_PI_UPDATE to also install and run that pi version from npm.
// Set PICO_TEST_FUSE=1 to require the AppImage's mounted filesystem.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { _electron as electron } from "playwright-core";
import { prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const [source, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const installation = testInstallation();
const dataDir = installation.data;
const appImage = join(installation.dir, "pico.AppImage");
copyFileSync(source, appImage);
const { piVersion } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).pico;
prepareDataDir(dataDir, { mockUrl: process.env.MOCK_URL });
if (process.env.PICO_TEST_FUSE === "1") delete installation.env.APPIMAGE_EXTRACT_AND_RUN;
else {
  // Identical extracted AppImages otherwise share temporary files until either one exits.
  installation.env.APPIMAGE_EXTRACT_AND_RUN = "1";
  installation.env.TMPDIR = installation.dir;
}
const app = await electron.launch({
  executablePath: appImage,
  args: process.getuid() === 0 ? ["--no-sandbox"] : [],
  env: installation.env,
  timeout: 120_000,
});
const page = await app.firstWindow();
let ok = true;
try {
  await page.waitForSelector(".app", { timeout: 60_000 });
  const executable = await app.evaluate(({ app }) => app.getPath("exe"));
  if (process.env.PICO_TEST_FUSE === "1" && !executable.includes("/.mount_")) throw new Error("Expected a FUSE-mounted AppImage");
  const desktop = readFileSync(join(dirname(executable), "pico.desktop"), "utf8");
  if (!/^Exec=AppRun\s/m.test(desktop) || /^Exec=.*--no-sandbox/m.test(desktop)) throw new Error("Unexpected desktop launcher or disabled Chromium sandbox");
  const st = await page.evaluate(() => window.pico.invoke("app:state"));
  console.log("dataDir", st.info.dataDir, "portable", st.info.portable, "pi", st.runtime.activeVersion);
  if (st.info.dataDir !== dataDir) throw new Error(`data dir mismatch: ${st.info.dataDir}`);
  if (!existsSync(join(dataDir, "runtime", "pi", piVersion))) throw new Error("pi was not seeded next to the AppImage");
  const pnpmVersion = execFileSync(join(dataDir, "runtime", "bin", "pnpm"), ["--version"], { encoding: "utf8", timeout: 15_000 }).trim();
  if (!/^\d+\.\d+\.\d+/.test(pnpmVersion)) throw new Error(`Invalid bundled pnpm version: ${pnpmVersion}`);
  if (existsSync(join(dataDir, "runtime", "bin", "npm"))) throw new Error("The old npm shim is still installed");
  console.log("bundled pnpm", pnpmVersion);
  const target = process.env.PICO_TEST_PI_UPDATE;
  if (target) {
    if (st.runtime.installedVersions.includes(target)) throw new Error(`Use a fresh portable data folder to test installing pi ${target}`);
    const result = await page.evaluate((version) => window.pico.invoke("runtime:update", { version }), target);
    if (!result.ok) throw new Error(result.message);
    const { runtime } = await page.evaluate(() => window.pico.invoke("app:state"));
    if (runtime.activeVersion !== target || !runtime.installedVersions.includes(st.runtime.activeVersion)) {
      throw new Error(`Expected pi ${target} to be active and pi ${st.runtime.activeVersion} to remain available for rollback`);
    }
    const switchTo = (version) => page.evaluate((v) => window.pico.invoke("runtime:activate", { version: v }), version);
    if ((await switchTo(st.runtime.activeVersion)).activeVersion !== st.runtime.activeVersion) throw new Error("Could not roll back pi");
    if ((await switchTo(target)).activeVersion !== target) throw new Error("Could not reselect the installed pi version");
    console.log("installed pi", runtime.activeVersion, "and verified rollback to", st.runtime.activeVersion);
  }
  if (process.env.PICO_TEST_EXTENSION === "1") {
    const source = "npm:pi-subagents@0.91.0";
    const change = async (command) => {
      const result = await page.evaluate(([cmd, spec]) => window.pico.invoke(cmd, { source: spec }), [command, source]);
      if (!result.ok) throw new Error(result.message);
    };
    const installed = () => page.evaluate(() => window.pico.invoke("packages:list", { checkUpdates: false }));
    await change("packages:install");
    if (!(await installed()).some((p) => p.source === source && p.installedVersion === "0.91.0")) throw new Error("Missing extension");
    await change("packages:remove");
    if ((await installed()).some((p) => p.source === source)) throw new Error("Extension is still listed");
    console.log("installed and removed", source);
  }
  const s = await page.evaluate(() => window.pico.invoke("sessions:create", { title: "AppImage smoke test" }));
  await page.click(".s-item >> nth=0");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  for (let i = 0; i < 300; i++) {
    const cur = (await page.evaluate(() => window.pico.invoke("sessions:list"))).find((x) => x.id === s.id);
    if (cur?.status === "idle" || cur?.status === "error") {
      console.log("status", cur.status, cur.statusDetail ?? "");
      break;
    }
    await sleep(1000);
  }
  // Serve a page from inside the container before adding the forward. Write without a content
  // length or chunked encoding so the relay must deliver the server’s EOF to the browser.
  const siteScript = `
require("node:http").createServer((_, response) => {
  response.useChunkedEncodingByDefault = false;
  response.writeHead(200, { Connection: "close" });
  response.write("Hello from ");
  response.end("the container");
}).listen(3031, "127.0.0.1");
`;
  const site = await page.evaluate(
    ({ sessionId, command }) => window.pico.invoke("session:bash", { sessionId, requestId: "start-port-test", excludeFromContext: true, command }),
    { sessionId: s.id, command: `nohup node -e '${siteScript}' >/tmp/pico-port-test.log 2>&1 </dev/null &` },
  );
  if (site.exitCode !== 0) throw new Error(site.output);
  await page.getByRole("button", { name: "Container", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Container port" }).fill("3031");
  await page.getByRole("button", { name: "Add forward" }).click();
  const address = page.getByRole("link", { name: /127\.0\.0\.1/ });
  await address.waitFor({ timeout: 15_000 });
  const url = await address.getAttribute("href");
  const content = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then((response) => response.text());
  if (content !== "Hello from the container") throw new Error("The forwarded website did not return the test page");
  await page.getByRole("button", { name: "Containers", exact: true }).click();
  const container = page.getByRole("article", { name: s.title, exact: true });
  await container.getByText("Running", { exact: true }).waitFor();
  await container.getByText("3031", { exact: true }).waitFor();
  await page.screenshot({ path: join(outDir, "containers.png") });
  const overviewUrl = await container.getByRole("link", { name: /127\.0\.0\.1/ }).getAttribute("href");
  if (overviewUrl !== url) throw new Error("The container dashboard did not show the active website forward");
  await container.getByRole("button", { name: "Open session", exact: true }).click();
  await page.getByRole("button", { name: "Remove forward for port 3031" }).click();
  await address.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  console.log("forwarded a live container website", url);

  await page.fill(".composer textarea", "please run something");
  await page.keyboard.press("Enter");
  // Connection failures also produce metrics. Require the mock model's reply after the tool call.
  await page.getByText("Everything looks good.", { exact: true }).waitFor({ timeout: 120_000 });
  await page.locator(".turn-fold").first().click();
  await page.waitForFunction(() => document.querySelectorAll(".metrics-line").length >= 2, null, { timeout: 120_000 });
  // terminal (interactive pi SDK inside the AppImage)
  await page.click('.segmented button:has-text("Terminal")');
  await page.waitForSelector(".xterm-rows", { timeout: 60_000 });
  await sleep(4000);
  const text = await page.locator(".xterm-rows").innerText();
  console.log("terminal shows pi:", /qwen3-coder-30b|workspace/.test(text));
  if (!/qwen3-coder-30b|workspace/.test(text)) ok = false;
  await page.screenshot({ path: join(outDir, "appimage.png") });
  await page.getByRole("button", { name: "Containers", exact: true }).click();
  await container.getByRole("button", { name: "Stop", exact: true }).click();
  await container.getByText("Stopped", { exact: true }).waitFor();
  await container.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete container", exact: true }).click();
  await container.waitFor({ state: "detached" });
  const stillPresent = await page.evaluate(async (id) => (await window.pico.invoke("sessions:list")).some((session) => session.id === id), s.id);
  if (!stillPresent) throw new Error("Deleting the container also deleted the session");
  console.log("inspected, stopped and deleted a container from the dashboard");
} catch (err) {
  ok = false;
  console.error("APPIMAGE SMOKE FAILED", err);
  await page.screenshot({ path: join(outDir, "appimage-fail.png") }).catch(() => undefined);
} finally {
  await installation.cleanup(app);
  console.log(ok ? "APPIMAGE OK" : "APPIMAGE FAILED");
  process.exitCode = ok ? 0 : 1;
}
