import { logger } from "../core/log";
import type { Podman } from "./podman";
import type { ContainerRuntime } from "./runtime";
import { managementTargets } from "./overview";

const log = logger("container-recovery");

/** A previous app process may have left workers with old mounts. Until the first
 * successful inventory, no session container may start. Subsequent attempts only
 * touch unresolved workers, so retrying cannot stop work started in this run. */
export class ContainerRecovery {
  private pending: Set<string> | "all" = "all";
  private checking?: Promise<void>;

  constructor(
    private readonly owner: string,
    private readonly podman: Pick<Podman, "listContainers">,
    private readonly runtime: Pick<ContainerRuntime, "stop">,
  ) {}

  unknown(name: string) {
    return this.pending === "all" || this.pending.has(name);
  }

  get warning(): string[] | undefined {
    if (this.pending === "all") return [];
    if (this.pending.size) return [...this.pending];
  }

  check(): Promise<void> {
    if (!this.warning) return Promise.resolve();
    return (this.checking ??= this.inspect().finally(() => {
      this.checking = undefined;
    }));
  }

  private async inspect() {
    const rows = await this.podman.listContainers("pico.root=" + this.owner).catch((err) => {
      log.warn("Could not check previous containers", err);
      return null;
    });
    if (!rows) return;
    if (rows.some((row) => !row.labels["pico.root"])) {
      log.warn("Incomplete ownership information for previous containers");
      return;
    }
    const active = rows.filter((row) => row.labels["pico.root"] === this.owner && row.state !== "exited" && row.state !== "created");
    const failed = new Set<string>();
    await Promise.all(
      managementTargets(active).map(async (row) => {
        const session = row.labels["pico.network-for"] || row.name;
        if (!this.unknown(session)) return;
        try {
          await this.runtime.stop(row.name, row.id);
        } catch (err) {
          log.warn("Could not stop previous container " + row.name, err);
          failed.add(session);
        }
      }),
    );
    this.pending = failed;
  }
}
