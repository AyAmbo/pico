// Builds everything needed to start pi for a session: container spec, mounts,
// path map and the arguments and environment for the shared pi process.
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { isInside } from "../core/safe-fs";
import type { ContainerConfig, FileRoot, Grant, Policy, RuntimeKind } from "@shared/types";
import type { ContainerTemplate } from "@shared/templates";
import { BUILTIN_TOOLS, DEFAULT_ACTIVE_TOOLS, OPTIONAL_BUILTIN_TOOLS, toolDecision } from "@shared/policy";
import type { ResourceEntry, ProfileResources } from "../pi/resources";
import type { WireGuardLaunch } from "../container/wireguard";
import { agentView, modelChannel, resourceKey, sessionResources, subagentPackage } from "./session-files";
import { AGENT, type Mount, PathMap, type SessionPaths } from "./layout";
import { mcpKey, type McpSelection } from "../pi/mcp";

export interface LaunchInput {
  mcp?: McpSelection;
  runtime: RuntimeKind;
  sessionId: string;
  profileId: string;
  /** Identifies this pico installation (hash of its data folder) */
  ownerTag: string;
  paths: SessionPaths;
  agentDirHost: string;
  modelsVersion?: string;
  template?: ContainerTemplate;
  /** Only old containers included a models.json timestamp in their creation label. */
  legacyModels?: { stamp: string; endpoints: string };
  helperImage?: string;
  endpointNames?: string[];
  wireGuard?: WireGuardLaunch;
  /** Host sessions: pi's agent dir with a host-only credentials copy (see prepareHostAgentDir) */
  hostAgentDir?: string;
  policy: Policy;
  activeGrants: Grant[];
  shared?: Pick<FileRoot, "hostPath" | "mode">;
  container: ContainerConfig;
  resources: ProfileResources;
  /** pi runtime mount spec */
  piRoot: string;
  piPackageRel: string;
  bridgeDirHost: string;
  image: string;
  networkBackend: string;
  lanSubnets: string[];
  allowHosts: string[];
  /** LAN modes: names resolved on the host (container DNS is off unless container.lanDns) */
  hostEntries: { host: string; ip: string }[];
  /** host uid/gid used for exec'd processes in rootful podman (null = container default) */
  execUser: string | null;
  /** Host mode: node executable + env */
  hostExecPath: string;
}

export interface LaunchPlan {
  mcpKey?: string;
  profileServers?: { id: string; name: string; revision: number }[];
  runtime: RuntimeKind;
  containerName: string;
  runArgs: string[];
  /** Restricted sessions join this container's network only after its firewall is ready. */
  network?: {
    workerHosts?: { path: string; hide: string[] };
    name: string;
    runArgs: string[];
    wireGuard?: WireGuardLaunch;
    resolverPath?: string;
    dnsDisabled: boolean;
  };
  configHash: string;
  limits?: Pick<ContainerConfig, "cpus" | "memoryMb" | "pidsLimit">;
  legacyModels?: { stamp: string; endpoints: string };
  mounts: Mount[];
  map: PathMap;
  cwd: string;
  /** Agent-side paths */
  sessionDirAgent: string;
  policyFileAgent: string;
  stateDirAgent: string;
  resourceKey?: string;
  loadedExtensionIds: string[];
  resourceReads: { kind: "extensions" | "skills" | "prompts"; id: string; path: string }[];
  /** Explicit resource allow-list parsed by the SDK session host */
  piArgs: string[];
  env: Record<string, string>;
}

const SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** Container names include the installation's owner tag: copied portable folders keep profile/session ids. */
export function containerName(ownerTag: string, profileId: string, sessionId: string): string {
  return `pico-${ownerTag.slice(0, 8)}-${profileId}-${sessionId}`.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
}

export function networkName(sessionContainer: string): string {
  return `net-${sessionContainer}`;
}

