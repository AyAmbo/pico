// Full feature tour: exercises the main flows against the real app and captures screenshots.
//   xvfb-run -a node tools/e2e/tour.mjs <scratchDir> <outDir>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isIPv4 } from "node:net";
import { getServers } from "node:dns";
import { launch, mockLan, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const [scratch, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const mock = new URL(process.env.MOCK_URL);
const resolver = process.env.MOCK_DNS || getServers().find(isIPv4);
if ((!isIPv4(mock.hostname) && mock.hostname !== "host.containers.internal") || mock.protocol !== "http:" || mock.pathname !== "/v1" || !isIPv4(resolver))
  throw new Error("Tour needs an HTTP mock at an IPv4 address or host.containers.internal under /v1 and an IPv4 MOCK_DNS.");
const installation = testInstallation(scratch);
const dataDir = installation.data;
const grantDir = join(dataDir, "..", "demo-project");
mkdirSync(join(grantDir, "src"), { recursive: true });
writeFileSync(join(grantDir, "README.md"), "# demo project\n");
writeFileSync(join(grantDir, "src", "main.py"), "print('hello')\n");
prepareDataDir(dataDir, { mockUrl: process.env.MOCK_URL, extraProfiles: ["Work"] });

const { app, page } = await launch(installation, process.argv[4]);
const results = [];
const check = (name, ok, info = "") => {
  results.push({ name, ok, info });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${info}`);
};
const shot = async (n) => {
  await sleep(350);
  // Demo labels only. Replace host-specific text before capture, leaving all test data on disk intact.
  if (["access", "container", "profiles"].includes(n)) {
    await page.evaluate(
      ({ folder, checkout }) => {
        const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (text.nextNode()) {
          const node = text.currentNode;
          const clean = node.data
            .replaceAll(folder + "/", "")
            .replaceAll(checkout + "/", "AppImage/")
            .replace(/^\/(?:run|var\/lib)\/containers\/storage\/.+$/, "Podman · private mount")
            .replace(/pico-[a-f0-9]+-p1personal-[a-f0-9]+/g, "pico-demo-personal-workspace")
            .replace(/\/sessions\/[a-f0-9-]+\//g, "/sessions/demo/");
          if (clean !== node.data) node.data = clean;
        }
      },
      { folder: installation.dir, checkout: process.cwd() },
    );
  }
  await page.screenshot({ path: join(outDir, `${n}.png`) });
};
const inv = (ch, p) => page.evaluate(([c, x]) => window.pico.invoke(c, x), [ch, p]);
const status = async (id) => (await inv("sessions:list")).find((s) => s.id === id);
const waitStatus = async (id, want, ms = 120_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const s = await status(id);
    if (want.includes(s?.status)) return s;
    await sleep(300);
  }
  return status(id);
};
const open = async (id) => {
  await page.evaluate(() => 0);
  await page
    .locator(`.s-item[title^="${(await status(id)).title.replace(/"/g, '\\"')}"]`)
    .first()
    .click();
  await sleep(400);
};
const send = async (text, key = "Enter") => {
  await page.fill(".composer textarea", text);
  await page.keyboard.press(key);
};
page.on("console", (m) => m.type() === "error" && console.log("[renderer error]", m.text()));
page.on("pageerror", (e) => console.log("[pageerror]", e.message, (e.stack ?? "").slice(0, 1200)));

try {
  await page.setViewportSize({ width: 1440, height: 900 });
  // ------------------------------------------------------------ session 1: rich chat
  await inv("app:setSettings", { chatDisplay: "detailed", sessionStartup: "on-open" });
  const s1 = await inv("sessions:create", { title: "Refactor the auth module" });
  await open(s1.id);
  await waitStatus(s1.id, ["idle", "error"], 300_000);
  check("session starts in container", (await status(s1.id)).status === "idle", (await status(s1.id)).statusDetail ?? "");
  await page.fill(".composer textarea", "/");
  await sleep(500);
  await shot("slash-menu");
  check("slash menu lists built-in commands", (await page.locator(".popup-item").count()) > 10);
  const pop = await page.locator(".popup").boundingBox();
  check(
    "slash menu is visible (not clipped)",
    !!pop && pop.y >= 0 && pop.height > 100 && (await page.locator(".popup-item").first().isVisible()),
    JSON.stringify(pop),
  );
  await page.keyboard.press("Escape");
  await send("Give me a plan for the auth refactor");
  await page.waitForSelector(".metrics-line", { timeout: 60_000 });
  await send("list files please");
  await page.waitForFunction(() => document.querySelectorAll(".metrics-line").length >= 3, null, { timeout: 60_000 });
  await send("write the notes");
  await page.waitForFunction(() => document.querySelectorAll(".metrics-line").length >= 5, null, { timeout: 60_000 });
  await waitStatus(s1.id, ["finished"]);
  // thinking block present
  check("thinking block rendered", (await page.locator(".thinking").count()) > 0);
  await page.locator(".tool-head").last().click();
  await shot("chat-tools");

  // edit a prompt -> branch switcher
  const firstUser = page.locator(".msg.user").first();
  await firstUser.hover();
  await firstUser.locator('[aria-label="Edit message"]').click();
  await page.fill(".user-edit textarea", "Give me a plan for the auth refactor, but shorter");
  await page.click(".user-edit .btn.primary");
  await waitStatus(s1.id, ["running"], 10_000);
  await waitStatus(s1.id, ["finished"]);
  await page
    .locator(".branch-sw")
    .first()
    .waitFor({ state: "visible", timeout: 5000 })
    .catch(() => {});
  check("edit creates a branch", (await page.locator(".branch-sw").count()) > 0);
  await page.evaluate(() => document.querySelector(".chat-scroll")?.scrollTo(0, 0));
  await shot("chat");
  await inv("app:setSettings", { theme: "light" });
  await shot("chat-light");
  await inv("app:setSettings", { theme: "dark" });

  // ------------------------------------------------------------ approvals
  const tree = await inv("policy:get", { sessionId: s1.id });
  await inv("policy:setOverride", { sessionId: s1.id, override: { ...(tree.override ?? {}), tools: { bash: "ask" } } });
  await send("please run the tests");
  await page.waitForSelector(".dock-card.approval", { timeout: 60_000 });
  check("approval card shown for ask tool", true);
  check("status waiting while approval pending", (await status(s1.id)).status === "waiting");
  await shot("approval");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".approval-json", { timeout: 3000 });
  check("Enter opens details without granting the request", (await status(s1.id)).status === "waiting");
  await page.getByRole("button", { name: "Hide details" }).click();
  await page.click('.dock-card.approval >> text="Allow once"');
  await waitStatus(s1.id, ["finished"]);
  check("tool runs after approval", (await status(s1.id)).status === "finished");
  // deny path
  await send("run it again");
  await page.waitForSelector(".dock-card.approval", { timeout: 60_000 });
  // smallest window at 200 % UI scale with an approval pending: pico limits the enlargement so
  // the approval and Send both stay visible
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h]);
    await page.setViewportSize({ width: w, height: h });
  };
  await resize(720, 480);
  await inv("app:setSettings", { uiScale: 2 });
  await sleep(800);
  const vp = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  const inView = (b) => !!b && b.y >= 0 && b.y + b.height <= vp[1] && b.x >= 0 && b.x + b.width <= vp[0];
  const sendBox = await page.locator('[aria-label="Send"]').first().boundingBox();
  const allowBox = await page.locator('.dock-card.approval >> text="Allow once"').boundingBox();
  check("Send and the approval stay visible at 200% in the smallest window", inView(sendBox) && inView(allowBox), JSON.stringify({ vp, sendBox, allowBox }));
  const transcript = await page.locator(".chat-scroll-wrap").boundingBox();
  const navigator = await page.locator(".chat-navigator").boundingBox();
  const jump = await page
    .locator(".jump-bottom")
    .boundingBox({ timeout: 500 })
    .catch(() => null);
  const inside = (b) => !b || (transcript && b.y >= transcript.y && b.y + b.height <= transcript.y + transcript.height + 1);
  check("Transcript controls stay clear of the timer and session tabs", inside(navigator) && inside(jump));
  await shot("zoom200-approval");
  check("sidebar does not cover the session after becoming narrow", (await page.locator(".sb-backdrop").count()) === 0);
  await resize(1280, 880);
  await inv("app:setSettings", { chatFontSize: 24 });
  await sleep(500);
  const requestVisible = await page.locator(".approval").evaluate((card) =>
    [".row b", ".approval-sum", ".btn.primary"].every((sel) => {
      const el = card.querySelector(sel);
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    }),
  );
  check("Large text keeps the tool name, request and approval visible", requestVisible);
  await resize(1440, 900);
  await inv("app:setSettings", { chatFontSize: 15 });
  for (const overlay of [".side-chat", ".sidebar"]) {
    if (overlay === ".side-chat") await page.locator(".side-open").click();
    else await page.keyboard.press("Control+k");
    const panel = page.locator(overlay);
    await panel
      .locator(overlay === ".side-chat" ? "textarea" : "input")
      .first()
      .focus();
    await page.locator(".approval .btn.primary").evaluate((el) => el.focus());
    const insidePanel = () => panel.evaluate((el) => el.contains(document.activeElement));
    let contained = await insidePanel();
    for (let i = 0; i < 18 && contained; i++) {
      await page.keyboard.press("Tab");
      contained = await insidePanel();
    }
    check(`${overlay} keeps keyboard focus away from the covered approval`, contained);
    if (overlay === ".side-chat") await page.locator(".side-open").click();
    else await page.keyboard.press("Control+b");
    await sleep(350);
  }
  await inv("app:setSettings", { uiScale: 1 });
  await inv("app:setSettings", { sidebarCollapsed: false });
  await sleep(500);
  await page.click('.dock-card.approval >> text="Deny"');
  await waitStatus(s1.id, ["finished"]);
  // the denied call's result arrives with the transcript: wait for it to render
  const deniedCard = await page.waitForSelector(".tool-card.error", { timeout: 15_000 }).catch(() => null);
  check("denied tool reported as error", !!deniedCard);

  // ------------------------------------------------------------ grants
  const t2 = await inv("grants:add", { sessionId: s1.id, hostPath: grantDir, mode: "ro" });
  check(
    "grant added",
    t2.effective.grants.some((g) => g.hostPath === grantDir),
  );
  await waitStatus(s1.id, ["idle", "finished"], 60_000);
  await sleep(4000);
  const ci = await inv("session:containerInfo", { sessionId: s1.id });
  check(
    "grant mounted read-only",
    ci.mounts.some((m) => m.destination === "/grants/demo-project" && m.mode === "ro"),
    ci.state,
  );
  const ls = await inv("session:bash", {
    sessionId: s1.id,
    command: "ls /grants/demo-project && touch /grants/demo-project/x 2>&1; echo rc=$?",
    excludeFromContext: true,
    requestId: "b1",
  });
  check("grant readable, not writable", ls.output.includes("README.md") && /rc=1|Read-only/.test(ls.output), ls.output.replace(/\n/g, " | "));
  await page.click('.tab:has-text("Access")');
  await shot("access");
  await page.click('.tab:has-text("Permissions")');
  await sleep(500);
  await shot("permissions");
  await page.click('.tab:has-text("Files")');
  await sleep(600);
  const notes = page.locator('.file-row:has-text("notes.md")');
  if (await notes.count()) await notes.first().click();
  await shot("files");
  check("workspace shows file written by agent", (await notes.count()) > 0);

  // remove grant -> unmounted; the call returns only once the old container is confirmed stopped
  await inv("grants:remove", { sessionId: s1.id, grantId: t2.effective.grants.find((g) => g.hostPath === grantDir).id });
  const ciNow = await inv("session:containerInfo", { sessionId: s1.id });
  check(
    "grant removal is confirmed before the call returns",
    !(ciNow.state === "running" && ciNow.mounts.some((m) => m.destination === "/grants/demo-project")),
    ciNow.state,
  );
  await sleep(6000);
  const ci2 = await inv("session:containerInfo", { sessionId: s1.id });
  check("grant removal unmounts", !ci2.mounts.some((m) => m.destination === "/grants/demo-project"), ci2.state);

  // ------------------------------------------------------------ LAN-only session
  const s2 = await inv("sessions:create", { title: "LAN-only experiment" });
  // a hostile PATH must not affect the privileged launch wrapper
  const lan = mockLan(mock);
  if (lan.lanSubnets) lan.lanSubnets.push(resolver + "/32");
  await inv("container:setOverride", { sessionId: s2.id, override: { ...lan, env: { PATH: "/workspace/evil:/usr/bin:/bin" } } });
  await open(s2.id);
  await waitStatus(s2.id, ["idle", "error"], 120_000);
  const net = await inv("session:bash", {
    sessionId: s2.id,
    command:
      "curl -sS -m 6 -o /dev/null -w 'inet=%{http_code}' https://example.com 2>&1; echo; curl -sS -m 6 -o /dev/null -w 'lan=%{http_code}' " +
      mock.origin +
      "/v1/models 2>&1; echo; getent hosts example.com >/dev/null 2>&1; echo dns=$?; " +
      // the LAN router's resolver forwards to the internet: it must be unreachable too
      `timeout 8 /usr/local/bin/node -e "const r=new (require('dns').Resolver)({timeout:2500,tries:1});r.setServers(['${resolver}']);r.resolve4('example.com',(e)=>{console.log('routerdns='+(e?e.code:'ok'));process.exit(0)})"`,
    excludeFromContext: true,
    requestId: "b2",
  });
  check("LAN-only blocks internet", !/inet=200/.test(net.output), net.output.replace(/\n/g, " | "));
  check("LAN-only reaches LAN", /lan=200/.test(net.output));
  check("LAN-only has no DNS (no lookups relayed beyond the LAN)", /dns=[1-9]/.test(net.output), net.output.replace(/\n/g, " | "));
  check("LAN-only blocks DNS on LAN resolvers too", /routerdns=/.test(net.output) && !/routerdns=ok/.test(net.output), net.output.replace(/\n/g, " | "));
  const esc = await inv("session:bash", {
    sessionId: s2.id,
    command: "/usr/sbin/iptables -F OUTPUT 2>&1; echo rc=$?",
    excludeFromContext: true,
    requestId: "b3",
  });
  // must fail for lack of privilege (not because iptables is missing from PATH)
  check(
    "agent cannot change firewall",
    /rc=[1-9]/.test(esc.output) && /Permission denied|not permitted|must be root/i.test(esc.output),
    esc.output.replace(/\n/g, " | "),
  );
  const before = readFileSync(join(dataDir, "profiles", "personal", "agent", "models.json"), "utf8");
  await inv("session:bash", {
    sessionId: s2.id,
    command: "echo '{}' > /pico/agent/models.json; echo planted > /pico/agent/extensions-evil.ts; echo done",
    excludeFromContext: true,
    requestId: "b4",
  });
  const after = readFileSync(join(dataDir, "profiles", "personal", "agent", "models.json"), "utf8");
  // undo the attempt inside this container's copy-on-write view (keeps later screenshots clean)
  await inv("session:bash", {
    sessionId: s2.id,
    command: `echo ${Buffer.from(before).toString("base64")} | base64 -d > /pico/agent/models.json; rm -f /pico/agent/extensions-evil.ts`,
    excludeFromContext: true,
    requestId: "b4b",
  });
  const apt = await inv("session:bash", {
    sessionId: s2.id,
    command: "test -w /var/lib/dpkg && test -w /usr/bin && test ! -w /etc/hosts && apt-get --version | head -1",
    excludeFromContext: true,
    requestId: "b5",
  });
  check("LAN-mode APT paths are writable and the hosts file is protected", /^apt /m.test(apt.output), apt.output.replace(/\n/g, " | "));
  check(
    "session cannot modify the shared profile config",
    before === after && !existsSync(join(dataDir, "profiles", "personal", "agent", "extensions-evil.ts")),
  );
  await send("Hello from a LAN-only container");
  await waitStatus(s2.id, ["finished"], 60_000);
  check("model on LAN works in LAN-only mode", (await status(s2.id)).status === "finished");
  await page.click('.tab:has-text("Container")');
  await sleep(800);
  await shot("container");

  // ------------------------------------------------------------ live terminal
  await page.click('.tab:has-text("Conversation")');
  await page.click('.segmented button:has-text("Terminal")');
  await page.waitForSelector(".xterm", { timeout: 60_000 });
  await sleep(5000);
  check("terminal shares the session", (await status(s2.id)).driver === "shared");
  await shot("terminal");
  await page.click('.segmented button:has-text("Chat")');
  await sleep(3000);
  check("chat shares the session", (await status(s2.id)).driver === "shared");

  // ------------------------------------------------------------ interrupt & pause states
  const s3 = await inv("sessions:create", { title: "Long running analysis" });
  await open(s3.id);
  await waitStatus(s3.id, ["idle"], 120_000);
  await send("count slowly please");
  await waitStatus(s3.id, ["running"], 30_000);
  await sleep(1500);
  await inv("session:pause", { sessionId: s3.id });
  check("pause freezes session", (await status(s3.id)).status === "paused");
  await inv("session:resume", { sessionId: s3.id });
  await sleep(800);
  // Esc interrupts from any tab of the session (here: Files)
  await page.click('.s-tabs .tab:has-text("Files")');
  await sleep(300);
  await page.keyboard.press("Escape");
  await waitStatus(s3.id, ["interrupted"], 20_000);
  check("Esc in the Files tab interrupts the run", (await status(s3.id)).status === "interrupted", (await status(s3.id)).status);
  await page.click('.s-tabs .tab:has-text("Conversation")');
  await sleep(300);

  const s4 = await inv("sessions:create", { title: "Write release notes" });
  await open(s4.id);
  await waitStatus(s4.id, ["idle"], 120_000);
  await send("count slowly to two hundred");
  await waitStatus(s4.id, ["running"], 30_000);
  // revoking access during a run applies immediately (interrupts)
  const tg = await inv("grants:add", { sessionId: s4.id, hostPath: grantDir, mode: "ro" });
  for (let i = 0; i < 40 && (await status(s4.id)).pendingMountChange; i++) await sleep(500);
  await waitStatus(s4.id, ["idle", "finished", "interrupted"], 30_000);
  await send("count slowly to two hundred");
  await waitStatus(s4.id, ["running"], 30_000);
  await inv("grants:remove", { sessionId: s4.id, grantId: tg.effective.grants.find((g) => g.hostPath === grantDir).id });
  for (let i = 0; i < 60 && (await status(s4.id)).pendingMountChange; i++) await sleep(500);
  const ciR = await inv("session:containerInfo", { sessionId: s4.id });
  check("revoking access mid-run unmounts immediately", !ciR.mounts.some((m) => m.destination === "/grants/demo-project"), (await status(s4.id)).status);
  await waitStatus(s4.id, ["idle", "interrupted", "finished"], 30_000);
  await send("count slowly to two hundred");
  await waitStatus(s4.id, ["running"], 30_000);
  // access change during a run → applied when the run ends
  await inv("grants:add", { sessionId: s4.id, hostPath: grantDir, mode: "ro" });
  check("grant during a run is pending", (await status(s4.id)).pendingMountChange === true);
  const s5 = await inv("sessions:create", { title: "Old spike: websocket client" });
  await inv("session:update", { sessionId: s5.id, patch: { archived: true } });
  const s6 = await inv("sessions:create", { title: "Investigate flaky CI" });
  await inv("session:update", { sessionId: s6.id, patch: { pinned: true } });
  // fork from first session
  const forked = await inv("session:clone", { sessionId: s1.id });
  check("fork/clone creates a session", !!forked?.id);
  await open(s4.id);
  await sleep(1500);
  await inv("app:setSettings", { archivedExpanded: true });
  await sleep(500);
  await shot("sidebar-states");
  // reading an archived conversation must not start it
  await open(s5.id);
  await sleep(3000);
  check("viewing an archived session does not start it", (await status(s5.id)).status === "stopped", (await status(s5.id)).status);
  // a host session from elsewhere (e.g. an imported profile) needs an approval on this computer
  await inv("app:setSettings", { allowHostSessions: true });
  const hostId = "imported-host-session";
  const hostDir = join(dataDir, "profiles", "personal", "sessions", hostId);
  mkdirSync(join(hostDir, "pi"), { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(
    join(hostDir, "session.json"),
    JSON.stringify({
      id: hostId,
      title: "Imported host session",
      titleIsAuto: false,
      createdAt: now,
      updatedAt: now,
      archived: false,
      pinned: false,
      runtime: "host",
      unread: false,
      policyOverride: {},
      containerOverride: {},
    }),
  );
  await inv("session:update", { sessionId: s6.id, patch: { pinned: true } }); // refreshes the sidebar list
  await sleep(500);
  await open(hostId);
  await sleep(2500);
  const hs = await status(hostId);
  check(
    "imported host session waits for approval on this computer",
    hs.hostApproved === false && hs.status === "stopped" && (await page.locator('button:has-text("Allow on this computer")').count()) === 1,
    hs.status,
  );
  await shot("host-approval");
  await inv("session:delete", { sessionId: hostId, permanent: true });
  await inv("app:setSettings", { allowHostSessions: false });
  // The slow reply can finish while we visit other sessions. Stop would
  // cancel the restart that applies the new grant.
  const deadline = Date.now() + 60_000;
  while ((await status(s4.id)).pendingMountChange && Date.now() < deadline) await sleep(300);
  const ci4 = await inv("session:containerInfo", { sessionId: s4.id });
  check(
    "pending access change applied after the run",
    !(await status(s4.id)).pendingMountChange && ci4.mounts.some((m) => m.destination === "/grants/demo-project" && m.mode === "ro"),
    ci4.state,
  );

  // file grant
  const notesFile = join(grantDir, "README.md");
  await inv("grants:add", { sessionId: s2.id, hostPath: notesFile, mode: "ro" });
  for (let i = 0; i < 30 && (await status(s2.id)).pendingMountChange; i++) await sleep(500);
  await sleep(1500);
  const fg = await inv("session:bash", { sessionId: s2.id, command: "cat /grants/README.md", excludeFromContext: true, requestId: "b6" });
  check("single-file grant is mounted", fg.output.includes("demo project"), fg.output.slice(0, 80));

  // local extension package (copied into the profile and installed in the sandbox)
  const extDir = join(dataDir, "..", "demo-ext");
  mkdirSync(extDir, { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "pico-demo-ext", version: "1.0.0", keywords: ["pi-package"], pi: { extensions: ["./ext.ts"] } }),
  );
  writeFileSync(
    join(extDir, "ext.ts"),
    'export default function (pi: any) { pi.registerCommand("demo-hello", { description: "Say hello", handler: async (_a: string, ctx: any) => ctx.ui.notify("hello from demo") }); }\n',
  );
  mkdirSync(join(extDir, "node_modules"), { recursive: true });
  mkdirSync(join(extDir, ".git"), { recursive: true });
  writeFileSync(join(extDir, "node_modules", "test-fixture"), "This must stay in the source folder.\n");
  writeFileSync(join(extDir, ".git", "test-fixture"), "This must stay in the source folder.\n");
  const inst = await inv("packages:install", { source: `${extDir}/` });
  check("local extension installs into the profile", inst.ok, inst.message?.slice(-200));
  const copied = join(dataDir, "profiles", "personal", "agent", "local-packages", "demo-ext");
  check(
    "folder installs skip node_modules and Git metadata with a trailing slash",
    !existsSync(join(copied, "node_modules")) && !existsSync(join(copied, ".git")),
  );
  const tree3 = await inv("policy:get", { sessionId: null });
  check(
    "installed extension appears in the permission tree",
    tree3.inventory.extensions.some((e) => e.label.includes("pico-demo-ext")),
  );

  // ------------------------------------------------------------ sandboxed profile tooling
  const provs = await inv("providers:list");
  check(
    "model listing (sandboxed) sees the LAN models",
    provs.some((p) => p.id === "lan" && p.modelCount === 2),
    JSON.stringify(provs.filter((p) => p.modelCount)),
  );
  const pk = await inv("packages:list", { checkUpdates: false });
  check("package listing (sandboxed) works", Array.isArray(pk));
  const { lstatSync } = await import("node:fs");
  check("credentials are a shared symlinked file", lstatSync(join(dataDir, "profiles", "personal", "agent", "auth.json")).isSymbolicLink());

  // ------------------------------------------------------------ metrics, pages, themes
  for (let i = 0; i < 4; i++) {
    await open(s2.id);
    await send(`Plan number ${i}: ${"details ".repeat(200 * (i + 1))}`);
    await waitStatus(s2.id, ["finished"], 60_000);
  }
  await page.click('[aria-label="Metrics"]');
  await sleep(1200);
  await shot("metrics");
  await page.getByRole("button", { name: "Containers", exact: true }).click();
  await page.getByRole("article").first().waitFor();
  await sleep(1800);
  await shot("containers");
  await page.click('[aria-label="Extensions"]');
  await page.locator(".ext-card").filter({ hasText: "demo-ext" }).first().waitFor({ timeout: 60_000 });
  await shot("extensions");
  await page.click('[aria-label="Settings"]');
  await sleep(600);
  await shot("settings-appearance");
  await inv("app:setSettings", { theme: "light" });
  await page.evaluate(() => window.pico.invoke("app:state").then((s) => document.documentElement.dataset.theme));
  await page.click('.settings-nav button:has-text("Appearance")');
  await sleep(800);
  await shot("settings-light");
  await page.click('.settings-nav button:has-text("Containers")');
  await sleep(800);
  await shot("settings-containers");
  await open(s2.id);
  await sleep(1200);
  await inv("app:setSettings", { lightShade: 0.6 });
  await sleep(500);
  await shot("chat-light-grey");
  await inv("app:setSettings", { theme: "dark", darkShade: 0.55, lightShade: 0 });
  await sleep(500);
  await shot("chat-dark-grey");
  await inv("app:setSettings", { darkShade: 0 });
  await page.click(".profile-btn");
  await page.click('.menu-item:has-text("Manage profiles")');
  await sleep(600);
  await shot("profiles");
  // small window / zoom
  await page.setViewportSize({ width: 900, height: 700 });
  await open(s1.id);
  await sleep(800);
  await shot("narrow");
  await inv("app:setSettings", { uiScale: 1.5 });
  await sleep(800);
  await shot("zoom150");
  await inv("app:setSettings", { uiScale: 1, sidebarCollapsed: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(600);
  await shot("sidebar-collapsed");
  await inv("app:setSettings", { sidebarCollapsed: false });
} catch (err) {
  console.error("TOUR FAILED", err);
  check("tour completed", false, String(err).slice(0, 300));
  await page.screenshot({ path: join(outDir, "zz-failure.png") });
} finally {
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
  if (results.some((r) => !r.ok)) process.exitCode = 1;
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
  await installation.cleanup(app);
}
