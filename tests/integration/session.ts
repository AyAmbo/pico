import { randomBytes } from "node:crypto";
import { ModelService } from "../../src/main/sessions/model-service";
import { mkdirSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import { defaultPolicy } from "@shared/policy";
import { ImageService } from "../../src/main/container/image";
import { Podman } from "../../src/main/container/podman";
import { ContainerRuntime } from "../../src/main/container/runtime";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { buildLaunchPlan, type LaunchInput } from "../../src/main/sessions/launch";
import { agentView, modelChannel } from "../../src/main/sessions/session-files";
import { ensureSessionDirs, sessionPaths } from "../../src/main/sessions/layout";

/** Exercise the real session launch path with an empty temporary profile and no provider credentials. */
export async function testSession() {
  const podman = new Podman();
  const image = new ImageService(podman, resolve("resources/container"));
  if (!(await image.ready())) {
    const built = await image.build("slirp4netns", () => {});
    expect(built.ok, built.log).toBe(true);
  }
  const root = mkdtempSync(join(tmpdir(), "pico-network-"));
  const ownerTag = randomBytes(8).toString("hex");
  const runtime = new ContainerRuntime(podman, ownerTag);
  const paths = sessionPaths(root, "test");
  ensureSessionDirs(paths);
  const agentDirHost = join(root, "agent");
  const piRoot = join(root, "runtime");
  const bridgeDirHost = join(root, "bridge");
  for (const dir of [join(agentDirHost, "credentials"), agentView(paths), modelChannel(paths), piRoot, bridgeDirHost]) mkdirSync(dir, { recursive: true });
  const input = (overrides: Partial<LaunchInput>): LaunchInput => ({
    runtime: "container",
    sessionId: "test",
    profileId: "profile",
    ownerTag,
    paths,
    agentDirHost,
    piRoot,
    bridgeDirHost,
    policy: defaultPolicy(),
    activeGrants: [],
    container: DEFAULT_CONTAINER,
    resources: { extensions: [], skills: [], prompts: [], installFailures: [], scannedAt: "test" },
    piPackageRel: ".",
    image: image.tag(),
    networkBackend: "slirp4netns",
    lanSubnets: [],
    allowHosts: [],
    hostEntries: [],
    execUser: null,
    hostExecPath: "",
    ...overrides,
  });
  const plan = (overrides: Partial<LaunchInput>) => buildLaunchPlan(input(overrides), []);
  // Exercise the real isolated service with a tiny SDK stand-in. No dependency
  // on a seed, a paid account, public DNS or a remote inference server.
  const checkService = async (launch: ReturnType<typeof plan>, urls: string[] = []) => {
    for (const file of ["model-service.mjs", "model-errors.mjs"]) copyFileSync(resolve("resources/bridge", file), join(bridgeDirHost, file));
    mkdirSync(join(piRoot, "dist"), { recursive: true });
    writeFileSync(
      join(piRoot, "dist/index.js"),
      `
      exports.ModelRuntime={create:async()=>({
        getError:()=>undefined,
        getAvailableSnapshot:()=>[{provider:"fixture",id:"demo"}],
        dispose:async()=>{},
        async *streamSimple(){
          const hosts=require("fs").readFileSync("/etc/hosts","utf8");
          const results=await Promise.all(${JSON.stringify(urls)}.map(async u=>{
            try{return (await fetch(u,{signal:AbortSignal.timeout(2500)})).status}catch{return 0}
          }));
          yield {type:"done",results,privateHost:hosts.includes("private-model.example")};
        }
      })};
    `,
    );
    const service = new ModelService(podman);
    try {
      await service.start((await podman.locate())!, launch, input({}), "fixture/demo");
      const response = await inside(
        "node",
        "-e",
        `
        const socket=require("net").connect("/pico/models/model.sock",()=>socket.write(JSON.stringify({type:"stream",key:"fixture/demo",messages:[]})+"\\n"));
        socket.pipe(process.stdout);
      `,
      );
      return JSON.parse(response);
    } finally {
      await service.close();
    }
  };
  const name = plan({}).containerName;
  const inside = async (...args: string[]) => {
    const result = await podman.exec(["exec", name, "/usr/local/bin/pico-run", ...args]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  };
  const cleanup = async () => {
    try {
      await runtime.remove(name);
      expect(await podman.listContainers(`pico.root=${ownerTag}`)).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  return { podman, runtime, plan, name, ownerTag, inside, checkService, cleanup, image: image.tag() };
}

// No public mirror required. Even the package's maintainer script must run with the reduced bounds.
export const buildProbe = `set -eu
mkdir -p /tmp/probe/DEBIAN /tmp/probe/usr/share/pico-apt-check
cat > /tmp/probe/DEBIAN/control <<'EOF'
Package: pico-apt-check
Version: 1.0
Architecture: all
Maintainer: Test <test@example.invalid>
Description: Disposable local install test
EOF
cat > /tmp/probe/DEBIAN/postinst <<'EOF'
#!/bin/sh
set -eu
grep CapBnd /proc/self/status > /usr/share/pico-apt-check/bounds
if /usr/sbin/iptables -S OUTPUT >/dev/null 2>&1; then exit 1; fi
EOF
chmod 755 /tmp/probe/DEBIAN/postinst
touch /tmp/probe/usr/share/pico-apt-check/installed
dpkg-deb --build /tmp/probe /tmp/pico-apt-check.deb`;
export const installProbe = `${buildProbe}
apt-get -y install /tmp/pico-apt-check.deb
test -e /usr/share/pico-apt-check/installed
cat /usr/share/pico-apt-check/bounds`;

export async function checkBounds(podman: Podman, name: string) {
  // Use raw exec too, so relying solely on pico-run to drop privileges cannot pass.
  const result = await podman.exec([
    "exec",
    name,
    "sh",
    "-ec",
    `
    grep -E ' /etc/hosts [^ ]+ ro,' /proc/self/mounts
    grep -E ' /etc/resolv.conf [^ ]+ ro,' /proc/self/mounts
    grep -E '^(CapBnd|NoNewPrivs)' /proc/1/status /proc/self/status /usr/share/pico-apt-check/bounds
  `,
  ]);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  const bounds = [...result.stdout.matchAll(/CapBnd:\s*([0-9a-f]+)/g)];
  expect(bounds).toHaveLength(3);
  for (const match of bounds) expect(Number.parseInt(match[1]!, 16) & ((1 << 12) | (1 << 13) | (1 << 21))).toBe(0);
  expect(result.stdout.match(/NoNewPrivs:\s*1/g)).toHaveLength(2);
}
