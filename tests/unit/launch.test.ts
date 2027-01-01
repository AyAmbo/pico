import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultPolicy } from "@shared/policy";
import { buildLaunchPlan, driverCommand, toolArgs, type LaunchInput } from "../../src/main/sessions/launch";
import { PathMap, sessionPaths } from "../../src/main/sessions/layout";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { PiRuntime } from "../../src/main/pi/runtime";
import { companionArgs } from "../../src/main/sessions/mcp-services";
import type { ProfileResources } from "../../src/main/pi/resources";

const resources: ProfileResources = {
  extensions: [
    {
      id: "npm:pi-studio|index.ts",
      label: "pi-studio",
      path: "/data/profiles/p/agent/npm/node_modules/pi-studio/index.ts",
      source: "npm:pi-studio",
      origin: "package",
      enabledInPi: true,
      baseDir: "/data/profiles/p/agent/npm/node_modules/pi-studio",
    },
    {
      id: "../ext|src/index.ts",
      label: "local-ext",
      path: "/fixtures/ext/src/index.ts",
      source: "../ext",
      origin: "package",
      enabledInPi: true,
      baseDir: "/fixtures/ext",
    },
    { id: "builtin:mcp", label: "mcp", path: "builtin:mcp", source: "builtin", origin: "builtin", enabledInPi: true, baseDir: null },
  ],
  skills: [
    {
      id: "auto|bro",
      label: "bro",
      name: "bro",
      path: "/data/profiles/p/agent/skills/bro",
      source: "auto",
      origin: "top-level",
      enabledInPi: true,
      baseDir: null,
    },
  ],
  prompts: [],
  installFailures: [],
  scannedAt: "x",
};

function input(over: Partial<LaunchInput> = {}): LaunchInput {
  return {
    runtime: "container",
    sessionId: "s1",
    profileId: "p1",
    ownerTag: "abc123",
    paths: sessionPaths("/data/profiles/p", "s1"),
    agentDirHost: "/data/profiles/p/agent",
    policy: { ...defaultPolicy(), extensions: { "builtin:mcp": false }, tools: { ...defaultPolicy().tools, bash: "deny", grep: "allow", studio_tool: "deny" } },
    activeGrants: [{ id: "g", hostPath: "/fixtures/docs", mode: "ro", name: "docs", addedAt: "" }],
    container: { ...DEFAULT_CONTAINER, network: "lan" },
    resources,
    piRoot: "/data/runtime/pi/1.11.0",
    piPackageRel: "node_modules/@earendil-works/pi-coding-agent",
    bridgeDirHost: "/app/resources/bridge",
    image: "localhost/pico-runtime:abc",
    networkBackend: "slirp4netns",
    lanSubnets: ["192.168.1.0/24"],
    allowHosts: [],
    hostEntries: [],
    execUser: null,
    hostExecPath: "/app/pico",
    ...over,
  };
}

