import { existsSync, mkdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { AccessMode, FileRoot } from "@shared/types";
import { assertContainedDir } from "../core/safe-fs";

export interface SessionPaths {
  dir: string;
  meta: string;
  pi: string;
  workspace: string;
  tools: string;
  attachments: string;
  state: string;
  policyDir: string;
  policyFile: string;
}

export function sessionPaths(profileDir: string, sessionId: string): SessionPaths {
  const dir = join(profileDir, "sessions", sessionId);
  return {
    dir,
    meta: join(dir, "session.json"),
    pi: join(dir, "pi"),
    workspace: join(dir, "workspace"),
    tools: join(dir, "tools"),
    attachments: join(dir, "attachments"),
    state: join(dir, "state"),
    policyDir: join(dir, "policy"),
    policyFile: join(dir, "policy", "policy.json"),
  };
}

export function ensureSessionDirs(p: SessionPaths): void {
  for (const d of [p.dir, p.pi, p.workspace, p.attachments, p.state, p.policyDir]) mkdirSync(d, { recursive: true });
}

/** Container-side fixed locations. */
export const AGENT = {
  workspace: "/workspace",
  shared: "/shared",
  tools: "/pico/tools",
  attachments: "/pico/attachments",
  grants: "/grants",
  session: "/pico/session",
  state: "/pico/state",
  agentDir: "/pico/agent",
  runtime: "/pico/runtime",
  policy: "/pico/policy",
  bridge: "/pico/bridge",
  ext: "/pico/ext",
} as const;

/** The group ID survives renames. Never use a display name or a path from the renderer. */
export function groupPath(profileDir: string, groupId: string) {
  if (!/^[\w-]{1,100}$/.test(groupId)) throw Error("Invalid group ID.");
  return join(profileDir, "shared", groupId);
}
export function groupRoot(profileDir: string, groupId: string, mode: AccessMode): FileRoot {
  const hostPath = groupPath(profileDir, groupId);
  for (const dir of [join(profileDir, "shared"), hostPath]) {
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    assertContainedDir(dir, profileDir);
  }
  return { id: "shared-" + groupId, label: "Shared", agentPath: AGENT.shared, hostPath, mode };
}

export interface Mount {
  host: string;
  agent: string;
  /** "O" = podman overlay: readable, writes stay inside the container */
  mode: "ro" | "rw" | "O";
}

/** Bidirectional host <-> agent path mapping (longest prefix wins). */
export class PathMap {
  constructor(readonly mounts: Mount[]) {}

  static identity(): PathMap {
    return new PathMap([]);
  }

  get isIdentity(): boolean {
    return this.mounts.length === 0;
  }

  toAgent(hostPath: string): string | null {
    if (this.isIdentity) return hostPath;
    let best: Mount | null = null;
    for (const m of this.mounts) {
      if ((hostPath === m.host || hostPath.startsWith(m.host + sep)) && (!best || m.host.length > best.host.length)) best = m;
    }
    if (!best) return null;
    const rel = relative(best.host, hostPath);
    return rel ? `${best.agent}/${rel.split(sep).join("/")}` : best.agent;
  }

  toHost(agentPath: string): string | null {
    if (this.isIdentity) return agentPath;
    let best: Mount | null = null;
    for (const m of this.mounts) {
      if ((agentPath === m.agent || agentPath.startsWith(`${m.agent}/`)) && (!best || m.agent.length > best.agent.length)) best = m;
    }
    if (!best) return null;
    const rel = agentPath.slice(best.agent.length).replace(/^\//, "");
    return rel ? join(best.host, rel) : best.host;
  }
}
