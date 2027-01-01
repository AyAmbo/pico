import { mkdtempSync, mkdirSync, rmSync as removeTemp, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolPathResolver } from "../../src/bridge/tool-paths";
import { describe, expect, it } from "vitest";
import { defaultPolicy, permissionPatch, evaluateToolCall, mergePolicy, normalizeOverride, pathAccess, resolvePosix, toolDecision } from "@shared/policy";
import type { BridgePolicyFile, Grant } from "@shared/types";

const grant = (id: string, mode: "ro" | "rw" = "rw"): Grant => ({ id, hostPath: `/fixtures/${id}`, mode, name: id, addedAt: "" });

describe("policy merge", () => {
  it("preserves overlapping edits and reset removes only the chosen override", () => {
    const defaults = defaultPolicy();
    let current: import("@shared/types").PolicyOverride = { mcp: { one: false, two: true }, grantsAdded: [grant("a")] };
    for (const change of [
      { key: "tools", name: "read", value: "ask" },
      { key: "mcp", name: "three", value: false },
      { key: "mcp", name: "one", value: null },
    ] as const)
      current = normalizeOverride(defaults, { ...current, ...permissionPatch(current, change) });
    expect(current).toEqual({ tools: { read: "ask" }, mcp: { two: true, three: false }, grantsAdded: [grant("a")] });
    expect(() => permissionPatch(current, { key: "mcp", name: "one", value: "ask" })).toThrow();
  });
  it("applies session overrides on top of defaults", () => {
    const d = { ...defaultPolicy(), grants: [grant("a"), grant("b")] };
    const eff = mergePolicy(d, { tools: { bash: "ask" }, grantsRemoved: ["a"], grantsAdded: [grant("c", "ro")], workspaceMode: "ro" });
    expect(toolDecision(eff, "bash")).toBe("ask");
    expect(toolDecision(eff, "read")).toBe("allow");
    expect(eff.grants.map((g) => g.id)).toEqual(["b", "c"]);
    expect(eff.workspaceMode).toBe("ro");
    // defaults untouched
    expect(d.tools.bash).toBe("allow");
  });

  it("falls back to * for unknown tools", () => {
    const p = { ...defaultPolicy(), tools: { "*": "ask" as const } };
    expect(toolDecision(p, "mcp__x__y")).toBe("ask");
  });

  it("keeps a tool override that differs from the session's own fallback", () => {
    const d = defaultPolicy(); // "*" = allow
    const o = normalizeOverride(d, { tools: { "*": "ask", custom_tool: "allow" } });
    expect(o.tools).toEqual({ "*": "ask", custom_tool: "allow" });
  });

  it("normalizes overrides to a sparse diff", () => {
    const d = defaultPolicy();
    const o = normalizeOverride(d, { tools: { bash: "allow", write: "deny" }, extensions: { "npm:x|index.ts": true }, workspaceMode: "rw" });
    // tools equal to the default are dropped; explicit resource toggles are kept (their pi default is unknown here)
    expect(o).toEqual({ tools: { write: "deny" }, extensions: { "npm:x|index.ts": true } });
  });
});

