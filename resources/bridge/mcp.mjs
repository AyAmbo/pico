// Keep pi's client, transports and OAuth store. The profile owns managed
// namespaces, even if a previous setup left a same-named server in mcp.json.
export async function configureMcp(builtins, load, agentDir, selection, disabled, control) {
  const withoutMcp = () => builtins.filter((e) => e.name !== "mcp");
  if (disabled) return withoutMcp();
  if (!selection) return builtins;
  const modules = await Promise.all([load("extensions/mcp/index.js"), load("extensions/mcp/config.js")]).catch(() => null);
  if (!modules?.[0].createMcpExtension || !modules[1].loadMcpConfig) return withoutMcp();
  const [{ createMcpExtension }, { loadMcpConfig, updateMcpServerConfig }] = modules;
  const namespace = (name) => name.replaceAll("-", "_");
  const selected = new Set(selection.entries.map((s) => namespace(s.name)));
  let inactive = new Set(selection.inactive);
  const localNames = new Map();
  const unmanaged = ({ name }) => {
    const key = namespace(name);
    if (selected.has(key)) return false;
    localNames.set(key, inactive.has(key));
    return !inactive.has(key);
  };
  // Refresh the mask for future loads immediately. Only reload pi when
  // a session file or extension actually registered a conflicting name.
  control.reserve = (names) => {
    inactive = new Set(names);
    for (const [name, masked] of localNames) if (masked !== inactive.has(name)) return false;
    return true;
  };
  const source = "pico settings";
  const factory = createMcpExtension({
    loadConfig(ctx) {
      localNames.clear();
      const local = loadMcpConfig({ agentDir, cwd: ctx.cwd, projectTrusted: false });
      return { ...local, servers: [...local.servers.filter(unmanaged), ...selection.entries.map((s) => ({ ...s, source, scope: "global" }))] };
    },
    updateConfig(entry, patch) {
      if (entry.source === source) throw Error("Edit this server under Settings → MCP.");
      updateMcpServerConfig(entry.source, entry.name, patch);
    },
  });
  function install(api) {
    const tools = new Map();
    // Pi keeps tools registered across transient disconnects. A lost
    // companion cannot recover by itself. Use pi's hidden exposure until
    // a successful reconnect registers the server's current tools again.
    control.hide = (name) => {
      const owner = "mcp__" + namespace(name);
      for (const tool of tools.values()) if (tool.namespace?.name === owner) api.registerTool({ ...tool, exposure: "hidden" });
    };
    return factory({
      ...api,
      getMcpServers: () => api.getMcpServers().filter(unmanaged),
      registerTool(definition) {
        if (definition.name.startsWith("mcp__")) tools.set(definition.name, definition);
        return api.registerTool(definition);
      },
    });
  }
  return builtins.map((e) => (e.name !== "mcp" ? e : { ...e, factory: install }));
}

// Pi owns discovery, authentication and reconnection. Read the non-interactive
// /mcp report, never expose the raw diagnostic lines (they can contain stderr).
export function parseStatus(report) {
  const servers = [];
  let invalid = false;
  for (const line of report.split("\n")) {
    if (!line || /^\s/.test(line) || line.startsWith("No MCP servers") || line.startsWith("overridden:")) continue;
    const match =
      /^([\w-]+): (connected|disconnected|starting|failed|disabled|connecting|needs sign-in|closed)(?:, (\d+) tools|, reconnects on next call|, run \/mcp login [\w-]+)? \((direct|codemode|deferred|hidden)\)$/.exec(
        line,
      );
    if (!match) {
      invalid = true;
      continue;
    }
    const [, name, state, count, exposure] = match;
    servers.push({ name, state, count: Number(count || 0), exposure });
  }
  return { servers, invalid };
}
export async function serverStatus(s, reconnect) {
  const cmd = s.extensionRunner.getCommand("mcp");
  const inventory = () => {
    const tools = [];
    const toolNamespaces = {};
    for (const t of s.getAllTools()) {
      if (!t.name.startsWith("mcp__") && !["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(t.name)) continue;
      tools.push(t.name);
      if (t.sourceInfo?.path === "builtin:mcp" && t.namespace?.name) toolNamespaces[t.name] = t.namespace.name;
    }
    return { tools, toolNamespaces };
  };
  if (!cmd || cmd.sourceInfo?.path !== "builtin:mcp") return { available: false, invalid: false, ...inventory(), servers: [] };
  let report = "";
  const ctx = {
    ...s.extensionRunner.createCommandContext(),
    mode: "rpc",
    hasUI: false,
    ui: {
      notify: (text) => {
        report = text;
      },
    },
  };
  if (reconnect) {
    if (!/^[\w-]+$/.test(reconnect) || !s.isIdle) throw Error("Wait until pi is idle to reconnect.");
    await cmd.handler("reconnect " + reconnect, ctx);
  }
  await cmd.handler("", ctx);
  return { ...parseStatus(report), available: true, ...inventory() };
}

// Compare JSON objects by value. Array order matters, but the order in which
// concurrent tools finish does not. Any progress breaks a run of failures.
function failedBatch(turn) {
  const results = turn?.toolResults;
  if (
    !results?.length ||
    !results.every(
      (r) => r.isError && (/^mcp__/.test(r.toolName) || ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(r.toolName)),
    )
  )
    return "";
  const calls = turn.message?.content?.filter?.((part) => part.type === "toolCall");
  if (calls?.length !== results.length) return "";
  const byId = new Map(calls.map((call) => [call.id, call]));
  const keys = [];
  for (const result of results) {
    const call = byId.get(result.toolCallId);
    if (!call || call.name !== result.toolName) return "";
    byId.delete(result.toolCallId);
    keys.push(
      JSON.stringify([call.name, call.arguments], (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((k) => [k, value[k]]),
            )
          : value,
      ),
    );
  }
  return JSON.stringify(keys.sort());
}

export function failureGuard() {
  let last = "",
    repeats = 0;
  return (turn) => {
    const key = failedBatch(turn);
    repeats = key && key === last ? repeats + 1 : 1;
    last = key;
    return repeats === 3;
  };
}
