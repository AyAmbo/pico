import type { PowerSaveBlocker } from "electron";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AppSettings } from "@shared/types";
import { logger } from "../core/log";

const log = logger("power");

// Linux does not reliably deliver Electron's AC/battery change events. Ignore
// peripherals (e.g. a discharging mouse) and unplugged secondary batteries.
export async function onBattery(fallback: () => boolean, root = "/sys/class/power_supply"): Promise<boolean> {
  const names = await readdir(root).catch(() => []);
  const supplies = await Promise.all(names.map((name) => readFile(join(root, name, "uevent"), "utf8").catch(() => "")));
  let battery = false;
  for (const data of supplies) {
    if (/^POWER_SUPPLY_(SCOPE=Device|PRESENT=0)$/m.test(data)) continue;
    if (/^POWER_SUPPLY_TYPE=Battery$/m.test(data)) {
      if (/^POWER_SUPPLY_STATUS=Charging$/m.test(data)) return false;
      battery = true;
    } else if (/^POWER_SUPPLY_ONLINE=1$/m.test(data)) return false;
  }
  return battery || fallback();
}

type Policy = AppSettings["keepAwake"];

/** One OS request shared by all sessions, independent of the renderer. */
export class TurnPower {
  private id?: number;
  private timer?: NodeJS.Timeout;
  private policy?: Policy;
  private revision = 0;
  private clockOffset = 0;
  private closed = false;
  private warned = false;

  constructor(
    private readonly blocker: PowerSaveBlocker,
    private readonly battery: () => Promise<boolean>,
    private readonly afterWake: () => void,
    private readonly failed: () => void,
  ) {}

  update(active: boolean, policy: Policy) {
    const next = active ? policy : undefined;
    if (this.closed || next === this.policy) return;
    this.policy = next;
    clearInterval(this.timer);
    if (active) {
      this.clockOffset = Date.now() - performance.now();
      this.timer = setInterval(() => {
        // Linux's monotonic clock excludes suspend. Some desktops miss the
        // resume signal. A clock adjustment can only trigger a harmless check.
        const offset = Date.now() - performance.now();
        const slept = offset - this.clockOffset > 5000;
        this.clockOffset = offset;
        if (slept) this.resume();
        else if (this.policy !== "off") void this.sync();
      }, 10000);
      this.timer.unref();
    }
    void this.sync();
  }

  private async sync(refresh = false) {
    const revision = ++this.revision;
    try {
      // The desktop may lose its request across suspend.
      if (refresh) this.release();
      const wanted = this.policy === "always" || (this.policy === "ac" && !(await this.battery()));
      if (revision !== this.revision) return;
      if (!wanted) this.release();
      else if (this.id === undefined || !this.blocker.isStarted(this.id)) {
        this.id = this.blocker.start("prevent-app-suspension");
        log.info("Requested automatic sleep prevention during active work");
      }
      this.warned = false;
    } catch (error) {
      if (revision !== this.revision || this.warned) return;
      this.warned = true;
      log.warn("Could not update sleep prevention", error);
      if (!this.closed) this.failed();
    }
  }

  private release() {
    if (this.id === undefined) return;
    this.blocker.stop(this.id);
    this.id = undefined;
    log.info("Released automatic sleep prevention");
  }

  readonly suspend = () => {
    log.info("System suspending");
  };

  readonly resume = () => {
    if (this.closed) return;
    log.info("System resumed, refreshing live sessions");
    this.clockOffset = Date.now() - performance.now();
    void this.sync(true);
    this.afterWake();
  };

  dispose() {
    this.closed = true;
    clearInterval(this.timer);
    this.policy = undefined;
    void this.sync();
  }
}
