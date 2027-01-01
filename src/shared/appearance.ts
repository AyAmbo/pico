export type Mode = "light" | "dark";
export type Swatch = { canvas: string; accent: string };
export type ThemePair = { name: string; light: Swatch; dark: Swatch };
export const builtins: ThemePair[] = [
  { name: "Pico", light: { canvas: "#ffffff", accent: "#ff7a1a" }, dark: { canvas: "#000000", accent: "#ff7a1a" } },
  { name: "Harbor", light: { canvas: "#f0f6ff", accent: "#2563eb" }, dark: { canvas: "#111b2d", accent: "#79b8ff" } },
  { name: "Grove", light: { canvas: "#f1f8f2", accent: "#047857" }, dark: { canvas: "#0e201d", accent: "#47d7ac" } },
  { name: "Iris", light: { canvas: "#f8f4ff", accent: "#7c3aed" }, dark: { canvas: "#1e182d", accent: "#bd9bff" } },
  { name: "Clay", light: { canvas: "#fcf5e8", accent: "#b54529" }, dark: { canvas: "#281c1a", accent: "#ff9677" } },
  { name: "Graphite", light: { canvas: "#f1f2f4", accent: "#424e64" }, dark: { canvas: "#191c21", accent: "#cad5ea" } },
];
export const fonts = [
  "Default",
  "System",
  "Inter",
  "Noto Sans",
  "Noto Serif",
  "DejaVu Sans",
  "DejaVu Serif",
  "Ubuntu",
  "Cantarell",
  "JetBrains Mono",
  "Fira Code",
  "DejaVu Sans Mono",
  "Liberation Mono",
  "Monospace",
];
export interface Appearance {
  light: string;
  dark: string;
  custom: ThemePair[];
  uiFont: string;
  chatFont: string;
  codeFont: string;
  terminalFont: string;
  terminalSize: number;
  codeSize: number;
  motion: "system" | "reduced" | "full";
  math: boolean;
}
export function normalizeSwatch(s: Partial<Swatch> | undefined, mode: Mode): Swatch | undefined {
  const hex = /^#[0-9a-f]{6}$/i;
  if (!s || typeof s.canvas !== "string" || typeof s.accent !== "string" || !hex.test(s.canvas) || !hex.test(s.accent)) return;
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(s.canvas!.slice(i, i + 2), 16));
  const brightness = 0.213 * r + 0.715 * g + 0.072 * b;
  if (mode === "dark" ? brightness > 60 : brightness < 210) return;
  return { canvas: s.canvas, accent: s.accent };
}
export function normalizePair(p?: Partial<ThemePair>): ThemePair | undefined {
  const name = typeof p?.name === "string" ? p.name.trim().slice(0, 40) : "";
  const light = normalizeSwatch(p?.light, "light"),
    dark = normalizeSwatch(p?.dark, "dark");
  if (name && light && dark) return { name, light, dark };
}
export function appearance(p?: Partial<Appearance> | null): Appearance {
  const names = new Set(builtins.map((x) => x.name));
  const custom: ThemePair[] = [];
  if (Array.isArray(p?.custom))
    for (const item of p.custom.slice(0, 40)) {
      const pair = normalizePair(item);
      if (pair && !names.has(pair.name)) {
        names.add(pair.name);
        custom.push(pair);
      }
    }
  const font = (x?: string) => (x && fonts.includes(x) ? x : "Default");
  const size = (n: number | undefined, fallback: number) => (typeof n === "number" && n >= 10 && n <= 26 ? n : fallback);
  return {
    light: p?.light && names.has(p.light) ? p.light : "Pico",
    dark: p?.dark && names.has(p.dark) ? p.dark : "Pico",
    custom,
    uiFont: font(p?.uiFont),
    chatFont: font(p?.chatFont),
    codeFont: font(p?.codeFont),
    terminalFont: font(p?.terminalFont),
    terminalSize: size(p?.terminalSize, 13.5),
    codeSize: size(p?.codeSize, 14),
    motion: p?.motion === "reduced" || p?.motion === "full" ? p.motion : "system",
    math: p?.math !== false,
  };
}
export const commands = {
  palette: ["Search commands", "Ctrl+Shift+P"],
  theme: ["Choose theme", "Ctrl+Alt+A"],
  cycle: ["Cycle theme mode", "Ctrl+Alt+Shift+A"],
  new: ["New session", "Ctrl+N"],
  search: ["Search sessions", "Ctrl+K"],
  next: ["Next approval", "Ctrl+Shift+Y"],
  sidebar: ["Toggle sidebar", "Ctrl+B"],
  terminal: ["Toggle chat / terminal view", "Ctrl+J"],
  settings: ["Settings", "Ctrl+,"],
  shortcuts: ["Keyboard shortcuts", ""],
  providers: ["Manage providers", ""],
  templates: ["Container templates", ""],
  skills: ["Manage skills", ""],
  mcp: ["Manage MCP servers", ""],
  files: ["Session files", ""],
  permissions: ["Session permissions", ""],
  container: ["Session container", ""],
  access: ["Session folders", ""],
  chat: ["Session conversation", ""],
  metrics: ["Profile metrics", ""],
  containers: ["Manage containers", ""],
  extensions: ["Manage extensions", ""],
  profiles: ["Manage profiles", ""],
  zoomIn: ["Zoom in", "Ctrl+="],
  zoomOut: ["Zoom out", "Ctrl+-"],
  resetZoom: ["Reset zoom", "Ctrl+0"],
} as const;
export type Command = keyof typeof commands;
export const commandIds = Object.keys(commands) as Command[];
export type Bindings = Partial<Record<Command, string>>;
export function chord(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }) {
  if (!e.ctrlKey && !e.metaKey) return "";
  if (e.key === "+") return "Ctrl+=";
  return "Ctrl+" + (e.altKey ? "Alt+" : "") + (e.shiftKey ? "Shift+" : "") + e.key.toUpperCase();
}
export const binding = (id: Command, b?: Bindings) => b?.[id] ?? commands[id][1];
export const validKey = (k: string) => /^Ctrl\+(Alt\+)?(Shift\+)?[A-Z0-9,=\-]$/.test(k) && !/^Ctrl\+((Shift\+)?[ACVXZRF]|[PWTQSY])$/.test(k);
export function bindings(input?: Bindings | null): Bindings {
  const result: Bindings = {},
    used = new Set<string>();
  for (const id of commandIds) {
    const key = input?.[id];
    if (typeof key === "string" && validKey(key)) result[id] = key;
    const active = binding(id, result);
    if (active && used.has(active)) return {};
    used.add(active);
  }
  return result;
}