function networkPlan(input: LaunchInput, session: string, labels: string[]): LaunchPlan["network"] {
  const { network, wireGuardHostPorts, wireGuardLan, lanDns } = input.container;
  if (network === "full") return undefined;
  if (!["pasta", "slirp4netns", "bridge"].includes(input.networkBackend)) throw new Error("Restricted sessions need a private network backend.");
  const vpn = network === "wireguard";
  if (vpn && !input.wireGuard) throw new Error("Missing WireGuard configuration.");
  const name = networkName(session);
  // Only this read-only container has network capabilities. No session files, grants or pi processes enter it.
  const args = ["run", "-d", "--name", name, "--hostname", "pico", ...labels, "--label", `pico.network-for=${session}`];
  args.push("--cap-add", "NET_ADMIN,NET_RAW", "--read-only", "--read-only-tmpfs=true", "-e", `PICO_NET_MODE=${network}`);
  const hostPorts = vpn ? wireGuardHostPorts : [];
  if (hostPorts.length && (input.networkBackend === "slirp4netns" || input.networkBackend === "pasta")) {
    // Include loopback-only model servers as well as Podman's native host address.
    const slirp = input.networkBackend === "slirp4netns";
    const loopback = slirp ? "10.0.2.2" : "169.254.1.3";
    args.push("--network", slirp ? "slirp4netns:allow_host_loopback=true,cidr=10.0.2.0/24" : `pasta:--map-host-loopback,${loopback}`);
    args.push("--add-host", `host.containers.internal:${loopback}`, "--add-host", "host.containers.internal:host-gateway");
    if (slirp) args.push("-e", `PICO_WG_SLIRP_GATEWAY=${loopback}`);
  } else {
    args.push("--network", input.networkBackend);
  }
  if (vpn) {
    if (hostPorts.length) args.push("-e", `PICO_WG_HOST_PORTS=${hostPorts.join(",")}`);
    if (wireGuardLan && input.lanSubnets.length) args.push("-e", `PICO_LAN_SUBNETS=${input.lanSubnets.join(",")}`);
    for (const dns of input.wireGuard!.dns) args.push("--dns", dns);
    args.push("--sysctl", "net.ipv4.conf.all.rp_filter=0", "--sysctl", "net.ipv4.conf.default.rp_filter=0");
  } else {
    args.push("-e", `PICO_LAN_SUBNETS=${input.lanSubnets.join(",")}`);
    if (network === "lan-allowlist") args.push("-e", `PICO_ALLOW_HOSTS=${input.allowHosts.join(",")}`);
    if (lanDns) args.push("-e", "PICO_LAN_DNS=1");
    else args.push("--dns", "none");
  }
  args.push(input.helperImage ?? input.image);
  const wireGuard = vpn ? input.wireGuard : undefined;
  const resolverPath = wireGuard?.fallback?.length ? join(input.paths.policyDir, "resolv.conf") : undefined;
  return { name, runArgs: args, wireGuard, resolverPath, dnsDisabled: !vpn && !lanDns };
}

export function isExtensionEnabled(policy: Policy, e: ResourceEntry): boolean {
  return policy.extensions[e.id] ?? e.enabledInPi;
}

export function isResourceEnabled(map: Record<string, boolean>, e: ResourceEntry): boolean {
  return map[e.id] ?? e.enabledInPi;
}

/** --tools / --exclude-tools arguments from tool decisions. */
export function toolArgs(policy: Policy, knownExtensionTools: string[]): string[] {
  const delta: string[] = [];
  const builtin = new Set<string>([...BUILTIN_TOOLS, ...OPTIONAL_BUILTIN_TOOLS]);
  const defaults = new Set<string>(DEFAULT_ACTIVE_TOOLS);
  for (const t of builtin) {
    const d = toolDecision(policy, t);
    if (d !== "deny" && !defaults.has(t)) delta.push(`+${t}`);
    if (d === "deny" && defaults.has(t)) delta.push(`-${t}`);
  }
  const excluded = knownExtensionTools.filter((t) => !builtin.has(t) && toolDecision(policy, t) === "deny");
  const args: string[] = [];
  if (delta.length) args.push("--tools", delta.join(","));
  if (excluded.length) args.push("--exclude-tools", [...new Set(excluded)].join(","));
  return args;
}

