import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BridgePolicyFile, ContainerConfig, Grant, Policy, PolicyOverride, SessionMeta } from "@shared/types";
import { defaultPolicy, isUserEnvName, mergePolicy, normalizeOverride, sanitizePolicy } from "@shared/policy";
import { vpnRoutes } from "@shared/vpn-routes";
import { DEFAULT_DNS, sanitizeDns, wireGuardHostPorts } from "@shared/wireguard";
import { isApproved } from "./grant-approval";
import { readJson, readJsonRaw, writeJson } from "../core/json-store";
import { AGENT } from "../sessions/layout";
import { isValidHost } from "../container/network";

export const DEFAULT_CONTAINER: ContainerConfig = {
  network: "full",
  wireGuardProfileId: null,
  wireGuardRoutes: [],
  wireGuardDns: DEFAULT_DNS,
  wireGuardHostPorts: [],
  wireGuardLan: false,
  lanSubnets: [],
  allowedHosts: [],
  allowProviderHosts: true,
  lanDns: false,
  cpus: null,
  memoryMb: null,
  pidsLimit: 4096,
  env: {},
  idleStopMinutes: 30,
};

export function sanitizeContainer(c: Partial<ContainerConfig>): ContainerConfig {
  const n = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  const pids = n(c.pidsLimit, 16, 1_000_000);
  return {
    network: c.network === "lan" || c.network === "lan-allowlist" || c.network === "wireguard" ? c.network : "full",
    wireGuardProfileId: typeof c.wireGuardProfileId === "string" ? c.wireGuardProfileId.slice(0, 120) : null,
    wireGuardRoutes: vpnRoutes(c.wireGuardRoutes),
    wireGuardDns: sanitizeDns(c.wireGuardDns),
    wireGuardHostPorts: wireGuardHostPorts(c.wireGuardHostPorts),
    wireGuardLan: c.wireGuardLan === true,
    lanSubnets: Array.isArray(c.lanSubnets) ? c.lanSubnets.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : [],
    allowedHosts: Array.isArray(c.allowedHosts)
      ? c.allowedHosts
          .filter((s) => typeof s === "string")
          .map((s) => s.trim())
          .filter(isValidHost)
      : [],
    allowProviderHosts: c.allowProviderHosts !== false,
    lanDns: c.lanDns === true,
    cpus: n(c.cpus, 0.1, 256),
    memoryMb: n(c.memoryMb, 64, 1024 * 1024),
    pidsLimit: pids === null ? null : Math.floor(pids),
    env:
      c.env && typeof c.env === "object"
        ? Object.fromEntries(Object.entries(c.env).filter(([k, v]) => isUserEnvName(k) && typeof v === "string" && !v.includes("\0")))
        : {},
    idleStopMinutes: n(c.idleStopMinutes, 0, 10_000) ?? 30,
  };
}

export class PolicyService {
  defaults(profileDir: string): Policy {
    return sanitizePolicy(readJsonRaw<unknown>(join(profileDir, "policy.json")));
  }

  setDefaults(profileDir: string, patch: Partial<Policy>): Policy {
    const next = { ...this.defaults(profileDir), ...patch };
    writeJson(join(profileDir, "policy.json"), next);
    return next;
  }

  effective(profileDir: string, meta: SessionMeta | null): Policy {
    return mergePolicy(this.defaults(profileDir), meta?.policyOverride ?? null);
  }

  normalize(profileDir: string, override: PolicyOverride): PolicyOverride {
    return normalizeOverride(this.defaults(profileDir), override);
  }

  /** Approved grants for these scopes; mounted by their canonical (approved) path. */
  activeGrants(policy: Policy, scopes: string[]): Grant[] {
    return policy.grants.filter((g) => isApproved(g, scopes) && g.canonical && existsSync(g.canonical)).map((g) => ({ ...g, hostPath: g.canonical as string }));
  }

  /** Policy file for the bridge, in the coordinate system of the pi process. */
  bridgePolicy(
    policy: Policy,
    opts: {
      scopes: string[];
      container: boolean;
      workspaceHost: string;
      persistentTools?: boolean;
      attachmentsHost?: string;
      agentDirHost: string;
      piAgentDir: string;
      policyDirHost: string;
      resourceReads: string[];
    },
  ): BridgePolicyFile {
    const paths: BridgePolicyFile["paths"] = [];
    const ws = opts.container ? AGENT.workspace : opts.workspaceHost;
    paths.push({ path: ws, mode: policy.workspaceMode });
    if (opts.attachmentsHost) paths.push({ path: opts.container ? AGENT.attachments : opts.attachmentsHost, mode: "ro" });
    for (const g of this.activeGrants(policy, opts.scopes)) {
      const p = opts.container ? `${AGENT.grants}/${g.name}` : g.hostPath;
      paths.push({ path: p, mode: g.mode });
    }
    if (opts.container && opts.persistentTools) paths.push({ path: AGENT.tools, mode: "rw" });
    if (opts.container) paths.push({ path: "/tmp", mode: "rw" });
    for (const path of new Set(opts.resourceReads)) paths.push({ path, mode: "ro" });
    const agentDir = opts.container ? AGENT.agentDir : opts.agentDirHost;
    const denyPaths = [...new Set([agentDir, opts.piAgentDir].flatMap((dir) => [join(dir, "auth.json"), join(dir, "credentials")]))];
    denyPaths.push(opts.container ? AGENT.policy : opts.policyDirHost);
    return {
      version: 1,
      tools: policy.tools,
      paths,
      denyPaths,
      disabledSkills: Object.entries(policy.skills)
        .filter(([, v]) => !v)
        .map(([k]) => k.split("|").pop() ?? k),
      updatedAt: new Date().toISOString(),
    };
  }

  writeBridgePolicy(file: string, policy: BridgePolicyFile): void {
    writeJson(file, policy);
  }

  containerDefaults(profileDir: string): ContainerConfig {
    return sanitizeContainer(readJson<ContainerConfig>(join(profileDir, "container.json"), DEFAULT_CONTAINER));
  }

  setContainerDefaults(profileDir: string, patch: Partial<ContainerConfig>): ContainerConfig {
    const next = sanitizeContainer({ ...this.containerDefaults(profileDir), ...patch });
    writeJson(join(profileDir, "container.json"), next);
    return next;
  }

  containerEffective(profileDir: string, meta: SessionMeta | null): ContainerConfig {
    return sanitizeContainer({ ...this.containerDefaults(profileDir), ...(meta?.containerOverride ?? {}) });
  }
}
