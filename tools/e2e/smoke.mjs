// Smoke test: start pico, create a container session, chat, run a tool, check metrics.
//   xvfb-run -a node tools/e2e/smoke.mjs <scratchDir> <outDir> [host|container]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const [scratch, outDir, runtime = "container"] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const installation = testInstallation(scratch);
const dataDir = installation.data;
prepareDataDir(dataDir, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation);
const shot = (n) => page.screenshot({ path: join(outDir, `${n}.png`) });
page.on("console", (m) => m.type() === "error" && console.log("[renderer error]", m.text()));
try {
  await sleep(1500);
  await shot("01-welcome");
  if (runtime === "host") {
    await page.evaluate(() => window.pico.invoke("app:setSettings", { allowHostSessions: true }));
  }
  await page.evaluate(() => window.pico.invoke("app:setSettings", { chatDisplay: "detailed" }));
  const s = await page.evaluate((rt) => window.pico.invoke("sessions:create", { runtime: rt }), runtime);
  await page.evaluate(() => 0);
  await page.click(`.s-item >> nth=0`);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  console.log("session", s.id);
  await page.waitForSelector(".composer textarea:not([disabled])", { timeout: 300_000 });
  // wait until started (idle) — image build may take a while
  for (let i = 0; i < 600; i++) {
    const st = await page.evaluate((id) => window.pico.invoke("sessions:list").then((l) => l.find((x) => x.id === id)?.status), s.id);
    if (st === "idle" || st === "error") {
      console.log("status", st);
      break;
    }
    await sleep(1000);
  }
  await shot("02-session-empty");
  await page.fill(".composer textarea", "Give me a plan for a small feature");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".metrics-line", { timeout: 120_000 });
  await sleep(800);
  await shot("03-chat-markdown");
  await page.fill(".composer textarea", "please run something");
  await page.keyboard.press("Enter");
  await sleep(500);
  await page.waitForFunction(() => document.querySelectorAll(".metrics-line").length >= 3, null, { timeout: 120_000 });
  await sleep(800);
  await shot("04-chat-tool");
  const list = await page.evaluate(() => window.pico.invoke("sessions:list"));
  console.log(
    JSON.stringify(
      list.map((x) => ({ id: x.id, title: x.title, status: x.status, driver: x.driver, detail: x.statusDetail })),
      null,
      1,
    ),
  );
} catch (err) {
  console.error("SMOKE FAILED", err);
  await shot("99-failure");
  process.exitCode = 1;
} finally {
  await installation.cleanup(app);
}
