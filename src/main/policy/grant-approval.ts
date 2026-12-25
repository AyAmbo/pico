// Folder grants are authorized per machine with an HMAC over (scope, id, canonical path, mode).
//  * key: random secret in ~/.config/pico/grant.key (0600). It is deliberately NOT stored in the
//    portable data folder, so copied or crafted profiles cannot carry active host access.
//  * scope: "p:<profileId>" (profile default) or "s:<profileId>/<sessionId>" (one session), so a
//    grant cannot be moved to another profile or session by editing JSON.
//  * canonical path: the realpath at approval time; if a symlink in the path later points
//    elsewhere the grant becomes inactive.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AccessMode, Grant } from "@shared/types";
import { logger } from "../core/log";

const log = logger("grants");
let key: Buffer | null = null;

function keyFile(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pico", "grant.key");
}

function machineKey(): Buffer {
  if (key) return key;
  const file = keyFile();
  try {
    const k = Buffer.from(readFileSync(file, "utf8").trim(), "hex");
    if (k.length >= 32) return (key = k);
  } catch {
    /* create below */
  }
  const fresh = randomBytes(32);
  try {
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(file, fresh.toString("hex"), { mode: 0o600, flag: "wx" });
    chmodSync(file, 0o600);
    return (key = fresh);
  } catch (err) {
    // Race with another instance, or no writable home: re-read, else use a per-run key.
    try {
      const k = Buffer.from(readFileSync(file, "utf8").trim(), "hex");
      if (k.length >= 32) return (key = k);
    } catch {
      /* fall through */
    }
    // Never derive the key from machine data: use a random key for this run only
    // (approvals made now stop being valid after a restart).
    log.warn("cannot persist the grant key; folder approvals will only last for this run", err);
    return (key = fresh);
  }
}

export const profileScope = (profileId: string) => `p:${profileId}`;
export const sessionScope = (profileId: string, sessionId: string) => `s:${profileId}/${sessionId}`;
export const scopesFor = (profileId: string, sessionId: string | null) =>
  sessionId ? [profileScope(profileId), sessionScope(profileId, sessionId)] : [profileScope(profileId)];

function canonical(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

export function signGrant(g: { id: string; mode: AccessMode }, scope: string, canonicalPath: string): string {
  return createHmac("sha256", machineKey()).update(`${scope}\n${g.id}\n${canonicalPath}\n${g.mode}`).digest("hex").slice(0, 32);
}

/** Bind the Pico grants and their group memberships to this profile and machine. */
export function signCollaboration(profile: string, data: unknown): string {
  return createHmac("sha256", machineKey())
    .update("collaboration\n" + profile + "\n" + JSON.stringify(data))
    .digest("hex");
}

/**
 * Host sessions run pi (and its extensions) directly on this computer. Like folder grants they
 * must be approved here: an imported profile cannot carry that approval.
 */
export function signHostSession(scope: string): string {
  return createHmac("sha256", machineKey()).update(`host-session\n${scope}`).digest("hex").slice(0, 32);
}

export function isHostSessionApproved(approval: unknown, scope: string): boolean {
  return sameSignature(signHostSession(scope), approval);
}

/** Constant-time comparison of a stored signature (untrusted JSON) with the expected one. */
function sameSignature(want: string, got: unknown): boolean {
  if (typeof got !== "string" || !/^[0-9a-f]{32}$/.test(got)) return false;
  return timingSafeEqual(Buffer.from(want, "hex"), Buffer.from(got, "hex"));
}

/** Approve a grant for a scope (records the canonical path it currently resolves to). */
export function approve<T extends Grant>(g: T, scope: string): T {
  const c = canonical(g.hostPath);
  if (!c) throw new Error(`Folder not found: ${g.hostPath}`);
  return { ...g, scope, canonical: c, approval: signGrant(g, scope, c), active: undefined };
}

/** Valid signature, allowed scope, and the path still resolves to the approved target. */
export function isApproved(g: Grant, scopes: string[]): boolean {
  if (typeof g.scope !== "string" || typeof g.canonical !== "string" || typeof g.hostPath !== "string" || !scopes.includes(g.scope)) return false;
  if (canonical(g.hostPath) !== g.canonical) return false;
  return sameSignature(signGrant(g, g.scope, g.canonical), g.approval);
}

/** Annotate grants with their activity for the UI. */
export function annotate(grants: Grant[], scopes: string[]): Grant[] {
  return grants.map((g) => ({ ...g, active: isApproved(g, scopes) }));
}

/** Move an approval from one scope to another (used when the user duplicates or forks). */
export function rescope<T extends Grant>(g: T, from: string[], to: string): T {
  if (!isApproved(g, from)) return g;
  try {
    return approve(g, to);
  } catch {
    return g;
  }
}
