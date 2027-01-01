export const exposures = ["direct", "deferred", "codemode", "hidden"] as const;
export type Exposure = (typeof exposures)[number];
export type McpKind = "session" | "managed" | "http";
export type McpDraft = {
  name: string;
  kind: McpKind;
  command: string;
  args: string[];
  url: string;
  cwd: string;
  exposure: Exposure;
  enabled: boolean;
  timeout: number;
  templateId?: string;
};
export type McpServer = McpDraft & { id: string; revision: number; keys: string[] };
export type McpChange =
  | { type: "save"; draft: McpDraft; edit?: { id: string; revision: number; removeKeys?: string[] }; values: Record<string, string | null> }
  | { type: "remove"; id: string; revision: number }
  | { type: "import"; json: string };
export type McpStatus = {
  available: boolean;
  invalid: boolean;
  servers: { name: string; state: string; exposure: string; count: number }[];
  tools: string[];
  toolNamespaces?: Record<string, string>;
};
export const defaultServer = (): McpDraft => ({
  name: "",
  kind: "session",
  command: "",
  args: [],
  url: "",
  cwd: "",
  exposure: "direct",
  enabled: false,
  timeout: 60,
});
export const namespace = (name: string) => name.replaceAll("-", "_");
export const mcpNamespace = (name: string) => "mcp__" + namespace(name);
// A tool name alone cannot identify its owner. Both server and tool names
// can contain underscores, including the double underscore separator.
export function toolNamespace(tool: string, value: unknown): string | undefined {
  return typeof value === "string" && /^mcp__\w{1,128}$/.test(value) && tool.startsWith(value + "__") ? value : undefined;
}
// Only settings that identify the recipient of a private value belong here.
export function mcpDestination(draft: McpDraft, args: string[] | string = draft.args): string {
  const { kind, url, command, cwd, templateId } = draft;
  return JSON.stringify(kind === "http" ? [kind, url] : [kind, command, args, cwd, templateId]);
}
export function validServerName(v: unknown): v is string {
  return typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(v) && !namespace(v).includes("__") && !Object.hasOwn(Object.prototype, v);
}
export function applies(server: McpDraft & { id: string }, overrides?: Record<string, boolean>, templateId?: string) {
  return (overrides?.[server.id] ?? server.enabled) && (!server.templateId || server.templateId === templateId);
}
