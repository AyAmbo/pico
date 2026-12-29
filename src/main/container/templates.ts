import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BUILTINS, parseDraft, parseTemplate, templatePackages, type ContainerTemplate, type TemplateCatalog, type TemplateDraft } from "@shared/templates";
import type { TaskProgress } from "@shared/types";
import { newId } from "../app/paths";
import { readCompleteFile } from "../core/safe-fs";
import { writeJson } from "../core/json-store";
import type { Podman } from "./podman";
import type { ImageService } from "./image";

type Library = { defaultId: string; custom: ContainerTemplate[] };
export function readTemplateFile(path: string): TemplateDraft {
  return parseDraft(JSON.parse(readCompleteFile(path, 128 * 1024).toString("utf8")));
}

/** A session pins its own recipe, so deleting or editing a library entry never changes a live session. */
export class TemplateStore {
  private file: string;
  constructor(profileDir: string) {
    if (!profileDir) throw new Error("No active profile.");
    this.file = join(profileDir, "templates.json");
  }
  read(): Library {
    if (!existsSync(this.file)) return { defaultId: "standard", custom: [] };
    const data = JSON.parse(readCompleteFile(this.file, 8 * 1024 * 1024).toString("utf8")) as Library;
    if (!Array.isArray(data?.custom) || data.custom.length > 100) throw new Error("Invalid template library.");
    const custom = data.custom.map(parseTemplate);
    const ids = new Set([...BUILTINS, ...custom].map((t) => t.id));
    if (ids.size !== BUILTINS.length + custom.length || !ids.has(data.defaultId)) throw new Error("Invalid template IDs in templates.json.");
    return { defaultId: data.defaultId, custom };
  }
  get(id?: string) {
    const data = this.read();
    const t = [...BUILTINS, ...data.custom].find((t) => t.id === (id ?? data.defaultId));
    if (!t) throw new Error("That template is no longer available.");
    return t;
  }
  setDefault(id: string) {
    const data = this.read();
    data.defaultId = this.get(id).id;
    writeJson(this.file, data);
  }
  save(draft: TemplateDraft, change?: { id: string; version: number }): ContainerTemplate {
    const data = this.read();
    const clean = parseDraft(draft);
    if ([...BUILTINS, ...data.custom].some((t) => t.id !== change?.id && t.name.toLowerCase() === clean.name.toLowerCase()))
      throw new Error("Choose a unique template name.");
    const entry = { ...clean, id: "custom-" + newId(), version: 1 };
    if (change) {
      const old = data.custom.find((t) => t.id === change.id);
      if (!old || old.version !== change.version) throw new Error("The template changed. Reopen it before saving.");
      entry.id = old.id;
      entry.version = old.version + 1;
      Object.assign(old, entry);
    } else {
      if (data.custom.length >= 100) throw new Error("A profile can contain up to 100 custom templates.");
      data.custom.push(entry);
    }
    writeJson(this.file, data);
    return entry;
  }
  delete(id: string) {
    const data = this.read();
    if (!data.custom.some((t) => t.id === id)) throw new Error("Only custom templates can be deleted.");
    data.custom = data.custom.filter((t) => t.id !== id);
    if (data.defaultId === id) data.defaultId = "standard";
    writeJson(this.file, data);
  }
}

/** Only pico-generated instructions go into the empty build context. Never mount a session or commit a worker. */
export function templateRecipe(baseImage: string, template: TemplateDraft): string {
  const { apt, pip, npm } = templatePackages(parseDraft(template));
  if (!apt.length && !npm.length && !pip.length) return "";
  const lines = ["FROM " + baseImage];
  if (apt.length)
    lines.push(
      "RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -- " + apt.join(" ") + " && rm -rf /var/lib/apt/lists/*",
    );
  if (pip.length) {
    lines.push(
      "RUN " +
        JSON.stringify([
          "python3",
          "-m",
          "pip",
          "install",
          "--disable-pip-version-check",
          "--no-input",
          "--only-binary=:all:",
          "--no-cache-dir",
          "--target=/opt/pico-python",
          ...pip,
        ]),
    );
    lines.push(
      "RUN " +
        JSON.stringify([
          "python3",
          "-c",
          "import pathlib,site; (pathlib.Path(site.getsitepackages()[0])/'pico-template.pth').write_text('/opt/pico-python\\n')",
        ]),
    );
  }
  if (npm.length)
    lines.push(
      "RUN " +
        JSON.stringify([
          "/usr/bin/env",
          "PNPM_HOME=/opt/pico-npm",
          "PATH=/opt/pico-npm/bin:/usr/local/bin:/usr/bin:/bin",
          "/usr/local/bin/pnpm",
          "add",
          "--global",
          "--ignore-scripts",
          "--ignore-pnpmfile",
          ...npm,
        ]),
    );
  return lines.join("\n") + "\n";
}

export class TemplateImages {
  private jobs = new Map<string, Promise<string>>();
  constructor(
    private podman: Podman,
    private images: ImageService,
    private tmp: string,
    private report: (p: TaskProgress) => void,
  ) {}
  tag(t: TemplateDraft) {
    const base = this.images.tag();
    const recipe = templateRecipe(base, t);
    return recipe ? "localhost/pico-template:" + createHash("sha256").update(recipe).digest("hex").slice(0, 24) : base;
  }
  async catalog(store: TemplateStore): Promise<TemplateCatalog> {
    const { defaultId, custom } = store.read();
    const result = await this.podman.exec(["images", "--format", "{{.Repository}}:{{.Tag}}"]);
    const ready = new Set(result.stdout.split("\n"));
    return { defaultId, templates: [...BUILTINS, ...custom].map((t) => ({ ...t, ready: ready.has(this.tag(t)) })) };
  }
  async ensure(t: ContainerTemplate, backend: string, explicit = false): Promise<string> {
    const tag = this.tag(t);
    if (await this.podman.imageExists(tag)) return tag;
    if (!explicit && !BUILTINS.some((b) => b.id === t.id)) {
      throw new Error("Build this custom template first in the session’s Container tab. You can also choose another template.");
    }
    const current = this.jobs.get(tag);
    if (current) return current;
    const job = this.build(t, tag, backend).finally(() => this.jobs.delete(tag));
    this.jobs.set(tag, job);
    return job;
  }
  private async build(t: ContainerTemplate, tag: string, backend: string) {
    const dir = mkdtempSync(join(this.tmp, "template-"));
    const base = { id: tag, title: "Building " + t.name + " container template" };
    let log = "";
    this.report({ ...base, state: "running", message: "Downloading packages in a separate build container…" });
    try {
      writeFileSync(join(dir, "Containerfile"), templateRecipe(this.images.tag(), t));
      const net = backend === "pasta" ? "pasta" : "slirp4netns";
      const r = await this.podman.exec(["build", "--pull=never", "--http-proxy=false", "--network", net, "--layers", "-t", tag, dir], {
        timeoutMs: 30 * 60_000,
        onLog: (s) => {
          log = (log + s).slice(-4096);
          this.report({ ...base, state: "running", log });
        },
      });
      if (r.code !== 0) throw new Error("Could not build " + t.name + ". " + (r.timedOut ? "The build timed out." : (r.stderr || log).trim().slice(-800)));
      this.report({ ...base, state: "done", message: "Template ready", log });
      return tag;
    } catch (e) {
      this.report({ ...base, state: "error", message: (e as Error).message, log });
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
