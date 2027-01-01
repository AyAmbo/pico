import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, it, expect } from "vitest";
import { defaultPolicy, mergePolicy, normalizeOverride, toolDecision } from "@shared/policy";
import { defaultServer } from "@shared/mcp";
import { ResourceService } from "../../src/main/pi/resources";
import { McpLibrary, runtimeServers } from "../../src/main/pi/mcp";
import { agentView, prepareSessionFiles } from "../../src/main/sessions/session-files";
import { sessionPaths, ensureSessionDirs } from "../../src/main/sessions/layout";

let dir: string, library: McpLibrary;
const draft = { ...defaultServer(), name: "my-server", command: "node", args: ["example.mjs"] };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pico-mcp-"));
  library = new McpLibrary(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("keeps local MCP files isolated and never follows links or copies the profile file", async () => {
  const root = join(dir, "agent");
  mkdirSync(root);
  writeFileSync(join(root, "mcp.json"), "shared");
  const setup = async (id: string) => {
    const paths = sessionPaths(dir, id);
    ensureSessionDirs(paths);
    await prepareSessionFiles(paths, root, { extensions: [], skills: [], prompts: [], installFailures: [], scannedAt: null }, defaultPolicy());
    return agentView(paths);
  };
  const view = await setup("worker");
  expect(existsSync(join(view, "mcp.json"))).toBe(false);
  for (const name of ["mcp.json", "mcp-auth.json", "other.json"]) writeFileSync(join(view, name), "private");
  await setup("worker");
  expect(readFileSync(join(view, "mcp-auth.json"), "utf8")).toBe("private");
  expect(readFileSync(join(view, "mcp.json"), "utf8")).toBe("private");
  expect(existsSync(join(view, "other.json"))).toBe(false);
  expect(readFileSync(join(root, "mcp.json"), "utf8")).toBe("shared");
  const second = await setup("second");
  symlinkSync(join(root, "mcp.json"), join(second, "mcp.json"));
  await setup("second");
  expect(existsSync(join(second, "mcp.json"))).toBe(false);
  expect(existsSync(join(second, "mcp-auth.json"))).toBe(false);
});

it("checks per-server selection, template and builtin before releasing private data", () => {
  const [server] = library.change({ type: "save", draft: { ...draft, kind: "managed", templateId: "developer" }, values: { TOKEN: "private-example" } });
  expect(server!.keys).toEqual(["TOKEN"]);
  expect(statSync(join(dir, "pico-mcp.json")).mode & 0o777).toBe(0o600);
  const policy = defaultPolicy();
  expect(library.selected(policy, "developer").entries).toHaveLength(0);
  const enabled = mergePolicy(policy, { mcp: { [server!.id]: true } });
  expect(library.selected(enabled, "standard").entries).toHaveLength(0);
  const entries = library.selected(enabled, "developer").entries;
  expect(entries[0]?.values.TOKEN).toBe("private-example");
  expect(JSON.stringify([library.list(), runtimeServers(entries), library.export(server!.id)])).not.toContain("private-example");
  enabled.extensions["builtin:mcp"] = false;
  expect(library.selected(enabled, "developer").entries).toHaveLength(0);
  const json = JSON.stringify(library.export(server!.id));
  library.change({ type: "remove", ...server! });
  const [copy] = library.change({ type: "import", json });
  expect(copy?.id).not.toBe(server!.id);
  expect(copy).toMatchObject({ kind: "managed", templateId: "developer", enabled: false, keys: [] });
});

it("starts imports off, masks header values, and rejects changed targets reusing an existing credential", () => {
  const [remote] = library.change({
    type: "import",
    json: JSON.stringify({ mcpServers: { docs: { url: "https://example.org/mcp", headers: { Authorization: "synthetic" }, enabled: true } } }),
  });
  expect(remote).toMatchObject({ enabled: false, keys: ["Authorization"] });
  expect(() => library.change({ type: "save", edit: remote, draft: { ...remote!, url: "https://example.net/" }, values: { Authorization: null } })).toThrow(
    /credentials/,
  );
  const [current] = library.change({ type: "save", edit: remote, draft: { ...remote!, enabled: true }, values: { Authorization: null } });
  expect(library.selected(defaultPolicy()).entries[0]?.values.Authorization).toBe("synthetic");
  expect(() => library.change({ type: "remove", ...remote! })).toThrow(/changed/);
  expect(() => library.change({ type: "save", edit: current, draft: { ...current! }, values: { Authorization: "wrong\r\nvalue" } })).toThrow(/value/);
  expect(() => library.change({ type: "save", draft: { ...current!, url: "https://user:pass@example.org/" }, values: {} })).toThrow(/credentials/);
});
it("keeps all saved values until explicit removal and requires fresh values for another destination", () => {
  const [server] = library.change({ type: "save", draft, values: { FIRST: "one", SECOND: "two" } });
  const edit = { id: server!.id, revision: server!.revision };
  const file = join(dir, "pico-mcp.json");
  const original = readFileSync(file, "utf8");
  expect(() => library.change({ type: "save", draft, edit, values: { FIRST: null } })).toThrow(/remov/i);
  for (const change of [{ kind: "managed" as const }, { templateId: "other" }, { command: "other" }, { args: ["other.js"] }, { cwd: "/tmp" }]) {
    expect(() => library.change({ type: "save", draft: { ...draft, ...change }, edit, values: { FIRST: null, SECOND: null } })).toThrow(/credentials/);
  }
  expect(readFileSync(file, "utf8")).toBe(original);
  const [updated] = library.change({ type: "save", draft, edit: { ...edit, removeKeys: ["SECOND"] }, values: { FIRST: null } });
  expect(updated!.keys).toEqual(["FIRST"]);
  expect(JSON.parse(readFileSync(file, "utf8"))[0].values).toEqual({ FIRST: "one" });
});
it("refuses ambiguous namespaces, unsafe failures and partial imports", () => {
  library.change({ type: "save", draft, values: {} });
  expect(() => library.change({ type: "save", draft: { ...draft, name: "my_server" }, values: {} })).toThrow(/unique/);
  expect(() =>
    library.change({ type: "import", json: JSON.stringify({ mcpServers: { one: { command: "first" }, two: { url: "file:///example" } } }) }),
  ).toThrow();
  expect(library.list()).toHaveLength(1);
});

it("asks about new MCP tools and resources and respects explicit overrides and deny rules", () => {
  const p = defaultPolicy();
  const t = "mcp__test__ping";
  expect(toolDecision(p, t)).toBe("ask");
  expect(toolDecision(p, "read_mcp_resource")).toBe("ask");
  expect(toolDecision(p, "extension")).toBe("allow");
  const o = normalizeOverride(p, { tools: { [t]: "allow", "mcp__*": "deny" } });
  expect(toolDecision(mergePolicy(p, o), t)).toBe("allow");
  expect(toolDecision(mergePolicy(p, o), "mcp__other__ping")).toBe("deny");
  expect(toolDecision(mergePolicy(p, { tools: { "*": "deny" } }), t)).toBe("deny");
  expect(toolDecision(mergePolicy(p, normalizeOverride(p, { tools: { "*": "deny", "mcp__*": "ask" } })), t)).toBe("ask");
});

it("disables MCP on invalid portable data and never overwrites the original", () => {
  const file = join(dir, "pico-mcp.json");
  writeFileSync(file, "broken");
  expect(library.selected(defaultPolicy())).toMatchObject({ invalid: true, entries: [] });
  expect(() => library.change({ type: "save", draft, values: {} })).toThrow(/restore/i);
  expect(readFileSync(file, "utf8")).toBe("broken");
});

it("encodes the literal config syntax for pi only, including a leading exclamation mark", () => {
  const values = { NOTE: "!text $X ${Y} $$ $!" };
  library.change({ type: "save", draft: { ...draft, enabled: true }, values });
  library.change({ type: "save", draft: { ...draft, enabled: true, kind: "http", url: "https://example.org", name: "remote" }, values });
  const entries = library.selected(defaultPolicy()).entries;
  const [local, remote] = runtimeServers(entries);
  const expected = { NOTE: "$!text $$X $${Y} $$$$ $$!" };
  expect(local?.config).toMatchObject({ env: expected });
  expect(remote?.config).toMatchObject({ headers: expected });
  expect(entries[0]?.values).toEqual(values);
});

it("discards old shared MCP discoveries but keeps the local report and other extension tools", () => {
  const resources = new ResourceService({} as never);
  const local = sessionPaths(dir, "local").state;
  mkdirSync(local, { recursive: true });
  const tool = { name: "mcp__sample__ping", extensionId: "builtin:mcp" };
  const file = join(dir, "inventory.json");
  writeFileSync(file, JSON.stringify({ tools: [tool, { name: "regular", extensionId: "package" }], commands: [] }));
  writeFileSync(join(local, "inventory.json"), JSON.stringify({ tools: [tool] }));
  expect(resources.inventory(dir).tools).not.toContainEqual(tool);
  expect(resources.inventory(dir, local).tools).toContainEqual(tool);
  expect(resources.inventory(dir).tools.some((t) => t.name === "regular")).toBe(true);
  resources.recordReport(dir, { tools: [{ ...tool, sourceInfo: { path: "builtin:mcp" } }] }, [], {} as never);
  expect(readFileSync(file, "utf8")).not.toContain(tool.name);
  const server = library.change({ type: "save", draft, values: {} })[0]!;
  const shared = { ...tool, name: "mcp__my_server__ping", mcpNamespace: "mcp__my_server" };
  resources.recordReport(dir, { tools: [tool, shared] }, [], {} as never, [server]);
  expect(resources.inventory(dir).tools).toContainEqual(shared);
  expect(resources.inventory(dir).tools).not.toContainEqual(tool);
  // Neither another session nor a driver still using a superseded definition
  // can clear the current discovery. An empty current report does clear it.
  resources.recordReport(dir, { tools: [] }, [], {} as never, []);
  resources.recordReport(dir, { tools: [] }, [], {} as never, [{ ...server, revision: server.revision - 1 }]);
  expect(resources.inventory(dir).tools).toContainEqual(shared);
  resources.recordReport(dir, { tools: [] }, [], {} as never, [server]);
  expect(resources.inventory(dir).tools).not.toContainEqual(shared);
  expect(resources.inventory(dir, local).tools).toContainEqual(tool);
  resources.recordReport(dir, { tools: [shared] }, [], {} as never, [server]);
  expect(resources.inventory(dir).tools).toContainEqual(shared);
  library.change({ type: "remove", id: server.id, revision: server.revision });
  expect(resources.inventory(dir).tools).not.toContainEqual(shared);
});

it("keeps overlapping server namespaces separate, including after a profile cache upgrade", () => {
  const resources = new ResourceService({} as never);
  const server = library.change({ type: "save", draft: { ...draft, name: "sample" }, values: {} })[0]!;
  const old = { id: server.id, revision: server.revision, tools: ["mcp__sample___stale"] };
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({ tools: [], commands: [], mcp: [old] }));
  const names = () =>
    resources
      .inventory(dir)
      .tools.filter((t) => t.name.startsWith("mcp__"))
      .map((t) => t.name);
  expect(names()).toEqual([]);
  const tools = [
    { name: "mcp__sample__ping", mcpNamespace: "mcp__sample" },
    { name: "mcp__sample___underscore", mcpNamespace: "mcp__sample" },
    { name: "mcp__sample___local", mcpNamespace: "mcp__sample_" },
    { name: "mcp__sample__dev__local", mcpNamespace: "mcp__sample__dev" },
    { name: "mcp__sample__unknown" },
  ];
  resources.recordReport(dir, { tools }, [], {} as never, [server]);
  expect(names()).toEqual(["mcp__sample__ping", "mcp__sample___underscore"]);
});