describe("path rules", () => {
  const policy: BridgePolicyFile = {
    version: 1,
    tools: { "*": "allow", write: "allow" },
    paths: [
      { path: "/workspace", mode: "rw" },
      { path: "/grants/docs", mode: "ro" },
    ],
    denyPaths: ["/pico/agent/auth.json", "/pico/policy"],
    disabledSkills: [],
    updatedAt: "",
  };

  it("resolves relative paths against cwd and blocks traversal", () => {
    expect(resolvePosix("/workspace", "src/../a.ts")).toBe("/workspace/a.ts");
    expect(pathAccess(policy.paths, policy.denyPaths, resolvePosix("/workspace", "../etc/passwd"))).toBe("none");
  });

  it("most specific rule wins and deny paths beat grants", () => {
    expect(pathAccess(policy.paths, policy.denyPaths, "/grants/docs/x.md")).toBe("ro");
    expect(pathAccess(policy.paths, policy.denyPaths, "/workspacefoo")).toBe("none");
    expect(pathAccess([{ path: "/", mode: "rw" }], ["/pico/policy"], "/pico/policy/policy.json")).toBe("none");
  });

  it("reads extension artifacts without following links to protected files or widening write access", () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-tool-path-"));
    try {
      const artifacts = join(dir, "subagent-artifacts");
      const credentials = join(dir, "credentials");
      mkdirSync(artifacts);
      mkdirSync(credentials);
      writeFileSync(join(artifacts, "context.md"), "context");
      writeFileSync(join(credentials, "auth.json"), "{}");
      symlinkSync(join(credentials, "auth.json"), join(artifacts, "alias.md"));
      symlinkSync(join(credentials, "missing"), join(artifacts, "dangling.md"));
      const extended: BridgePolicyFile = {
        ...policy,
        paths: [
          { path: dir, mode: "rw" },
          { path: artifacts, mode: "ro" },
        ],
        denyPaths: [credentials],
      };
      const check = (tool: string, path: string) => evaluateToolCall(extended, dir, tool, { path }, toolPathResolver).decision;
      expect(check("read", "subagent-artifacts/context.md")).toBe("allow");
      expect(check("read", "subagent-artifacts/alias.md")).toBe("deny");
      expect(check("read", "subagent-artifacts/dangling.md")).toBe("deny");
      expect(check("write", "subagent-artifacts/new.md")).toBe("deny");
      expect(check("write", "nested/new.md")).toBe("allow");
    } finally {
      removeTemp(dir, { recursive: true, force: true });
    }
  });

  it("evaluates tool calls", () => {
    expect(evaluateToolCall(policy, "/workspace", "read", { path: "a.ts" }).decision).toBe("allow");
    expect(evaluateToolCall(policy, "/workspace", "write", { path: "/grants/docs/a.md", content: "" }).decision).toBe("deny");
    expect(evaluateToolCall(policy, "/workspace", "read", { path: "/grants/docs/a.md" }).decision).toBe("allow");
    expect(evaluateToolCall(policy, "/workspace", "read", { path: "/pico/agent/auth.json" }).decision).toBe("deny");
    expect(evaluateToolCall(policy, "/workspace", "bash", { command: "cat /pico/agent/auth.json" }).decision).toBe("deny");
    expect(evaluateToolCall({ ...policy, tools: { bash: "ask" } }, "/workspace", "bash", { command: "ls" }).decision).toBe("ask");
    expect(evaluateToolCall({ ...policy, tools: { "*": "deny" } }, "/workspace", "custom_tool", {}).decision).toBe("deny");
  });
});

describe("grant approval", async () => {
  const { mkdtempSync, mkdirSync, symlinkSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const tmp = mkdtempSync(join(tmpdir(), "pico-grant-"));
  process.env.XDG_CONFIG_HOME = join(tmp, "config");
  const { approve, isApproved, rescope } = await import("../../src/main/policy/grant-approval");
  mkdirSync(join(tmp, "a"));
  mkdirSync(join(tmp, "b"));
  symlinkSync(join(tmp, "a"), join(tmp, "link"));

  it("approves only the exact scope, path and mode", () => {
    const g = approve({ id: "g1", hostPath: join(tmp, "a"), mode: "ro" as const, name: "a", addedAt: "" }, "s:p1/s1");
    expect(isApproved(g, ["p:p1", "s:p1/s1"])).toBe(true);
    expect(isApproved(g, ["p:p1", "s:p1/s2"])).toBe(false); // other session
    expect(isApproved({ ...g, mode: "rw" }, ["s:p1/s1"])).toBe(false);
    expect(isApproved({ ...g, scope: "s:p1/s2" }, ["s:p1/s2"])).toBe(false);
    expect(isApproved({ ...g, approval: "0".repeat(32) }, ["s:p1/s1"])).toBe(false);
  });

  it("deactivates a grant whose symlink now points elsewhere", () => {
    const g = approve({ id: "g2", hostPath: join(tmp, "link"), mode: "rw" as const, name: "l", addedAt: "" }, "p:p1");
    expect(isApproved(g, ["p:p1"])).toBe(true);
    rmSync(join(tmp, "link"));
    symlinkSync(join(tmp, "b"), join(tmp, "link"));
    expect(isApproved(g, ["p:p1"])).toBe(false);
  });

  it("moves approvals to a new scope only when they were valid", () => {
    const g = approve({ id: "g3", hostPath: join(tmp, "a"), mode: "ro" as const, name: "a", addedAt: "" }, "p:old");
    expect(isApproved(rescope(g, ["p:old"], "p:new"), ["p:new"])).toBe(true);
    expect(isApproved(rescope({ ...g, approval: "x".repeat(32) }, ["p:old"], "p:new"), ["p:new"])).toBe(false);
  });

  it("applies signed mode overrides only to existing defaults", () => {
    const d = { ...defaultPolicy(), grants: [grant("a")] };
    const m = (mode: "ro" | "rw") => ({ mode, approval: "x", scope: "s:p/s", canonical: "/c" });
    const eff = mergePolicy(d, { grantModes: { a: m("ro"), gone: m("rw") } });
    expect(eff.grants).toHaveLength(1);
    expect(eff.grants[0]).toMatchObject({ id: "a", mode: "ro", approval: "x", scope: "s:p/s" });
  });
});