export function buildLaunchPlan(input: LaunchInput, knownExtensionTools: string[]): LaunchPlan {
  const container = input.runtime === "container";
  const p = input.paths;
  const mounts: Mount[] = [];
  if (container) {
    if (input.template) mounts.push({ host: p.tools, agent: AGENT.tools, mode: "rw" });
    mounts.push({ host: p.attachments, agent: AGENT.attachments, mode: "ro" });
    mounts.push({ host: p.workspace, agent: AGENT.workspace, mode: input.policy.workspaceMode });
    if (input.shared) mounts.push({ host: input.shared.hostPath, agent: AGENT.shared, mode: input.shared.mode });
    mounts.push({ host: p.pi, agent: AGENT.session, mode: "rw" });
    mounts.push({ host: p.state, agent: AGENT.state, mode: "rw" });
    mounts.push({ host: agentView(p), agent: AGENT.agentDir, mode: "rw" });
    mounts.push({ host: modelChannel(p), agent: "/pico/models", mode: "ro" });
    mounts.push({ host: input.piRoot, agent: AGENT.runtime, mode: "ro" });
    mounts.push({ host: p.policyDir, agent: AGENT.policy, mode: "ro" });
    mounts.push({ host: input.bridgeDirHost, agent: AGENT.bridge, mode: "ro" });
    for (const g of input.activeGrants) mounts.push({ host: g.hostPath, agent: `${AGENT.grants}/${g.name}`, mode: g.mode });
  }
  const map = () => (container ? new PathMap(mounts.map((m) => (m.agent === AGENT.agentDir ? { ...m, host: input.agentDirHost } : m))) : PathMap.identity());

  // Resources must live inside the profile’s agent directory.
  const agentPathFor = (r: ResourceEntry): string | null => {
    if (r.path.startsWith("builtin:")) return r.path;
    if (!isInside(r.path, input.agentDirHost) || r.path === input.agentDirHost) return null;
    return container ? map().toAgent(r.path) : r.path;
  };

  const resources = container ? sessionResources(input.resources, input.policy) : input.resources;
  const piArgs: string[] = [];
  const loadedExtensionIds: string[] = [];
  const resourceReads: LaunchPlan["resourceReads"] = [];
  const sessionDirAgent = container ? AGENT.session : p.pi;
  piArgs.push("--no-extensions", "--extension", container ? `${AGENT.bridge}/pico-bridge.js` : join(input.bridgeDirHost, "pico-bridge.js"));
  for (const e of resources.extensions) {
    if (!isExtensionEnabled(input.policy, e)) continue;
    const ap = agentPathFor(e);
    if (!ap) continue;
    piArgs.push("--extension", ap);
    loadedExtensionIds.push(e.id);
    // pi-subagents writes results beside the transcript in its own directory.
    if (subagentPackage(e)) {
      resourceReads.push({ kind: "extensions", id: e.id, path: join(sessionDirAgent, "subagent-artifacts") });
    }
  }
  piArgs.push("--no-skills");
  for (const s of resources.skills) {
    if (!isResourceEnabled(input.policy.skills, s)) continue;
    const ap = agentPathFor(s);
    if (!ap) continue;
    piArgs.push("--skill", ap);
    if (ap.startsWith("builtin:")) continue;
    // A named skill directory contains supporting documents and scripts. A loose skill file
    // must not open the shared directory that also holds other skills or package files.
    const parent = dirname(ap);
    const path = basename(ap) === "SKILL.md" && s.name === basename(parent) && dirname(s.path) !== input.agentDirHost ? parent : ap;
    resourceReads.push({ kind: "skills", id: s.id, path });
  }
  piArgs.push("--no-prompt-templates");
  for (const t of resources.prompts) {
    if (!isResourceEnabled(input.policy.prompts, t)) continue;
    const ap = agentPathFor(t);
    if (!ap) continue;
    piArgs.push("--prompt-template", ap);
    if (!ap.startsWith("builtin:")) resourceReads.push({ kind: "prompts", id: t.id, path: ap });
  }
  piArgs.push(...toolArgs(input.policy, knownExtensionTools));
  if (!input.policy.contextFiles) piArgs.push("--no-context-files");
  // Never trust project-local .pi/ config written into the workspace by the agent itself.
  piArgs.push("--no-approve");

  const finalMap = map();
  const policyFileAgent = container ? `${AGENT.policy}/policy.json` : p.policyFile;
  const stateDirAgent = container ? AGENT.state : p.state;
  const env: Record<string, string> = {
    ...input.container.env,
    PI_CODING_AGENT_DIR: container ? AGENT.agentDir : (input.hostAgentDir ?? input.agentDirHost),
    PICO_POLICY_FILE: policyFileAgent,
    PICO_STATE_DIR: stateDirAgent,
    PICO_SESSION_ID: input.sessionId,
    PI_SKIP_VERSION_CHECK: "1",
    ...(container && input.container.network !== "full" ? { HOME: "/tmp/pico-home" } : {}),
  };
  if (input.policy.extensions["builtin:mcp"] === false || input.mcp?.invalid) env.PICO_MCP_DISABLED = "1";

  if (container) {
    if (input.mcp && !env.PICO_MCP_DISABLED) env.PICO_MCP_INPUT = "1";
    piArgs.push("--extension", AGENT.bridge + "/model-provider.js");
    if (resources.extensions.some(subagentPackage)) env.PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT = join(AGENT.runtime, input.piPackageRel);
  }
  if (container && input.template) {
    Object.assign(env, {
      HOME: AGENT.tools,
      XDG_CACHE_HOME: AGENT.tools + "/.cache",
      PIP_CACHE_DIR: AGENT.tools + "/.cache/pip",
      PNPM_HOME: AGENT.tools + "/.local/pnpm",
      NPM_CONFIG_PREFIX: AGENT.tools + "/.local",
      NPM_CONFIG_CACHE: AGENT.tools + "/.cache/npm",
      PATH: [
        AGENT.tools + "/python/bin",
        AGENT.tools + "/.local/bin",
        AGENT.tools + "/.local/pnpm/bin",
        AGENT.tools + "/bin",
        "/opt/pico-npm/bin",
        "/opt/pico-python/bin",
        SAFE_PATH,
      ].join(":"),
      PICO_TOOLS_DIR: AGENT.tools,
      ...(input.template.base !== "minimal" || input.template.pip.length ? { VIRTUAL_ENV: AGENT.tools + "/python" } : {}),
      PICO_TEMPLATE_PACKAGES: [...input.template.apt, ...input.template.pip, ...input.template.npm].join(", ").slice(0, 480),
    });
  }
  const name = containerName(input.ownerTag, input.profileId, input.sessionId);
  const runArgs: string[] = [];
  let network: LaunchPlan["network"];
  const limits: string[] = [];
  if (container) {
    const labels = ["--label", `pico.session=${input.sessionId}`, "--label", `pico.profile=${input.profileId}`, "--label", `pico.root=${input.ownerTag}`];
    network = networkPlan(input, name, labels);
    runArgs.push("run", "-d", "--name", name, "--hostname", "pico", ...labels);
    runArgs.push("--network", network ? `container:${network.name}` : input.networkBackend, "--security-opt", "label=disable");
    if (network) {
      // Podman applies these bounds to PID 1, every exec and package maintainer scripts, even if
      // the agent replaces pico-run or other executables on its writable system filesystem.
      runArgs.push("--cap-drop", "NET_ADMIN,NET_RAW,SYS_ADMIN", "--security-opt", "no-new-privileges");
      runArgs.push("--no-hosts", "--tmpfs", "/tmp:rw,exec,nosuid,nodev,mode=1777", "--entrypoint", '["/usr/bin/tini","--","/bin/sleep","infinity"]');
    }
    if (input.container.cpus) limits.push("--cpus", String(input.container.cpus));
    if (input.container.memoryMb) limits.push("--memory", `${Math.round(input.container.memoryMb)}m`);
    if (input.container.pidsLimit || input.template) limits.push("--pids-limit", String(input.container.pidsLimit ?? -1));
    if (!input.template) runArgs.push(...limits);
    runArgs.push("-e", `PICO_NET_MODE=${input.container.network}`);
    for (const m of mounts) runArgs.push("-v", `${m.host}:${m.agent}:${m.mode}`);
    runArgs.push(input.image);
  }
  // A context-window edit is not a network change. Preserve legacy labels across
  // restarts while retaining all restrictions and the effective LAN host list.
  const endpoints = JSON.stringify(
    network && !network.wireGuard
      ? [[...new Set(input.endpointNames ?? [])].sort(), input.container.network === "lan-allowlist" ? [...new Set(input.allowHosts)].sort() : []]
      : [],
  );
  const legacyModels = input.template
    ? undefined
    : input.legacyModels?.endpoints === endpoints
      ? input.legacyModels
      : { stamp: input.legacyModels ? "network:" + endpoints : (input.modelsVersion ?? ""), endpoints };
  const identity: unknown[] = [runArgs, legacyModels?.stamp ?? endpoints, network?.wireGuard?.version];
  if (network) identity.push(network.runArgs, input.container.allowedHosts);
  if (network?.resolverPath) identity.push(network.resolverPath, network.wireGuard?.fallback);
  const configHash = createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 16);
  if (input.template && container) runArgs.splice(runArgs.length - 1, 0, ...limits);
  const label = ["--label", `pico.hash=${configHash}`];
  if (container) runArgs.splice(runArgs.length - 1, 0, ...label);
  if (network) {
    // Provider lookups belong to the model service. Only names explicitly
    // requested by the user belong in the worker's own /etc/hosts.
    const explicit = new Set(input.container.allowedHosts.map((h) => h.toLowerCase()));
    const privateNames = new Set(input.endpointNames?.map((h) => h.toLowerCase()));
    const hide = input.hostEntries
      .map((e) => e.host.toLowerCase())
      .filter((h) => privateNames.has(h) && !explicit.has(h) && !["localhost", "host.containers.internal", "host.docker.internal"].includes(h));
    if (hide.length) network.workerHosts = { path: join(p.dir, ".worker-hosts"), hide };
    // Resolved addresses can vary between lookups. Keep them fixed for the helper's lifetime.
    const extra = [...label];
    for (const e of input.hostEntries) extra.push("--add-host", `${e.host}:${e.ip}`);
    if (input.container.network === "lan-allowlist") {
      const allowed = new Set(input.allowHosts.map((h) => h.toLowerCase()));
      const ips = [...new Set(input.hostEntries.filter((e) => allowed.has(e.host)).map((e) => e.ip))];
      extra.push("-e", `PICO_ALLOW_IPS=${ips.join(",")}`);
    }
    network.runArgs.splice(network.runArgs.length - 1, 0, ...extra);
  }

  return {
    runtime: input.runtime,
    mcpKey: mcpKey(input.mcp),
    profileServers: input.mcp?.entries.map(({ id, name, revision }) => ({ id, name, revision })),
    containerName: name,
    runArgs,
    network,
    configHash,
    limits: input.template ? { cpus: input.container.cpus, memoryMb: input.container.memoryMb, pidsLimit: input.container.pidsLimit } : undefined,
    legacyModels,
    mounts,
    map: finalMap,
    cwd: container ? AGENT.workspace : p.workspace,
    sessionDirAgent,
    policyFileAgent,
    stateDirAgent,
    resourceKey: container ? resourceKey(input.resources, input.policy) : undefined,
    loadedExtensionIds,
    resourceReads,
    piArgs,
    env,
  };
}

