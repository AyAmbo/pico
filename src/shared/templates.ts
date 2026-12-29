// Template files are portable data, never fragments of a Containerfile or shell commands.
export const BASES = {
  minimal: { name: "Minimal", description: "Node.js, pnpm, Python 3, Git, curl, jq, ripgrep and fd.", extra: [] },
  standard: { name: "Standard", description: "Python with pip and Pillow, ImageMagick, PDF tools and text recognition.", extra: [] },
  developer: {
    name: "Developer",
    description: "Standard plus C/C++, Make, CMake, GDB and Python headers.",
    extra: ["build-essential", "cmake", "gdb", "pkg-config", "python3-dev"],
  },
  multimedia: { name: "Multimedia", description: "Standard plus FFmpeg and ffprobe for video and audio files.", extra: ["ffmpeg"] },
  "data-science": {
    name: "Data science",
    description: "Standard plus NumPy, pandas, SciPy and Matplotlib.",
    extra: ["python3-numpy", "python3-pandas", "python3-scipy", "python3-matplotlib"],
  },
} as const;
export type TemplateBase = keyof typeof BASES;
export type Family = "apt" | "pip" | "npm";
export interface Packages {
  apt: string[];
  pip: string[];
  npm: string[];
}
export interface TemplateDraft extends Packages {
  name: string;
  base: TemplateBase;
}
export interface ContainerTemplate extends TemplateDraft {
  id: string;
  version: number;
}
export interface TemplateCatalog {
  defaultId: string;
  templates: (ContainerTemplate & { ready: boolean })[];
}
export interface SoftwareInfo extends Packages {
  running: boolean;
  toolsBytes?: number;
  cacheBytes?: number;
  missing: string[];
  error?: string;
}
export const BUILTINS: ContainerTemplate[] = (Object.keys(BASES) as TemplateBase[]).map((base) => ({
  id: base,
  base,
  name: BASES[base].name,
  version: 1,
  apt: [],
  pip: [],
  npm: [],
}));
export const PYTHON_TOOLS = ["python3-venv", "python3-pip"];
export const STANDARD_TOOLS = [...PYTHON_TOOLS, "python3-pil", "imagemagick", "file", "poppler-utils", "tesseract-ocr"];
export const FAMILIES: Family[] = ["apt", "pip", "npm"];

export function templatePackages(t: TemplateDraft): Packages {
  const base = t.base === "minimal" ? (t.pip.length ? PYTHON_TOOLS : []) : STANDARD_TOOLS;
  return { apt: [...new Set([...base, ...BASES[t.base].extra, ...t.apt])].sort(), pip: [...t.pip].sort(), npm: [...t.npm].sort() };
}

const patterns = {
  apt: /^[a-z0-9][a-z0-9.+-]+$/,
  pip: /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:==[A-Za-z0-9][A-Za-z0-9_.+-]*)?$/,
  npm: /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)?$/,
};
export function validPackage(family: Family, value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 160 && !/\s|\.\./.test(value) && patterns[family].test(value) && !(family === "apt" && value.endsWith("-"))
  );
}
export function packageList(family: Family, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 150) throw new Error("Provide up to 150 " + family + " package names.");
  for (const name of raw)
    if (!validPackage(family, name)) throw new Error("Invalid " + family + " package name. Use registry names without options, paths or URLs.");
  return [...new Set<string>(raw)];
}
export function parseDraft(value: unknown): TemplateDraft {
  const v = value as TemplateDraft;
  if (!v || typeof v.name !== "string" || !v.name.trim() || v.name.length > 64 || /[\x00-\x1f]/.test(v.name))
    throw new Error("Enter a template name of up to 64 characters.");
  if (typeof v.base !== "string" || !Object.hasOwn(BASES, v.base)) throw new Error("Choose a built-in base.");
  return { name: v.name.trim(), base: v.base, apt: packageList("apt", v.apt), pip: packageList("pip", v.pip), npm: packageList("npm", v.npm) };
}
export function parseTemplate(value: unknown): ContainerTemplate {
  const draft = parseDraft(value);
  const { id, version } = value as ContainerTemplate;
  if (typeof id !== "string" || !Number.isSafeInteger(version) || version < 1) throw new Error("Invalid template revision.");
  const builtin = BUILTINS.find((t) => t.id === id);
  if (builtin) {
    if (version !== builtin.version || builtin.base !== draft.base || FAMILIES.some((k) => draft[k].length)) throw new Error("Invalid built-in template.");
    return { ...builtin };
  }
  if (!/^custom-[a-f0-9]{12}$/.test(id)) throw new Error("Invalid template ID.");
  return { ...draft, id, version };
}
