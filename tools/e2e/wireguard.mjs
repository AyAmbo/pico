// Isolated installation. The unreachable test peer is on the helper's own loopback.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const image = process.argv[2];
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const conf = join(installation.dir, "Office VPN.conf");
writeFileSync(
  conf,
  `[Interface]
PrivateKey = ${randomBytes(32).toString("base64")}
Address = 10.77.15.2/32, fd00::2/128
DNS = 10.77.15.1, 10.77.15.3, fd00::1, fd00::3
[Peer]
PublicKey = ${randomBytes(32).toString("base64")}
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = 127.0.0.1:51820
`,
  { mode: 0o600 },
);
let app, page;
const open = async (flags = []) => {
  ({ app, page } = await launch(installation, image, flags));
  page.setDefaultTimeout(20000);
  await button("Settings").waitFor();
};
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const button = (name) => page.getByRole("button", { name, exact: true });
const toggle = (name) => page.getByRole("switch", { name, exact: true });
const wait = async (test) => {
  for (let n = 0; n < 150; n++) {
    if (await test()) return;
    await sleep(200);
  }
  throw Error("Condition was not met.");
};
const layouts = async (label, selector) => {
  for (const [uiScale, theme] of [
    [1, "dark"],
    [1.4, "light"],
    [2, "dark"],
  ]) {
    await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale > 1 });
    await sleep(300);
    await (label === "appearance" ? toggle("Hardware acceleration") : page.locator(selector).first()).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const overflow = await page
      .locator(selector + ",.settings-layout,.page,.card,.view-scroll,.dns-results,.dns-result,.dns-checks,.dns-settings,.env-row")
      .evaluateAll((els) => els.filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => [e.className, e.scrollWidth, e.clientWidth]));
    assert.deepEqual(overflow, [], label + " " + uiScale + " " + JSON.stringify(overflow));
    if (process.env.PICO_DNS_SHOTS) {
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(process.env.PICO_DNS_SHOTS, label + "-" + uiScale + ".png"), Buffer.from(png, "base64"));
    }
  }
  await call("app:setSettings", { uiScale: 1, theme: "dark", sidebarCollapsed: false });
};
try {
  await open();
  assert.equal((await call("app:state")).info.accelerationAtLaunch, true);
  await page.keyboard.press("Control+,");
  await toggle("Hardware acceleration").click();
  await page.getByText(/quit and reopen pico/).waitFor();
  await wait(async () => !(await call("app:state")).settings.hardwareAcceleration);
  await layouts("appearance", ".setting-row");
  await app.close();
  await open();
  assert.equal((await call("app:state")).info.accelerationAtLaunch, false);
  assert.equal((await call("app:state")).info.gpuDisabledByFlag, false);
  assert.equal(await app.evaluate(({ app }) => app.isHardwareAccelerationEnabled()), false);
  await page.keyboard.press("Control+,");
  await toggle("Hardware acceleration").click();
  await wait(async () => (await call("app:state")).settings.hardwareAcceleration);
  await app.close();
  await open(["--disable-gpu"]);
  const st = await call("app:state");
  assert.equal(st.settings.hardwareAcceleration, true);
  assert.equal(st.info.gpuDisabledByFlag, true);
  assert.equal(await app.evaluate(({ app }) => app.isHardwareAccelerationEnabled()), false);
  console.log("Graphics preference survived a restart. --disable-gpu overrode it without changing it.");
  const vpn = await call("container:importWireGuard", { path: conf });
  assert.equal(vpn.dns.length, 4);
  assert.deepEqual(Object.keys(vpn).sort(), ["defaultDns", "dns", "id", "ipv6", "name"]);
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "Containers", exact: true }).click();
  await page.getByRole("radio", { name: "WireGuard", exact: true }).click();
  await page.getByLabel("WireGuard configuration", { exact: true }).selectOption(vpn.id);
  const primary = page.getByLabel("Primary DNS", { exact: true });
  await primary.waitFor();
  assert.equal(await primary.inputValue(), "vpn");
  assert.equal(await toggle("Automatic fallback").getAttribute("aria-checked"), "false");
  await primary.selectOption("custom");
  const input = page.getByLabel("Primary DNS addresses");
  await input.fill("not-an-address");
  assert.equal(await button("Apply DNS").isDisabled(), true);
  await input.fill("10.77.15.1, fd00::1");
  await toggle("Automatic fallback").click();
  await page.getByLabel("Backup DNS", { exact: true }).selectOption("google");
  await layouts("dns", ".vpn-dns");
  await button("Apply DNS").click();
  await wait(async () => (await call("container:getDefaults")).wireGuardDns.fallback?.provider === "google");
  const { id: sessionId } = await call("sessions:create", { title: "Network check" });
  await call("container:setOverride", { sessionId, override: { wireGuardDns: { primary: { provider: "vpn" }, fallback: null } } });
  await page.locator(".s-item").filter({ hasText: "Network check" }).first().click();
  await button("Container").click();
  await wait(async () => await button("Test connection").isEnabled());
  assert.equal(await primary.inputValue(), "vpn");
  await button("Test connection").click();
  await page.locator(".dns-results").waitFor({ timeout: 26000 });
  assert.equal(await page.locator(".dns-result").count(), 4);
  assert.match(await page.locator(".dns-results").innerText(), /No VPN handshake/);
  await layouts("report", ".vpn-dns");
  await primary.selectOption("cloudflare");
  await button("Apply DNS").click();
  const info = () => call("session:containerInfo", { sessionId });
  await wait(async () => {
    const r = await info();
    return r.effectiveConfig.wireGuardDns.primary.provider === "cloudflare" && r.state === "running" && !r.pending;
  });
  const result = await call("session:bash", { sessionId, command: "cat /etc/resolv.conf", excludeFromContext: true, requestId: "dnstest" });
  assert.match(result.output, /nameserver 1\.1\.1\.1/);
  assert.match(result.output, /nameserver 1\.0\.0\.1/);
  assert.doesNotMatch(result.output, /10\.77\.15\.1/);
  assert.equal((await call("container:getDefaults")).wireGuardDns.primary.provider, "custom");
  console.log("WireGuard defaults, per-session overrides, validation, four DNS checks, failed tunnel and responsive layouts verified.");
} finally {
  await installation.cleanup(app);
}