/** Full command line for a driver. */
export function driverCommand(
  plan: LaunchPlan,
  input: Pick<LaunchInput, "piRoot" | "piPackageRel" | "bridgeDirHost" | "hostExecPath" | "execUser">,
  session: { transcriptAgentPath: string; name?: string },
  podmanBin: string,
): { cmd: string; args: string[]; env: Record<string, string> } {
  const sessionArgs = ["--session-dir", plan.sessionDirAgent, "--session", session.transcriptAgentPath];
  if (session.name) sessionArgs.push("--name", session.name);
  const pi = [...sessionArgs, ...plan.piArgs];
  const terminal = { TERM: "xterm-256color", COLORTERM: "truecolor", FORCE_COLOR: "3" };
  if (plan.runtime === "container") {
    const args = ["exec", "-i", "-w", AGENT.workspace, "-e", `PATH=${SAFE_PATH}`];
    if (input.execUser) args.push("--user", input.execUser, "-e", "HOME=/tmp/pico-home");
    const env: Record<string, string> = { ...plan.env, ...terminal };
    if (input.execUser && !env.PICO_TOOLS_DIR) env.HOME = "/tmp/pico-home";
    const envArgs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
    args.push(
      plan.containerName,
      "/usr/local/bin/pico-run",
      "/usr/bin/env",
      ...envArgs,
      "/usr/local/bin/node",
      join(AGENT.bridge, "session.mjs"),
      join(AGENT.runtime, input.piPackageRel),
      ...pi,
    );
    return { cmd: podmanBin, args, env: {} };
  }
  return {
    cmd: input.hostExecPath,
    args: [join(input.bridgeDirHost, "session.mjs"), join(input.piRoot, input.piPackageRel), ...pi],
    env: { ...plan.env, ELECTRON_RUN_AS_NODE: "1", ...terminal },
  };
}
