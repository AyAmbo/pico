import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Podman } from "./podman";

export const IMAGE_REPO = "localhost/pico-runtime";
const FILES = ["Containerfile", "pico-init", "pico-run", "pico-wireguard", "../installer/installer.sha256"];

export class ImageService {
  private building: Promise<{ ok: boolean; log: string }> | null = null;

  constructor(
    private readonly podman: Podman,
    private readonly contextDir: string,
  ) {}

  tag(): string {
    const h = createHash("sha256");
    for (const f of FILES) h.update(readFileSync(join(this.contextDir, f)));
    return `${IMAGE_REPO}:${h.digest("hex").slice(0, 12)}`;
  }

  async ready(): Promise<boolean> {
    return this.podman.imageExists(this.tag());
  }

  /** Build (deduplicated while running). */
  build(network: string, onLog: (line: string) => void): Promise<{ ok: boolean; log: string }> {
    if (this.building) return this.building;
    const tag = this.tag();
    const installer = join(dirname(this.contextDir), "installer");
    let log = "";
    this.building = this.podman
      .exec(
        [
          "build",
          "--network",
          network === "pasta" || network === "slirp4netns" ? network : "host",
          "--layers",
          "--build-context",
          `pico-installer=${installer}`,
          "-t",
          tag,
          this.contextDir,
        ],
        {
          timeoutMs: 30 * 60_000,
          onLog: (s) => {
            log += s;
            onLog(s);
          },
        },
      )
      .then((r) => ({ ok: r.code === 0, log: log || r.stderr }))
      .finally(() => {
        this.building = null;
      });
    return this.building;
  }

  get isBuilding(): boolean {
    return this.building !== null;
  }
}