describe("launch plan", () => {
  it("binds only the selected shared folder alongside the session workspace and tracks mode changes", () => {
    const shared = { hostPath: "/data/profiles/p/shared/team", mode: "ro" as const };
    const plan = buildLaunchPlan(input({ shared }), []);
    expect(plan.runArgs).toContain(shared.hostPath + ":/shared:ro");
    expect(plan.map.toHost("/shared/test")).toBe(shared.hostPath + "/test");
    expect(plan.cwd).toBe("/workspace");
    expect(plan.configHash).not.toEqual(buildLaunchPlan(input({ shared: { ...shared, mode: "rw" } }), []).configHash);
    expect(buildLaunchPlan(input(), []).map.toHost("/shared/test")).toBeNull();
    expect(buildLaunchPlan(input({ shared, runtime: "host" }), []).mounts).toEqual([]);
  });
  it("maps tool decisions to pi flags", () => {
    expect(toolArgs(input().policy, ["studio_tool", "other"])).toEqual(["--tools", "-bash,+grep", "--exclude-tools", "studio_tool"]);
  });

  it("builds container mounts, path map and pi args", () => {
    const plan = buildLaunchPlan(input(), ["studio_tool"]);
    expect(plan.mounts.find((m) => m.agent === "/grants/docs")).toMatchObject({ host: "/fixtures/docs", mode: "ro" });
    // resources outside the profile are never mounted or loaded
    expect(plan.mounts.some((m) => m.host === "/fixtures/ext")).toBe(false);
    expect(plan.piArgs.join(" ")).not.toContain("/fixtures/ext");
    expect(plan.network?.runArgs).toContain("--read-only");
    expect(plan.mounts.find((m) => m.agent === "/pico/agent")?.host).toBe("/data/profiles/p/sessions/s1/.agent-view");
    expect(plan.mounts.some((m) => m.host.startsWith(input().agentDirHost))).toBe(false);
    expect(plan.piArgs).toContain("/pico/agent/npm/node_modules/pi-studio/index.ts");
    expect(plan.piArgs).not.toContain("builtin:mcp");
    expect(plan.piArgs).toContain("/pico/agent/skills/bro");
    expect(plan.piArgs).toContain("--no-approve");
    expect(plan.network?.runArgs).toContain("NET_ADMIN,NET_RAW");
    expect(plan.network!.runArgs.join(" ")).toContain("PICO_LAN_SUBNETS=192.168.1.0/24");
    expect(plan.map.toHost("/pico/session/x.jsonl")).toBe("/data/profiles/p/sessions/s1/pi/x.jsonl");
    expect(plan.map.toAgent("/data/profiles/p/sessions/s1/workspace/a/b")).toBe("/workspace/a/b");
  });

  it("grants read-only scopes for the loaded skill and subagent artifacts, without exposing the transcript", () => {
    const source = "npm:pi-subagents";
    const dir = "/data/profiles/p/agent/npm/node_modules/pi-subagents";
    const extension = { ...resources.extensions[0]!, id: "subagents", source, path: `${dir}/bundle/index.js`, baseDir: dir };
    const skill = { ...resources.skills[0]!, id: "guide", source, name: "pi-subagents", path: `${dir}/skills/pi-subagents/SKILL.md`, baseDir: dir };
    const off = { ...skill, id: "off", name: "disabled", path: `${dir}/skills/disabled/SKILL.md`, enabledInPi: false };
    const setup = input({ resources: { ...resources, extensions: [extension], skills: [skill, off] } });
    expect(buildLaunchPlan(setup, []).resourceReads).toEqual([
      { kind: "extensions", id: "subagents", path: "/pico/session/subagent-artifacts" },
      { kind: "skills", id: "guide", path: "/pico/agent/npm/node_modules/pi-subagents/skills/pi-subagents" },
    ]);
    const host = buildLaunchPlan({ ...setup, runtime: "host", policy: { ...setup.policy, extensions: { subagents: false } } }, []);
    expect(host.resourceReads).toEqual([{ kind: "skills", id: "guide", path: `${dir}/skills/pi-subagents` }]);
  });

  it("changes the config hash when mounts change", () => {
    const a = buildLaunchPlan(input(), []);
    const b = buildLaunchPlan(input({ activeGrants: [] }), []);
    expect(a.configHash).not.toBe(b.configHash);
  });

  it("uses the worker network and filtered host mappings for a separate MCP container", () => {
    const setup = input({
      container: { ...DEFAULT_CONTAINER, network: "lan", cpus: 2 },
      endpointNames: ["private-model.example"],
      hostEntries: [{ host: "private-model.example", ip: "192.0.2.9" }],
    });
    const plan = buildLaunchPlan(setup, []);
    const args = companionArgs(plan, setup, ["-v", "/private-models:/etc/hosts:ro", "-v", "/dev/null:/etc/resolv.conf:ro"], "/only-this-server");
    expect(args).toEqual(
      expect.arrayContaining([
        "--read-only",
        "--cap-drop=ALL",
        "container:" + plan.containerName,
        plan.network!.workerHosts!.path + ":/etc/hosts:ro",
        "/dev/null:/etc/resolv.conf:ro",
        "/only-this-server:/channel:rw",
        "--cpus",
        "2",
      ]),
    );
    expect(args.join(" ")).not.toMatch(/credentials|private-models|workspace|:.*\/grants|\.agent-view/);
  });

  it("reuses the container across AppImage mounts and refreshes the bundled bridge", () => {
    const root = mkdtempSync(join(tmpdir(), "pico-appimage-"));
    vi.stubEnv("APPIMAGE", join(root, "pico.AppImage"));
    try {
      const mount = (version: string) => {
        const resourcesDir = join(root, version);
        const bundled = join(resourcesDir, "bridge");
        mkdirSync(bundled, { recursive: true });
        const files = [
          "pico-bridge.js",
          "session.mjs",
          "mcp.mjs",
          "mcp-client.mjs",
          "mcp-service.mjs",
          "session-ui.mjs",
          "queue.mjs",
          "app-tools.mjs",
          "side-agent.mjs",
          "model-provider.js",
          "model-errors.mjs",
          "model-service.mjs",
          "child-provider.js",
        ];
        for (const file of files) writeFileSync(join(bundled, file), version);
        const runtimeDir = join(root, "data", "runtime");
        const runtime = new PiRuntime({ runtimeDir, resourcesDir, binDir: join(runtimeDir, "bin"), execPath: "/app/pico", customPiPath: () => null });
        expect(runtime.bridgeDir(false)).toBe(bundled);
        const bridgeDirHost = runtime.bridgeDir(true);
        for (const file of files) expect(readFileSync(join(bridgeDirHost, file), "utf8")).toBe(version);
        return buildLaunchPlan(input({ bridgeDirHost }), []).configHash;
      };
      expect(mount("first")).toBe(mount("second"));
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["lan", "lan-allowlist", "wireguard"] as const)("isolates %s network controls from the writable agent system", (network) => {
    const wireGuard = { config: "secret", version: "version", dns: ["10.0.0.1"], args: [] };
    const setup = input({ container: { ...DEFAULT_CONTAINER, network, cpus: 2 }, wireGuard });
    const plan = buildLaunchPlan(setup, []);
    const helper = plan.network!;
    expect(helper.runArgs).toEqual(expect.arrayContaining(["--read-only", "--cap-add", "NET_ADMIN,NET_RAW", `pico.network-for=${plan.containerName}`]));
    expect(helper.runArgs.join(" ")).not.toMatch(/ -v |--cpus|secret|\/data\/profiles/);
    expect(plan.runArgs).toEqual(
      expect.arrayContaining(["--network", `container:${helper.name}`, "--cap-drop", "NET_ADMIN,NET_RAW,SYS_ADMIN", "no-new-privileges", "--cpus", "-v"]),
    );
    expect(plan.runArgs.join(" ")).not.toMatch(/--read-only|--cap-add|--privileged|secret|slirp4netns|--dns/);
    for (const args of [plan.runArgs, helper.runArgs]) expect(args).toContain(`pico.hash=${plan.configHash}`);
    expect(() => buildLaunchPlan({ ...setup, networkBackend: "host" }, [])).toThrow(/private network/);
  });

  it("applies explicit WireGuard exceptions when creating the container and includes them in its identity", () => {
    const container = { ...DEFAULT_CONTAINER, network: "wireguard" as const };
    const wireGuard = { config: "secret", version: "version", dns: ["10.0.0.1"], args: [] };
    const setup = input({ container, wireGuard });
    const strict = buildLaunchPlan(setup, []);
    expect(strict.network!.runArgs.join(" ")).toContain("--dns 10.0.0.1");
    expect(strict.network!.runArgs.join(" ")).not.toMatch(/PICO_WG_HOST_PORTS|PICO_LAN_SUBNETS|allow_host_loopback|secret/);
    const host = { ...container, wireGuardHostPorts: [1234] };
    const local = buildLaunchPlan({ ...setup, container: host }, []);
    expect(local.network!.runArgs).toContain("PICO_WG_HOST_PORTS=1234");
    expect(local.network!.runArgs.join(" ")).toContain("allow_host_loopback=true");
    expect(local.network!.runArgs.join(" ")).not.toContain("PICO_LAN_SUBNETS");
    expect(local.configHash).not.toBe(strict.configHash);
    const lan = buildLaunchPlan({ ...setup, container: { ...host, wireGuardLan: true } }, []);
    expect(lan.network!.runArgs).toContain("PICO_LAN_SUBNETS=192.168.1.0/24");
    expect(lan.configHash).not.toBe(local.configHash);
    const pasta = buildLaunchPlan({ ...setup, container: host, networkBackend: "pasta" }, []);
    expect(pasta.network!.runArgs).toContain("pasta:--map-host-loopback,169.254.1.3");
    expect(pasta.network!.runArgs).toContain("host.containers.internal:169.254.1.3");
    expect(pasta.network!.runArgs.join(" ")).not.toContain("10.0.2.2");
    const bridge = buildLaunchPlan({ ...setup, container: host, networkBackend: "bridge" }, []);
    expect(bridge.network!.runArgs).toContain("bridge");
    expect(bridge.network!.runArgs.join(" ")).not.toContain("--add-host");
    const full = buildLaunchPlan(input({ container: { ...host, network: "full", wireGuardLan: true } }), []);
    expect(full.network).toBeUndefined();
    expect(full.runArgs).toContain("slirp4netns");
    expect(full.runArgs.join(" ")).not.toMatch(/PICO_WG_HOST_PORTS|PICO_LAN_SUBNETS|allow_host_loopback/);
  });

  it("gives LAN containers no DNS and pre-resolved hosts outside the config hash", () => {
    const entries = [
      { host: "api.example.com", ip: "203.0.113.7" },
      { host: "llm.lan", ip: "192.168.1.50" },
    ];
    const allow = input({ container: { ...DEFAULT_CONTAINER, network: "lan-allowlist" }, allowHosts: ["api.example.com"], hostEntries: entries });
    const plan = buildLaunchPlan(allow, []);
    const args = plan.network!.runArgs.join(" ");
    expect(args).toContain("--dns none");
    expect(args).toContain("--add-host llm.lan:192.168.1.50");
    expect(args).toContain("PICO_ALLOW_IPS=203.0.113.7");
    expect(args).not.toContain("PICO_LAN_DNS");
    // other resolution results keep the container (addresses are fixed for its lifetime)
    expect(buildLaunchPlan({ ...allow, hostEntries: [] }, []).configHash).toBe(plan.configHash);
    const dns = buildLaunchPlan(input({ container: { ...DEFAULT_CONTAINER, network: "lan", lanDns: true } }), []);
    expect(dns.network!.runArgs.join(" ")).toContain("PICO_LAN_DNS=1");
    expect(dns.network!.runArgs).not.toContain("none");
    // container names are unique per installation (copied portable folders keep profile/session ids)
    expect(plan.containerName).toBe("pico-abc123-p1-s1");
    expect(buildLaunchPlan(input({ ownerTag: "def456" }), []).containerName).not.toBe(plan.containerName);
  });

  it("starts one shared pi SDK process through the restricted launcher", () => {
    const plan = buildLaunchPlan(input(), []);
    const rpc = driverCommand(plan, input(), { transcriptAgentPath: "/pico/session/t.jsonl" }, "podman");
    expect(rpc.args.slice(0, 2)).toEqual(["exec", "-i"]);
    expect(rpc.args).toContain("/usr/local/bin/pico-run");
    expect(rpc.args.indexOf("/usr/bin/env")).toBe(rpc.args.indexOf("/usr/local/bin/pico-run") + 1);
    expect(rpc.args).toEqual(
      expect.arrayContaining([
        "/pico/bridge/session.mjs",
        "/pico/runtime/node_modules/@earendil-works/pi-coding-agent",
        "--session",
        "/pico/session/t.jsonl",
        "--no-approve",
      ]),
    );
    expect(rpc.args).not.toContain("--mode");
  });

  it("uses identity paths in host mode", () => {
    const plan = buildLaunchPlan(input({ runtime: "host" }), []);
    expect(plan.mounts).toEqual([]);
    expect(plan.cwd).toBe("/data/profiles/p/sessions/s1/workspace");
    const cmd = driverCommand(plan, input({ runtime: "host" }), { transcriptAgentPath: "/tmp/example.jsonl" }, "podman");
    expect(cmd.cmd).toBe("/app/pico");
    expect(cmd.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });
});

describe("path map", () => {
  it("prefers the longest prefix", () => {
    const m = new PathMap([
      { host: "/a", agent: "/x", mode: "rw" },
      { host: "/a/b", agent: "/y", mode: "ro" },
    ]);
    expect(m.toAgent("/a/b/c")).toBe("/y/c");
    expect(m.toAgent("/a/bc")).toBe("/x/bc");
    expect(m.toAgent("/z")).toBeNull();
    expect(m.toHost("/y")).toBe("/a/b");
  });
});

it("the launch plan always owns its bridge and session environment", () => {
  const env = { PICO_POLICY_FILE: "wrong", PICO_SESSION_ID: "wrong", PI_CODING_AGENT_DIR: "wrong", EXAMPLE: "yes" };
  const plan = buildLaunchPlan(input({ container: { ...DEFAULT_CONTAINER, env } }), []);
  expect(plan.env).toMatchObject({ PICO_POLICY_FILE: "/pico/policy/policy.json", PICO_SESSION_ID: "s1", PI_CODING_AGENT_DIR: "/pico/agent", EXAMPLE: "yes" });
});

it("preserves old session labels and ignores model-only edits while rechecking LAN endpoints", () => {
  const initial = input({ modelsVersion: "1", endpointNames: ["local.example"] });
  const legacy = buildLaunchPlan(initial, []);
  const refreshed = buildLaunchPlan({ ...initial, modelsVersion: "2", legacyModels: legacy.legacyModels }, []);
  expect(refreshed.configHash).toBe(legacy.configHash);
  const changed = buildLaunchPlan({ ...initial, endpointNames: ["other.example"], legacyModels: legacy.legacyModels }, []);
  expect(changed.configHash).not.toBe(legacy.configHash);
  const restricted = { ...initial, container: { ...initial.container, network: "lan-allowlist" as const }, allowHosts: ["old.example"] };
  const before = buildLaunchPlan(restricted, []);
  expect(buildLaunchPlan({ ...restricted, allowHosts: [], legacyModels: before.legacyModels }, []).configHash).not.toBe(before.configHash);
  expect(legacy.mounts.some((m) => m.agent === "/pico/tools")).toBe(false);
  const template = { name: "Standard", base: "standard" as const, id: "standard", version: 1, apt: [], pip: [], npm: [] };
  const managed = { ...initial, template, image: "worker", helperImage: "clean" };
  const plan = buildLaunchPlan(managed, []);
  expect(plan.configHash).not.toBe(legacy.configHash);
  expect(plan.network!.runArgs.at(-1)).toBe("clean");
  expect(plan.runArgs.at(-1)).toBe("worker");
  expect(plan.network!.runArgs.join(" ")).not.toContain("/pico/tools");
  expect(plan.mounts).toContainEqual({ host: initial.paths.tools, agent: "/pico/tools", mode: "rw" });
  expect(plan.env.HOME).toBe("/pico/tools");
  expect(plan.env.PATH).toContain("/pico/tools/python/bin");
  expect(buildLaunchPlan({ ...managed, modelsVersion: "2", container: { ...managed.container, memoryMb: 4096 } }, []).configHash).toBe(plan.configHash);
  expect(buildLaunchPlan({ ...managed, endpointNames: ["external.example"] }, []).configHash).not.toBe(plan.configHash);
});
