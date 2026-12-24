// SessionController — owns one session's runtime: container, the pi driver
// (RPC for chat, PTY for the real TUI), live streaming state, approvals,
// transcript tailing and metrics. Exactly one driver owns pi at a time; every
// driver instance carries a generation number and stale callbacks are ignored.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { sanitizeUiRequest, sanitizeWidgetLines } from "@shared/ui-request";
import { MAX_PORT_FORWARDS } from "@shared/ports";
import type { IPty } from "node-pty";
import type { SessionEventPayload, SessionSnapshot, StreamState } from "@shared/ipc";
import { autoTitle } from "@shared/format";
import { applyAssistantEvent, newStream, toolPartialText } from "@shared/stream";
import type {
  ContainerConfig,
  ContainerState,
  Driver,
  ExtensionUiRequest,
  ExtensionUiResponse,
  ImageContent,
  LiveState,
  MetricRecord,
  PiCommand,
  PiMessage,
  PiModel,
  PortForward,
  SessionEntry,
  SessionMeta,
  SessionStatus,
  SessionSummary,
  TreeNavigation,
} from "@shared/types";
import { activePath, buildIndex, isTreeEntry, mergeEntries, textOf } from "@shared/chat-model";
import { parseJsonl } from "../core/jsonl";
import { isInside, readNoFollow, readTextNoFollow } from "../core/safe-fs";
import { modelsVersion } from "../pi/credentials";
import { writeText } from "../core/json-store";
import { logger } from "../core/log";
import { RpcClient, type RpcRecord } from "../pi/rpc-client";
import { restoreTarget, samePosition } from "./branch-restore";
import { driverCommand, type LaunchInput, type LaunchPlan } from "./launch";
import type { SessionPaths } from "./layout";
import { listTranscripts, trimTranscript, TranscriptTail, transcriptMetadata } from "./transcript";

const log = logger("session");

export interface ControllerHost {
  /** Build a fresh launch plan (policy, mounts, args) for this session. */
  plan(meta: SessionMeta): Promise<{ plan: LaunchPlan; cmdInput: LaunchInput }>;
  /** Ensure the container exists/runs (container runtime only). */
  ensureContainer(plan: LaunchPlan, onLog: (s: string) => void): Promise<void>;
  syncPorts(name: string, ports: PortForward[], strictPort?: number): Promise<void>;
  checkContainer(name: string, id: string): Promise<ContainerState>;
  stopContainer(name: string, expectedId?: string): Promise<void>;
  /** Host session approved on this computer */
  hostApproved(meta: SessionMeta): boolean;
  removeContainer(name: string, expectedId?: string): Promise<void>;
  pauseContainer(name: string): Promise<boolean>;
  unpauseContainer(name: string): Promise<boolean>;
  killPiInContainer(name: string): Promise<void>;
  podmanBin(): Promise<string>;
  writeBridgePolicy(meta: SessionMeta, plan: LaunchPlan): void;
  recordInventory(plan: LaunchPlan, report: unknown): void;
  saveMeta(meta: SessionMeta): void;
  emit(sessionId: string, epoch: string, seq: number, events: SessionEventPayload[]): void;
  emitPty(sessionId: string, data: string, end: number): void;
  emitPtyExit(sessionId: string, code: number | null): void;
  summaryChanged(): void;
  notify(kind: "finished" | "waiting" | "error", meta: SessionMeta, message: string): void;
  isViewed(sessionId: string): boolean;
}

type Outcome = "none" | "finished" | "interrupted" | "error";

const UI_DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

/** What the container's firewall actually allows (resolved subnets/hosts, not preferences). */
export interface EffectiveNet {
  mode: string;
  wireGuardProfileId?: string | null;
  wireGuardHostPorts?: number[];
  subnets: string[];
  hosts: string[];
  /** LAN modes: DNS lookups allowed from inside the container */
  dns: boolean;
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
/** Metric lines are written inside the container: validate their shape. */
function isMetric(r: unknown): r is MetricRecord {
  if (!r || typeof r !== "object") return false;
  const m = r as Record<string, unknown>;
  if (m.type === "tool") return typeof m.toolName === "string" && num(m.durationMs) && num(m.at);
  if (m.type !== "assistant") return false;
  const u = m.usage as Record<string, unknown> | undefined;
  return (
    num(m.messageTs) &&
    num(m.requestStart) &&
    num(m.endAt) &&
    (m.firstTokenAt === null || num(m.firstTokenAt)) &&
    !!u &&
    typeof u === "object" &&
    num(u.input) &&
    num(u.output)
  );
}

export class SessionController {
  meta: SessionMeta;
  private generation = 0;
  private driver: Driver = "none";
  private rpc: RpcClient | null = null;
  private child: ChildProcess | null = null;
  private pty: IPty | null = null;
  private plan: LaunchPlan | null = null;
  private starting: Promise<void> | null = null;
  private busy = false;
  private promptRequests = 0;
  private paused = false;
  private outcome: Outcome = "none";
  private lastError: string | null = null;
  private pendingUi = new Map<string, ExtensionUiRequest>();
  private live: LiveState = { isStreaming: false, isCompacting: false, steeringQueue: [], followUpQueue: [], statusEntries: {}, widgets: {} };
  private stream: StreamState | null = null;
  private pending: PiMessage[] = [];
  private entries: SessionEntry[] = [];
  private tail: TranscriptTail | null = null;
  private tailFile: string | null = null;
  private metrics: MetricRecord[] = [];
  private modelsRestartRequired = false;
  private metricsOffset = 0;
  private metricsIno = 0;
  /** While a driver starts, pi's initial leaf report must not overwrite the saved branch. */
  private restoringLeaf = false;
  private branchRecoveryAvailable = false;
  /** Set by Stop while a driver is starting (before pi runs). */
  private cancelStart = false;
  /** Recent terminal output, replayed when the terminal view is reopened. */
  private ptyBuffer = "";
  /** Total characters emitted by the current PTY (orders live chunks against the history). */
  private ptyTotal = 0;
  readonly epoch = randomUUID();
  private bridgeWatch: NodeJS.Timeout | null = null;
  private bridgeStamp = "";
  private inventoryMtime = 0;
  private seq = 0;
  private outbox: SessionEventPayload[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private editorCapture: { text: string | null } | null = null;
  private closingDriver = false;
  private ptySize = { cols: 120, rows: 32 };
  private opened = false;
  /** Volatile UI backup only. Never written to the transcript or sent to pi. */
  draft = "";
  /** Lifecycle operations (start, stop, switch driver, recreate) run strictly one after another. */
  private ops: Promise<unknown> = Promise.resolve();
  private opsPending = 0;
  private bridgeAborted = false;
  /** A stopped driver can leave a perfectly valid but obsolete bridge.json behind. */
  private driverId = "";
  private bridgeReport: { leafId: string | null; navigation?: TreeNavigation } | null = null;
  /** TTY input is accepted only once pi's TUI is up and back on the saved branch. */
  private ptyAccepting = false;
  /** Counts explicit stops (user, archive, idle, teardown) so queued restarts can yield to them. */
  private stopRequests = 0;
  private applyingChanges = 0;
  private stopFailed = false;
  private pendingSinceStops: number | null = null;
  private lastCommands: PiCommand[] = [];
  /** Incremented whenever the desired container config (mounts, network) changes. */
  private configVersion = 0;

  constructor(
    meta: SessionMeta,
    readonly paths: SessionPaths,
    private readonly host: ControllerHost,
    private readonly idleStopMinutes: () => number,
  ) {
    this.meta = meta;
    this.live.leafId = meta.leafId;
  }

  // ------------------------------------------------------------------ status

  get status(): SessionStatus {
    if (this.starting) return "starting";
    if (this.paused) return "paused";
    if (this.pendingUi.size > 0) return "waiting";
    if (this.busy) return "running";
    if (this.outcome === "error" && this.driver === "none") return "error";
    if (this.outcome === "interrupted") return "interrupted";
    if (this.outcome === "finished") return "finished";
    if (this.driver !== "none") return "idle";
    return "stopped";
  }

  get currentDriver(): Driver {
    return this.driver;
  }

  summary(): SessionSummary {
    return {
      ...this.meta,
      hostApproved: this.meta.runtime !== "host" || this.host.hostApproved(this.meta),
      status: this.status,
      driver: this.driver,
      statusDetail: this.lastError ?? undefined,
      branchRecoveryAvailable: this.branchRecoveryAvailable && !this.starting && this.driver === "none",
      modelsRestartRequired: this.driver !== "none" && this.modelsRestartRequired,
    };
  }

  private changed(): void {
    this.host.summaryChanged();
  }

  // ------------------------------------------------------------------ events to renderer

  private push(ev: SessionEventPayload): void {
    // Coalesce stream updates: only the latest one matters.
    if (ev.kind === "stream") this.outbox = this.outbox.filter((e) => e.kind !== "stream");
    this.outbox.push(ev);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 33);
  }

  private flush(): void {
    this.flushTimer = null;
    if (!this.outbox.length) return;
    const events = this.outbox;
    this.outbox = [];
    this.seq += 1;
    this.host.emit(this.meta.id, this.epoch, this.seq, events);
  }

  private pushLive(patch: Partial<LiveState>): void {
    this.live = { ...this.live, ...patch };
    this.push({ kind: "live", live: patch });
  }

  private pushStream(): void {
    this.push({ kind: "stream", stream: this.stream, pending: this.pending });
  }

  private queuePending(message: PiMessage): void {
    // The file watcher can beat message_end. Do not retain that result and
    // serialize it again on every token of the next answer.
    if (
      typeof message.timestamp === "number" &&
      this.entries.slice(-200).some((e) => e.message?.timestamp === message.timestamp && e.message?.role === message.role)
    )
      return;
    // The transcript supplies the image references shortly after this event.
    // Keep the text live without shipping raw screenshot data in the interim.
    const pending = { ...message };
    if (pending.role === "toolResult") delete pending.details;
    if (Array.isArray(pending.content)) pending.content = pending.content.filter((block) => block && block.type !== "image");
    this.pending = [...this.pending, pending];
  }

  // ------------------------------------------------------------------ transcript

  /** A transcript path reported from inside the container must be a direct child of the session's pi dir. */
  private validTranscript(hostPath: string | null): hostPath is string {
    if (!hostPath || !hostPath.endsWith(".jsonl") || dirname(hostPath) !== this.paths.pi || !isInside(hostPath, this.paths.pi)) return false;
    try {
      return lstatSync(hostPath).isFile();
    } catch {
      return true; // not created yet (pi writes the file lazily)
    }
  }

  private activeTranscriptFile(): string | null {
    const name = this.meta.activeTranscript;
    if (name && this.validTranscript(join(this.paths.pi, basename(name))) && existsSync(join(this.paths.pi, basename(name))))
      return join(this.paths.pi, basename(name));
    const files = listTranscripts(this.paths.pi);
    return files[0] ? join(this.paths.pi, files[0]) : null;
  }

  private attachTail(file: string | null): void {
    if (file === this.tailFile && this.tail) return;
    this.tail?.dispose();
    this.tail = null;
    this.tailFile = file;
    this.entries = [];
    this.push({ kind: "entries", entries: [], reset: true });
    if (!file) return;
    if (basename(file) !== this.meta.activeTranscript) {
      this.meta = { ...this.meta, activeTranscript: basename(file) };
      this.host.saveMeta(this.meta);
    }
    this.tail = new TranscriptTail(file, (entries, reset, replay) => this.onEntries(entries, reset, replay));
    this.tail.start();
    this.push({ kind: "transcripts", transcripts: listTranscripts(this.paths.pi), active: basename(file) });
  }

  private onEntries(entries: SessionEntry[], reset: boolean, replay: boolean): void {
    this.entries = reset ? entries : mergeEntries(this.entries, entries);
    if (!replay && !this.restoringLeaf && this.driver === "rpc" && this.busy) {
      // The persisted entry can reach the renderer before the bridge publishes its new leaf.
      const last = [...entries].reverse().find(isTreeEntry);
      if (last) this.updateLeaf(last.id);
    }
    // Drop pending live messages that are now persisted.
    if (this.pending.length) {
      const ts = new Set(
        this.entries
          .slice(-200)
          .map((e) => e.message?.timestamp)
          .filter((x): x is number => typeof x === "number"),
      );
      const before = this.pending.length;
      this.pending = this.pending.filter((m) => !(typeof m.timestamp === "number" && ts.has(m.timestamp)));
      if (this.pending.length !== before) this.pushStream();
    }
    this.push({ kind: "entries", entries, reset });
    if (entries.length) {
      this.meta = transcriptMetadata(this.meta, entries, replay);
      this.host.saveMeta(this.meta);
      this.changed();
    }
  }

  // ------------------------------------------------------------------ bridge state + metrics

  private startStateWatch(): void {
    if (this.bridgeWatch) return;
    this.readMetrics();
    this.bridgeWatch = setInterval(() => {
      this.readBridgeState();
      this.readMetrics();
      this.readInventory();
      this.checkModelsVersion();
    }, 250);
  }

  private updateLeaf(leafId: string | null | undefined): void {
    // Pi assigns IDs in memory before the first conversation is flushed to disk.
    // Those IDs cannot be resumed after a restart.
    if (!this.entries.length && typeof leafId === "string") leafId = undefined;
    if (leafId !== this.live.leafId) this.pushLive({ leafId });
    if (!this.restoringLeaf && leafId !== this.meta.leafId) {
      const restoreExactLeaf = leafId !== undefined && this.entries.length > 0 && this.entries.at(-1)?.id !== leafId;
      this.meta = { ...this.meta, leafId, restoreExactLeaf: restoreExactLeaf || undefined };
      this.host.saveMeta(this.meta);
    }
  }

  private checkModelsVersion(): void {
    if (this.driver === "none" || !this.cmdInput) return;
    try {
      const changed = modelsVersion(this.cmdInput.agentDirHost) !== this.cmdInput.modelsVersion;
      if (changed !== this.modelsRestartRequired) {
        this.modelsRestartRequired = changed;
        this.changed();
      }
    } catch (err) {
      log.warn("could not check models.json", err);
    }
  }

  private readBridgeState(): void {
    if (this.driver === "none" || !this.plan) return;
    const f = join(this.paths.state, "bridge.json");
    try {
      const st = lstatSync(f);
      const stamp = `${st.ino}:${st.mtimeMs}`;
      if (!st.isFile() || (stamp === this.bridgeStamp && !this.restoringLeaf && !this.editorCapture)) return;
      const text = readTextNoFollow(f, 64 * 1024);
      if (!text) return;
      const b = JSON.parse(text) as {
        driverId?: unknown;
        navigation?: TreeNavigation;
        sessionFile?: unknown;
        leafId?: unknown;
        busy?: unknown;
        aborted?: unknown;
        mode?: unknown;
        contextUsage?: LiveState["contextUsage"];
      };
      if (!b || b.driverId !== this.driverId || b.mode !== (this.driver === "tty" ? "tui" : "rpc")) return;
      if (typeof b.sessionFile !== "string" || (typeof b.leafId !== "string" && b.leafId !== null)) return;
      const host = this.plan.map.toHost(b.sessionFile);
      if (!this.validTranscript(host)) return;
      if (this.restoringLeaf && this.tailFile && host !== this.tailFile && existsSync(this.tailFile)) return;
      if (host !== this.tailFile) this.attachTail(host);
      this.tail?.check();
      this.bridgeStamp = stamp;
      this.bridgeReport = { leafId: b.leafId, navigation: b.navigation };
      if (!this.restoringLeaf && (this.driver === "tty" || !this.busy)) this.updateLeaf(b.leafId);
      const ctx = b.contextUsage;
      if (ctx && num(ctx.contextWindow) && ctx.contextWindow > 0 && (ctx.tokens === null || num(ctx.tokens)) && (ctx.percent === null || num(ctx.percent))) {
        this.pushLive({ contextUsage: ctx });
      }
      this.bridgeAborted = b.aborted === true;
      if (this.driver === "tty" && typeof b.busy === "boolean" && b.busy !== this.busy) {
        this.busy = b.busy;
        if (b.busy) this.outcome = "none";
        else this.finishRun(this.bridgeAborted);
        this.changed();
      }
    } catch {
      /* not yet written */
    }
  }

  private readInventory(): void {
    if (!this.plan) return;
    const f = join(this.paths.state, "inventory.json");
    try {
      const st = lstatSync(f);
      if (!st.isFile() || st.mtimeMs === this.inventoryMtime) return;
      this.inventoryMtime = st.mtimeMs;
      const text = readTextNoFollow(f, 4 * 1024 * 1024);
      if (text) this.host.recordInventory(this.plan, JSON.parse(text));
    } catch {
      /* not yet written */
    }
  }

  private readMetrics(): void {
    const f = join(this.paths.state, "metrics.jsonl");
    try {
      const st = lstatSync(f);
      if (!st.isFile()) return;
      if (st.size < this.metricsOffset || st.ino !== this.metricsIno) {
        if (this.metricsIno !== 0) {
          this.metrics = [];
          if (this.opened) this.push({ kind: "metricsReset" });
        }
        this.metricsIno = st.ino;
        this.metricsOffset = 0;
      }
      if (st.size === this.metricsOffset) return;
      const chunk = readNoFollow(f, { offset: this.metricsOffset, maxBytes: 8 * 1024 * 1024 });
      if (!chunk) return;
      const lastNl = chunk.data.lastIndexOf(0x0a);
      if (lastNl < 0) return;
      this.metricsOffset += lastNl + 1;
      const { records } = parseJsonl<MetricRecord>(chunk.data.subarray(0, lastNl + 1).toString("utf8"));
      for (const r of records) {
        if (!isMetric(r)) continue;
        this.metrics.push(r);
        if (this.opened) this.push({ kind: "metric", record: r });
      }
    } catch {
      /* no metrics yet */
    }
  }

  allMetrics(): MetricRecord[] {
    this.readMetrics();
    return this.metrics;
  }

  // ------------------------------------------------------------------ open / snapshot

  open(): SessionSnapshot {
    this.opened = true;
    if (!this.tail) this.attachTail(this.activeTranscriptFile());
    else this.tail.check();
    this.startStateWatch();
    if (this.meta.unread) {
      this.meta = { ...this.meta, unread: false };
      this.host.saveMeta(this.meta);
      this.changed();
    }
    // The snapshot includes the entire transcript. Don't send the same entries
    // a second time as events while the renderer is waiting for it.
    const metrics = this.allMetrics();
    this.outbox = this.outbox.filter((e) => e.kind !== "entries" && e.kind !== "stream");
    this.flush();
    return {
      summary: this.summary(),
      draft: this.draft,
      entries: this.entries,
      transcripts: listTranscripts(this.paths.pi),
      live: this.live,
      stream: this.stream,
      pending: this.pending,
      pendingUi: [...this.pendingUi.values()],
      metrics: [...metrics],
      epoch: this.epoch,
      seq: this.seq,
    };
  }

  image(ref: string): ImageContent {
    const image = this.tail?.image(ref);
    if (!image) throw new Error("This image is no longer available in the active transcript.");
    return image;
  }

  // ------------------------------------------------------------------ driver lifecycle

  /** Run a lifecycle operation after all previously queued ones. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    this.opsPending++;
    const run = this.ops.then(fn, fn);
    this.ops = run
      .catch(() => undefined)
      .finally(() => {
        this.opsPending--;
      });
    return run;
  }

  /** Start the RPC driver if needed. Rejects when the terminal owns pi. */
  async ensureRpc(): Promise<RpcClient> {
    if (this.opsPending === 0 && this.driver === "rpc" && this.rpc && !this.rpc.isClosed) return this.rpc;
    return this.serial(() => this.ensureRpcNow());
  }

  private async ensureRpcNow(openLatest = false): Promise<RpcClient> {
    if (this.driver === "rpc" && this.rpc && !this.rpc.isClosed) return this.rpc;
    if (this.driver === "tty") throw new Error("The terminal view currently controls this session. Take control in the chat to continue here.");
    this.starting = this.startDriver("rpc", openLatest);
    this.changed();
    try {
      await this.starting;
    } finally {
      this.starting = null;
      this.changed();
    }
    if (!this.rpc) throw new Error(this.lastError ?? "pi did not start");
    return this.rpc;
  }

  /** Any mount/network-affecting edit: an in-flight prepare() re-plans. */
  bumpConfigVersion(): void {
    this.configVersion++;
  }

  /** The desired container config changed (policy/grants/network); reconciled on the next start. */
  markConfigChanged(): void {
    this.configVersion++;
    this.markPending();
  }

  /** Mark a runtime change as pending; remembers how many stops had been requested at that time. */
  private markPending(): void {
    if (this.meta.pendingMountChange) return;
    this.pendingSinceStops = this.stopRequests;
    this.meta = { ...this.meta, pendingMountChange: true };
    this.host.saveMeta(this.meta);
    this.changed();
  }

  /**
   * Plan and make the container match the desired config. If the config changes while this runs,
   * plan again — the pending flag is cleared only when the applied config is the latest one.
   */
  private async prepare(): Promise<LaunchPlan> {
    for (let attempt = 0; ; attempt++) {
      const version = this.configVersion;
      const { plan, cmdInput } = await this.host.plan(this.meta);
      this.plan = plan;
      this.cmdInput = cmdInput;
      this.modelsRestartRequired = false;
      this.host.writeBridgePolicy(this.meta, plan);
      if (plan.runtime === "container") {
        await this.host.ensureContainer(plan, (s) => log.debug(s));
        // Only now is this what the container really has.
        this.applied = {
          mounts: plan.mounts,
          container: cmdInput.container,
          net: {
            mode: cmdInput.container.network,
            wireGuardProfileId: cmdInput.wireGuard ? cmdInput.container.wireGuardProfileId : undefined,
            wireGuardHostPorts: cmdInput.wireGuard ? cmdInput.container.wireGuardHostPorts : undefined,
            subnets: cmdInput.lanSubnets,
            hosts: cmdInput.allowHosts,
            dns: !cmdInput.wireGuard && cmdInput.container.lanDns,
          },
        };
      }
      if (attempt >= 4 && version !== this.configVersion) throw new Error("The session configuration keeps changing; try starting again.");
      if (version === this.configVersion) {
        if (this.meta.pendingMountChange && version === this.configVersion) {
          this.pendingSinceStops = null;
          this.meta = { ...this.meta, pendingMountChange: false };
          this.host.saveMeta(this.meta);
        }
        if (plan.runtime === "container" && this.meta.portForwards.length) {
          await this.host.syncPorts(plan.containerName, this.meta.portForwards).catch((err) => log.warn("could not restore port forwards", err));
        }
        this.startStateWatch();
        return plan;
      }
    }
  }

  private cmdInput: LaunchInput | null = null;
  private applied: { mounts: LaunchPlan["mounts"]; container: ContainerConfig; net: EffectiveNet } | null = null;

  private driverSession(plan: LaunchPlan) {
    const file = this.tailFile ?? this.activeTranscriptFile();
    const sessionId = this.meta.id;
    if (file) {
      this.attachTail(file);
      return { transcriptAgentPath: plan.map.toAgent(file) ?? file, sessionId };
    }
    // Pi normally keeps setup entries in memory until the first user message.
    // Give --session-id a v3 header to open so even an extension command run
    // before that first message is durable across the very first handoff.
    const timestamp = new Date().toISOString();
    const path = join(this.paths.pi, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
    const header = { type: "session", version: 3, id: sessionId, timestamp, cwd: plan.cwd };
    writeFileSync(path, JSON.stringify(header) + "\n", { flag: "wx", mode: 0o600 });
    this.attachTail(path);
    return { transcriptAgentPath: null, sessionId, name: this.meta.titleIsAuto ? undefined : this.meta.title };
  }

  private async startDriver(kind: "rpc" | "tty", openLatest = false): Promise<void> {
    if (this.stopFailed) throw new Error("The previous stop failed. Retry Stop before starting pi.");
    this.lastError = null;
    if (this.outcome === "error") this.outcome = "none";
    this.cancelStart = false;
    let plan: LaunchPlan;
    try {
      plan = await this.prepare();
    } catch (err) {
      this.fail(err);
      return;
    }
    if (this.cancelStart) {
      this.cancelStart = false;
      this.outcome = "interrupted";
      return;
    }
    const gen = ++this.generation;
    const podmanBin = await this.host.podmanBin();
    if (this.cancelStart) {
      // Stop was pressed while the container was being prepared.
      this.cancelStart = false;
      this.outcome = "interrupted";
      return;
    }
    this.restoringLeaf = true;
    this.driverId = randomUUID();
    this.bridgeReport = null;
    this.bridgeStamp = "";
    try {
      const cmd = driverCommand(
        { ...plan, env: { ...plan.env, PICO_DRIVER_ID: this.driverId } },
        this.cmdInput as NonNullable<typeof this.cmdInput>,
        kind,
        this.driverSession(plan),
        podmanBin,
      );
      log.info(`start ${kind} driver for ${this.meta.id} (gen ${gen})`);
      if (kind === "rpc") await this.startRpc(gen, cmd, plan, openLatest);
      else await this.startPty(gen, cmd, plan);
    } catch (err) {
      if (gen === this.generation) this.fail(err);
    } finally {
      this.restoringLeaf = false;
    }
  }

  private async startRpc(gen: number, cmd: { cmd: string; args: string[]; env: Record<string, string> }, plan: LaunchPlan, openLatest: boolean): Promise<void> {
    const child = spawn(cmd.cmd, cmd.args, {
      cwd: plan.runtime === "host" ? plan.cwd : undefined,
      env: { ...process.env, ...cmd.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rpc = new RpcClient(child);
    this.child = child;
    this.rpc = rpc;
    this.driver = "rpc";
    rpc.on("event", (rec: RpcRecord) => gen === this.generation && this.onRpcEvent(rec));
    rpc.on("ui", (rec: RpcRecord) => gen === this.generation && this.onUiRequest(rec));
    rpc.on("stderr", (s: string) => log.debug(`[${this.meta.id} stderr] ${s.trim()}`));
    rpc.on("exit", (code: number | null, signal: string | null) => gen === this.generation && this.onDriverExit(code, signal, rpc.lastStderr));
    try {
      const state = await rpc.call<{
        model?: PiModel;
        thinkingLevel?: string;
        sessionFile?: string;
        sessionName?: string;
        autoCompactionEnabled?: boolean;
        isStreaming?: boolean;
      }>("get_state", {}, 90_000);
      const levels = await rpc.call<{ levels: string[] }>("get_available_thinking_levels").catch(() => ({ levels: [] }));
      this.pushLive({
        model: state.model,
        thinkingLevel: state.thinkingLevel,
        availableThinkingLevels: levels.levels,
        sessionFile: state.sessionFile,
        sessionName: state.sessionName,
        autoCompactionEnabled: state.autoCompactionEnabled,
      });
      // Prompts must not reach pi on another branch than the one the user was on.
      await this.waitForBridge(gen, 5000);
      await this.restoreLeaf((message) => rpc.call("prompt", { message }, 30_000), openLatest);
      void this.refreshStats();
      this.resetIdleTimer();
    } catch (err) {
      if (gen !== this.generation) return;
      this.fail(err);
      // Don't leave a half-started pi behind.
      await this.stopDriver(true).catch(() => undefined);
    }
  }

  private async startPty(gen: number, cmd: { cmd: string; args: string[]; env: Record<string, string> }, plan: LaunchPlan): Promise<void> {
    let ptyMod: typeof import("node-pty");
    try {
      ptyMod = await import("node-pty");
    } catch (err) {
      this.fail(new Error(`Terminal support unavailable: ${(err as Error).message}`));
      return;
    }
    const term = ptyMod.spawn(cmd.cmd, cmd.args, {
      name: "xterm-256color",
      cols: this.ptySize.cols,
      rows: this.ptySize.rows,
      cwd: plan.runtime === "host" ? plan.cwd : process.cwd(),
      env: { ...process.env, ...cmd.env, TERM: "xterm-256color", COLORTERM: "truecolor" } as Record<string, string>,
    });
    this.pty = term;
    this.driver = "tty";
    this.ptyAccepting = false;
    this.ptyBuffer = "";
    this.ptyTotal = 0;
    term.onData((d) => {
      if (gen !== this.generation) return;
      this.ptyBuffer = (this.ptyBuffer + d).slice(-256 * 1024);
      this.ptyTotal += d.length;
      this.host.emitPty(this.meta.id, d, this.ptyTotal);
    });
    term.onExit(({ exitCode }) => {
      if (gen !== this.generation) return;
      this.host.emitPtyExit(this.meta.id, exitCode);
      this.onDriverExit(exitCode, null, "");
    });
    this.changed();
    // Wait until pi's TUI is up (the bridge reports from session_start), then return to the
    // branch the user was on. Callers send their own input only after this resolves.
    try {
      await this.waitForBridge(gen, 18_000);
      await new Promise((r) => setTimeout(r, 300));
      if (gen !== this.generation || this.pty !== term) return;
      await this.restoreLeaf(async (message) => term.write(`${message}\r`));
    } catch (err) {
      // Never hand the user a terminal on the wrong branch.
      if (gen === this.generation) {
        this.fail(err);
        await this.stopDriver(true).catch(() => undefined);
      }
      return;
    }
    if (gen === this.generation && this.pty === term) {
      this.ptyAccepting = true;
      this.changed();
    }
  }

  /** Recent terminal output (for re-attaching the terminal view). */
  ptyHistory(): { data: string; end: number } {
    return this.driver === "tty" ? { data: this.ptyBuffer, end: this.ptyTotal } : { data: "", end: 0 };
  }

  private onDriverExit(code: number | null, signal: string | null, stderr: string): void {
    const expected = this.closingDriver;
    log.info(`driver exit ${this.meta.id} code=${code} signal=${signal} expected=${expected}`);
    // Capture the last position published by session_shutdown, even between watch ticks.
    this.readBridgeState();
    const wasBusy = this.busy;
    this.rpc = null;
    this.child = null;
    this.pty = null;
    this.driver = "none";
    this.ptyAccepting = false;
    this.busy = false;
    this.stream = null;
    this.pushStream();
    this.cancelAllUi();
    if (!expected) {
      if (wasBusy || (code !== 0 && code !== null)) {
        this.outcome = wasBusy ? "interrupted" : "error";
        const tail = stderr.trim().split("\n").slice(-6).join("\n");
        this.lastError = `pi exited unexpectedly (${code ?? signal})${tail ? `: ${tail}` : ""}`;
        this.push({ kind: "notice", level: "error", message: this.lastError });
        this.host.notify("error", this.meta, this.lastError);
      }
    }
    this.pushLive({ isStreaming: false });
    this.tail?.check();
    this.changed();
  }

  /** Wait for this driver, and (when navigating) this particular completed command. */
  private async waitForBridge(gen: number, timeoutMs: number, requestId?: string): Promise<string | null> {
    const until = Date.now() + timeoutMs;
    do {
      if (gen !== this.generation || this.driver === "none") throw new Error("pi stopped while opening the session.");
      this.readBridgeState();
      const report = this.bridgeReport;
      // The bridge can report a leaf in a later batch of a screenshot-heavy transcript.
      if (report && !this.tail?.catchingUp) {
        if (!requestId) return report.leafId;
        if (report.navigation?.id === requestId) {
          if (report.navigation.status === "cancelled") throw new Error("An extension cancelled the branch switch.");
          if (report.navigation.status !== "ok") throw new Error("pi could not switch branches.");
          return report.leafId;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    } while (Date.now() < until);
    throw new Error(requestId ? "pi did not confirm the branch switch." : "The pico bridge did not start in time.");
  }

  private async navigateTree(target: string, restore: boolean, send: (message: string) => Promise<unknown>): Promise<string | null> {
    // IDs from a transcript must be a single safe token, especially when sent to the TUI.
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(target)) throw new Error("Invalid branch ID.");
    const requestId = randomUUID();
    const gen = this.generation;
    await send(`/pico-tree ${target} ${restore ? "--restore" : "--select"} ${requestId}`);
    return this.waitForBridge(gen, 5000, requestId);
  }

  private async restoreLeaf(send: (message: string) => Promise<unknown>, openLatest = false): Promise<void> {
    this.readBridgeState();
    if (!this.bridgeReport || this.driver === "none") throw new Error("pi stopped while opening the session.");
    const saved = this.meta.leafId;
    let actual = this.bridgeReport.leafId;
    try {
      // A new session can have an in-memory position before pi creates the file.
      if (!openLatest && typeof saved === "string" && !this.entries.length) {
        throw new Error("The saved branch cannot be verified against an empty transcript.");
      }
      const mustNavigate = this.meta.restoreExactLeaf && actual !== saved;
      if (!openLatest && saved !== undefined && this.entries.length && (mustNavigate || !samePosition(this.entries, saved, actual))) {
        const { target, expected } = restoreTarget(this.entries, saved);
        const firstNewEntry = this.entries.length;
        actual = await this.navigateTree(target, true, send);
        if (!samePosition(this.entries, expected, actual, firstNewEntry)) throw new Error("pi opened a different branch.");
      }
    } catch (err) {
      this.branchRecoveryAvailable = true;
      throw new Error(`${(err as Error).message} Your saved position is unchanged. Retry or open the latest branch.`, { cause: err });
    }
    // Only commit the final, confirmed position. A later restart must not replay
    // navigation just because an extension wrote another entry in session_tree.
    this.restoringLeaf = false;
    this.branchRecoveryAvailable = false;
    this.updateLeaf(actual);
  }

  /** Explicit escape hatch when the saved position no longer exists or a hook vetoes it. */
  recoverBranch(): Promise<void> {
    return this.serial(async () => {
      if (!this.branchRecoveryAvailable || this.driver !== "none") {
        throw new Error("This session is no longer waiting for branch recovery.");
      }
      await this.ensureRpcNow(true);
    });
  }

  private fail(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`session ${this.meta.id} failed`, err);
    this.lastError = msg;
    this.outcome = "error";
    // The branch recovery banner already carries the error and disappears on success.
    if (!this.branchRecoveryAvailable) this.push({ kind: "notice", level: "error", message: msg });
    this.changed();
  }

  /** Stop the active driver; resolves once the pi process has exited. */
  async stopDriver(force = false): Promise<void> {
    const gen = this.generation;
    this.closingDriver = true;
    let unclean = force;
    try {
      if (this.rpc && this.child) {
        const child = this.child;
        const exited = new Promise<void>((res) => child.once("exit", () => res()));
        if (!force) this.rpc.shutdown();
        else child.kill("SIGTERM");
        const ok = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 5000))]);
        if (!ok) {
          unclean = true;
          child.kill("SIGKILL");
          await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
        }
      } else if (this.pty) {
        const term = this.pty;
        const exited = new Promise<void>((res) => term.onExit(() => res()));
        term.kill("SIGHUP");
        const ok = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
        if (!ok) {
          unclean = true;
          term.kill("SIGKILL");
        }
      }
      // A killed `podman exec` client can leave pi running inside the container.
      if (unclean && this.plan?.runtime === "container") await this.host.killPiInContainer(this.plan.containerName);
    } finally {
      this.closingDriver = false;
      // A newer driver may exist if this was an emergency stop racing a start — leave it alone.
      if (gen === this.generation) {
        this.generation++;
        this.rpc = null;
        this.child = null;
        this.pty = null;
        this.driver = "none";
        this.ptyAccepting = false;
        this.busy = false;
        this.cancelAllUi();
      }
      this.changed();
    }
  }

  /** Switch which driver owns pi. Refuses while a run is active. */
  takeControl(kind: "rpc" | "tty", opts: { initialInput?: string } = {}): Promise<void> {
    return this.serial(() => this.takeControlNow(kind, opts));
  }

  private async takeControlNow(kind: "rpc" | "tty", opts: { initialInput?: string } = {}): Promise<void> {
    if (this.driver === kind) {
      if (kind === "tty" && opts.initialInput && this.ptyAccepting) this.pty?.write(opts.initialInput);
      return;
    }
    // Right after an abort the run may take a moment to settle: wait briefly for confirmed idle.
    for (let i = 0; i < 40 && this.busy; i++) await new Promise((r) => setTimeout(r, 250));
    if (this.busy) throw new Error("The agent is running. Wait for it to finish or stop it before switching control.");
    if (this.paused) throw new Error("The session is paused. Resume it first.");
    await this.stopDriver();
    if (kind === "rpc") {
      await this.ensureRpcNow();
    } else {
      this.starting = this.startDriver("tty");
      this.changed();
      try {
        await this.starting;
      } finally {
        this.starting = null;
        this.changed();
      }
      if (!this.pty || !this.ptyAccepting) throw new Error(this.lastError ?? "The terminal could not be started.");
      // startPty resolved only after the TUI came up and the branch was restored.
      if (opts.initialInput) this.pty.write(opts.initialInput);
    }
  }

  ptyWrite(data: string): void {
    // Input typed before the TUI is up and back on the saved branch is dropped.
    if (!this.ptyAccepting) return;
    this.pty?.write(data);
    this.resetIdleTimer();
  }

  ptyResize(cols: number, rows: number): void {
    this.ptySize = { cols: Math.max(20, Math.floor(cols)), rows: Math.max(5, Math.floor(rows)) };
    try {
      this.pty?.resize(this.ptySize.cols, this.ptySize.rows);
    } catch {
      /* pty closed */
    }
  }

  // ------------------------------------------------------------------ RPC events

  private onRpcEvent(rec: RpcRecord): void {
    this.resetIdleTimer();
    const now = Date.now();
    switch (rec.type) {
      case "agent_start":
        if (!this.busy) {
          this.busy = true;
          this.outcome = "none";
          this.lastError = null;
          this.pushLive({ isStreaming: true });
          this.changed();
        }
        break;
      case "message_start": {
        const m = rec.message as PiMessage | undefined;
        if (m?.role === "assistant") {
          this.stream = newStream(now);
          this.pushStream();
        } else if (m && (m.role === "user" || m.role === "bashExecution" || m.role === "custom")) {
          this.queuePending(m);
          this.pushStream();
        }
        break;
      }
      case "message_update": {
        if (!this.stream) this.stream = newStream(now);
        this.stream = applyAssistantEvent(this.stream, rec.assistantMessageEvent as never, now);
        this.pushStream();
        break;
      }
      case "message_end": {
        const m = rec.message as PiMessage | undefined;
        if (m?.role === "assistant") {
          this.pending = this.pending.filter((p) => p.timestamp !== m.timestamp || p.role !== m.role);
          this.queuePending(m);
          this.stream = this.stream && this.stream.runningTools.length ? { ...this.stream, content: [] } : null;
          this.pushStream();
        } else if (m?.role === "toolResult") {
          this.queuePending(m);
          this.pushStream();
        }
        this.tail?.check();
        break;
      }
      case "tool_execution_start": {
        const s = this.stream ?? newStream(now);
        this.stream = {
          ...s,
          runningTools: [...s.runningTools.filter((t) => t.id !== rec.toolCallId), { id: String(rec.toolCallId), name: String(rec.toolName), args: rec.args }],
        };
        this.pushStream();
        break;
      }
      case "tool_execution_update": {
        if (!this.stream) break;
        const partial = toolPartialText(rec.partialResult);
        this.stream = { ...this.stream, runningTools: this.stream.runningTools.map((t) => (t.id === rec.toolCallId ? { ...t, partial } : t)) };
        this.pushStream();
        break;
      }
      case "tool_execution_end": {
        if (!this.stream) break;
        const runningTools = this.stream.runningTools.filter((t) => t.id !== rec.toolCallId);
        this.stream = runningTools.length || this.stream.content.length ? { ...this.stream, runningTools } : null;
        this.pushStream();
        break;
      }
      case "turn_end":
      case "agent_end":
        this.tail?.check();
        break;
      case "agent_settled":
        this.finishRun(!!rec.aborted);
        break;
      case "queue_update":
        this.pushLive({ steeringQueue: (rec.steering as string[]) ?? [], followUpQueue: (rec.followUp as string[]) ?? [] });
        break;
      case "compaction_start":
        this.pushLive({ isCompacting: true });
        this.push({ kind: "notice", level: "info", message: `Compacting context (${String(rec.reason)})…` });
        break;
      case "compaction_end": {
        this.pushLive({ isCompacting: false });
        const err = rec.errorMessage as string | undefined;
        if (err) this.push({ kind: "notice", level: "error", message: `Compaction failed: ${err}` });
        else if (!rec.aborted) this.push({ kind: "notice", level: "info", message: "Context compacted." });
        this.tail?.check();
        void this.refreshStats();
        break;
      }
      case "auto_retry_start":
        this.push({
          kind: "notice",
          level: "warning",
          message: `Retrying (${String(rec.attempt)}/${String(rec.maxAttempts)}): ${String(rec.errorMessage ?? "")}`,
        });
        break;
      case "auto_retry_end":
        if (!rec.success) this.push({ kind: "notice", level: "error", message: `Retry failed: ${String(rec.finalError ?? "")}` });
        break;
      case "session_info_changed":
        if (typeof rec.name === "string" && rec.name) {
          this.meta = { ...this.meta, title: rec.name, titleIsAuto: false };
          this.host.saveMeta(this.meta);
          this.changed();
        }
        break;
      case "thinking_level_changed":
        this.pushLive({ thinkingLevel: String(rec.level) });
        break;
      case "extension_error":
        this.push({
          kind: "notice",
          level: "error",
          message: `Extension error (${basename(String(rec.extensionPath ?? ""))}, ${String(rec.event)}): ${String(rec.error)}`,
        });
        break;
      case "bash_execution_update":
        if (typeof rec.id === "string") this.push({ kind: "bash", requestId: rec.id, delta: String(rec.delta ?? "") });
        break;
      default:
        break;
    }
  }

  private finishRun(aborted: boolean): void {
    this.busy = false;
    this.stream = null;
    this.pushStream();
    this.outcome = aborted ? "interrupted" : "finished";
    this.pushLive({ isStreaming: false });
    this.tail?.check();
    void this.refreshStats();
    if (!this.host.isViewed(this.meta.id) && !aborted) {
      this.meta = { ...this.meta, unread: true };
      this.host.saveMeta(this.meta);
    }
    if (!aborted) this.host.notify("finished", this.meta, "Finished");
    this.changed();
    this.resetIdleTimer();
    // Folder access / network changes made during the run are applied as soon as it ends.
    if (this.meta.pendingMountChange) void this.applyRuntimeChanges(false).catch((err) => this.fail(err));
  }

  // ------------------------------------------------------------------ extension UI

  private onUiRequest(rec: RpcRecord): void {
    const method = String(rec.method);
    if (UI_DIALOG_METHODS.has(method)) {
      const req = sanitizeUiRequest(rec);
      if (!req) {
        log.warn(`ignoring malformed ${method} request from ${this.meta.id}`);
        if (typeof rec.id === "string") this.rpc?.respondUi(rec.id, { cancelled: true });
        return;
      }
      const id = req.id;
      this.pendingUi.set(id, req);
      this.push({ kind: "ui", request: req });
      this.host.notify("waiting", this.meta, req.title || "Input needed");
      this.changed();
      const timeout = "timeout" in req ? req.timeout : undefined;
      if (timeout) {
        setTimeout(() => {
          if (this.pendingUi.delete(id)) {
            this.push({ kind: "uiClosed", requestId: id });
            this.changed();
          }
        }, timeout + 250);
      }
      return;
    }
    switch (method) {
      case "notify":
        this.push({
          kind: "notice",
          level: rec.notifyType === "warning" || rec.notifyType === "error" ? rec.notifyType : "info",
          message: typeof rec.message === "string" ? rec.message.slice(0, 20_000) : "",
        });
        break;
      case "setStatus": {
        const entries = { ...this.live.statusEntries };
        if (rec.statusText == null || rec.statusText === "") delete entries[String(rec.statusKey)];
        else entries[String(rec.statusKey).slice(0, 200)] = String(rec.statusText).slice(0, 500);
        this.pushLive({ statusEntries: entries });
        break;
      }
      case "setWidget": {
        const widgets = { ...this.live.widgets };
        const lines = sanitizeWidgetLines(rec.widgetLines);
        if (!lines) delete widgets[String(rec.widgetKey)];
        else widgets[String(rec.widgetKey)] = { lines, placement: rec.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor" };
        this.pushLive({ widgets });
        break;
      }
      case "set_editor_text":
        if (this.editorCapture) this.editorCapture.text = String(rec.text ?? "");
        else this.push({ kind: "editorText", text: String(rec.text ?? "") });
        break;
      default:
        break; // setTitle etc.
    }
  }

  respondUi(requestId: string, response: ExtensionUiResponse): void {
    if (!this.pendingUi.has(requestId)) return;
    this.pendingUi.delete(requestId);
    this.rpc?.respondUi(requestId, response as Record<string, unknown>);
    this.push({ kind: "uiClosed", requestId });
    this.changed();
  }

  private cancelAllUi(): void {
    for (const id of this.pendingUi.keys()) {
      try {
        this.rpc?.respondUi(id, { cancelled: true });
      } catch {
        /* pi gone */
      }
      this.push({ kind: "uiClosed", requestId: id });
    }
    this.pendingUi.clear();
  }

  // ------------------------------------------------------------------ commands

  async prompt(text: string, images: ImageContent[] | undefined, delivery: "steer" | "followUp" = "steer"): Promise<{ disposition: string }> {
    if (this.branchRecoveryAvailable) throw new Error("Reopen the session before sending a prompt.");
    this.promptRequests++;
    try {
      // Never start new work while revoked access is still mounted.
      if (this.meta.pendingMountChange && !this.busy && this.driver !== "none") await this.applyRuntimeChanges(false);
      const rpc = await this.ensureRpc();
      if (this.meta.titleIsAuto && !this.entries.some((e) => e.message?.role === "user") && !text.startsWith("/")) {
        this.meta = { ...this.meta, title: autoTitle(text), titleIsAuto: true, lastPreview: text.slice(0, 140) };
        this.host.saveMeta(this.meta);
        this.changed();
      }
      const params: Record<string, unknown> = { message: text };
      if (images?.length) {
        const paths = this.savePromptImages(images);
        const note = `[Use tools to inspect the original image files at ${paths.join(", ")}.]`;
        params.message = text.endsWith(note) ? text : `${text}${text ? "\n\n" : ""}${note}`;
        params.images = images;
      }
      if (this.busy) params.streamingBehavior = delivery;
      this.outcome = "none";
      const data = await rpc.call<{ disposition: string }>("prompt", params, 120_000);
      this.resetIdleTimer();
      return data ?? { disposition: "started" };
    } finally {
      this.promptRequests--;
    }
  }

  private savePromptImages(images: ImageContent[]): string[] {
    const suffixes: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/bmp": "bmp",
      "image/tiff": "tif",
      "image/avif": "avif",
      "image/svg+xml": "svg",
    };
    const plan = this.plan;
    if (!plan) throw new Error("The session is not ready for attachments.");
    return images.map(({ data, mimeType }) => {
      const bytes = Buffer.from(data, "base64");
      const hash = createHash("sha256").update(bytes).digest("hex");
      const name = `${hash}.${suffixes[mimeType] ?? "img"}`;
      const path = join(this.paths.attachments, name);
      try {
        writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(path).isFile()) throw err;
      }
      return plan.runtime === "container" ? (plan.map.toAgent(path) ?? path) : `../attachments/${name}`;
    });
  }

  /** Interrupt: clear queues, abort, cancel dialogs; kill pi if it does not settle. */
  async abort(): Promise<{ restored: string[] }> {
    if (this.paused) await this.resume();
    if (this.driver === "tty") {
      // The TUI interrupts on Escape; escalate when it does not settle.
      const term = this.pty;
      term?.write("\x1b");
      for (let i = 0; i < 30 && this.busy && this.pty === term; i++) {
        await new Promise((r) => setTimeout(r, 250));
        this.readBridgeState();
        if (i === 12) term?.write("\x1b");
      }
      if (this.busy && this.pty === term) {
        log.warn(`TUI did not settle for ${this.meta.id}; stopping pi`);
        await this.stopDriver(true);
        this.outcome = "interrupted";
        this.changed();
      }
      return { restored: [] };
    }
    if (this.starting && !this.rpc) {
      // Cancel a start in progress (the container may still be building/starting).
      this.cancelStart = true;
      this.changed();
      return { restored: [] };
    }
    const rpc = this.rpc;
    if (!rpc) return { restored: [] };
    let restored: string[] = [];
    try {
      const q = await rpc.call<{ steering: string[]; followUp: string[] }>("clear_queue", {}, 5000);
      restored = [...(q.steering ?? []), ...(q.followUp ?? [])];
    } catch {
      /* ignore */
    }
    this.cancelAllUi();
    try {
      await rpc.call("abort_bash", {}, 3000).catch(() => undefined);
      await rpc.call("abort", {}, 5000);
    } catch (err) {
      // Only escalate against the pi this abort was sent to (a revocation may already have replaced it).
      if (this.rpc === rpc) {
        log.warn(`abort did not settle for ${this.meta.id}; stopping pi`, err);
        await this.stopDriver(true);
        this.outcome = "interrupted";
        this.changed();
      }
    }
    return { restored };
  }

  async pause(): Promise<void> {
    if (this.paused) return;
    if (this.plan?.runtime === "container") {
      if (!(await this.host.pauseContainer(this.plan.containerName))) throw new Error("Could not pause the container");
    } else if (this.child?.pid) {
      process.kill(this.child.pid, "SIGSTOP");
    } else if (this.pty?.pid) {
      process.kill(this.pty.pid, "SIGSTOP");
    } else {
      throw new Error("Nothing is running");
    }
    this.paused = true;
    this.changed();
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    if (this.plan?.runtime === "container") {
      if (!(await this.host.unpauseContainer(this.plan.containerName))) throw new Error("Could not resume the container");
    } else if (this.child?.pid) process.kill(this.child.pid, "SIGCONT");
    else if (this.pty?.pid) process.kill(this.pty.pid, "SIGCONT");
    this.paused = false;
    this.changed();
  }

  async rpcCall<T>(type: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    const rpc = await this.ensureRpc();
    return rpc.call<T>(type, params, timeoutMs);
  }

  async refreshStats(): Promise<Partial<LiveState>> {
    if (!this.rpc || this.rpc.isClosed) return {};
    try {
      const rpc = this.rpc;
      const s = await rpc.call<{ tokens?: LiveState["tokens"]; cost?: number; contextUsage?: LiveState["contextUsage"] }>("get_session_stats", {}, 15_000);
      if (rpc !== this.rpc) return {};
      const patch: Partial<LiveState> = { tokens: s.tokens, cost: s.cost, contextUsage: s.contextUsage };
      this.pushLive(patch);
      return patch;
    } catch {
      return {};
    }
  }

  /**
   * pi's commands. Without `start`, a session whose pi is not running answers from the last list
   * (viewing e.g. an archived conversation must not start its container).
   */
  async commands(start = false): Promise<PiCommand[]> {
    let data: { commands?: unknown };
    if (start) {
      data = await this.rpcCall<{ commands?: unknown }>("get_commands");
    } else {
      // Ask the pi that is running right now, and only if nothing (a stop, a restart) is queued:
      // never via ensureRpc, which would start pi again after a stop.
      const rpc = this.rpc;
      if (this.driver !== "rpc" || !rpc || rpc.isClosed || this.opsPending > 0) return this.lastCommands;
      data = await rpc.call<{ commands?: unknown }>("get_commands", {}, 15_000).catch(() => ({ commands: this.lastCommands }));
    }
    this.lastCommands = Array.isArray(data.commands) ? (data.commands as PiCommand[]) : [];
    return this.lastCommands;
  }

  /** Move the leaf (edit / switch branch). Returns the editor text pi suggests (for user messages). */
  async branch(entryId: string): Promise<{ editorText: string | null }> {
    if (this.busy) throw new Error("Wait for the agent to finish before switching branches.");
    const rpc = await this.ensureRpc();
    this.editorCapture = { text: null };
    try {
      await this.navigateTree(entryId, false, (message) => rpc.call("prompt", { message }, 60_000));
      return { editorText: this.editorCapture.text };
    } finally {
      this.editorCapture = null;
      this.readBridgeState();
    }
  }

  async reload(): Promise<void> {
    const rpc = await this.ensureRpc();
    await rpc.call("prompt", { message: "/pico-reload" }, 120_000);
  }

  trim(entryId: string): Promise<void> {
    return this.serial(async () => {
      if (this.busy || this.promptRequests || this.paused || this.live.isCompacting) throw new Error("Stop the agent before deleting messages.");
      const prev = this.driver;
      await this.stopDriver();
      this.tail?.check();
      const file = this.transcriptFile();
      if (!file || !this.validTranscript(file)) throw new Error("This session has no transcript yet.");
      const { leafId, records } = trimTranscript(file, this.live.leafId !== undefined ? this.live.leafId : this.meta.leafId, entryId);
      writeText(file, records.map((entry) => JSON.stringify(entry)).join("\n") + "\n", 0o600);
      this.branchRecoveryAvailable = false;
      this.tail?.check();
      this.updateLeaf(leafId);
      const entries = records.slice(1);
      const path = activePath(buildIndex(entries), leafId, entries);
      const lastUser = [...path].reverse().find((entry) => entry.message?.role === "user");
      this.meta = {
        ...this.meta,
        lastPreview: lastUser ? textOf(lastUser.message?.content).slice(0, 140) : undefined,
        updatedAt: new Date().toISOString(),
      };
      this.host.saveMeta(this.meta);
      this.pending = [];
      this.stream = null;
      this.pushStream();
      this.pushLive({ contextUsage: undefined, tokens: undefined, cost: undefined });
      if (prev === "rpc") await this.ensureRpcNow().catch((err) => log.warn("could not resume after deleting messages", err));
      this.changed();
    });
  }

  /** Make another transcript of this session active (e.g. one created by /new or /fork in the TUI). */
  switchTranscript(name: string): Promise<void> {
    return this.serial(async () => {
      if (this.busy) throw new Error("Wait for the agent to finish before switching transcripts.");
      const file = join(this.paths.pi, basename(name));
      if (!this.validTranscript(file) || !existsSync(file)) throw new Error("Transcript not found");
      const prev = this.driver;
      await this.stopDriver();
      this.meta = { ...this.meta, activeTranscript: basename(name), leafId: undefined, restoreExactLeaf: undefined };
      this.branchRecoveryAvailable = false;
      this.pushLive({ leafId: undefined });
      this.host.saveMeta(this.meta);
      this.attachTail(file);
      if (prev === "rpc") await this.ensureRpcNow();
      this.changed();
    });
  }

  currentLeaf(): string | null {
    if (this.live.leafId !== undefined) return this.live.leafId;
    return this.entries.at(-1)?.id ?? null;
  }

  transcriptFile(): string | null {
    return this.tailFile ?? this.activeTranscriptFile();
  }

  launchPlan(): LaunchPlan | null {
    return this.plan;
  }

  /** Mounts the current container was created with (null = no container applied yet). */
  appliedMounts(): { agent: string; host: string; mode: string }[] | null {
    return this.applied?.mounts ?? null;
  }

  /** Container config the current container was created with (null = none applied yet). */
  appliedContainer(): ContainerConfig | null {
    return this.applied?.container ?? null;
  }

  /** Effective network reachability installed in the current container. */
  appliedNet(): EffectiveNet | null {
    return this.applied?.net ?? null;
  }

  /**
   * Recreate the container to apply mount/network changes. While a run is active the change is
   * marked pending (pi tools already obey the new policy) and applied when the run ends — or now,
   * with `interrupt`. The pending flag is cleared only after the new container is ready.
   */
  async applyRuntimeChanges(interrupt: boolean): Promise<void> {
    this.markPending();
    // A turn can settle inside abort(). Its completion must not queue a second restart.
    if (!interrupt && (this.busy || this.applyingChanges || this.stopFailed)) return;
    const prev = this.driver;
    const stops = this.pendingSinceStops ?? this.stopRequests;
    this.applyingChanges++;
    try {
      await this.serial(async () => {
        if (interrupt) await this.stopRuntimeNow(undefined, true);
        // A later revocation, explicit stop or archive takes precedence over restarting.
        if (prev === "none" || this.applyingChanges > 1 || this.stopRequests !== stops || this.meta.archived || this.stopFailed) return;
        try {
          if (!interrupt) await this.stopDriver();
          if (prev === "tty") await this.takeControlNow("tty");
          else await this.ensureRpcNow();
        } catch (err) {
          this.fail(err);
        }
      });
    } finally {
      this.applyingChanges--;
      this.changed();
    }
  }

  /** Update the bridge policy file in place (takes effect on the next tool call). */
  refreshPolicy(): void {
    if (this.plan) this.host.writeBridgePolicy(this.meta, this.plan);
  }

  // ------------------------------------------------------------------ teardown

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const minutes = this.idleStopMinutes();
    if (!minutes) return;
    this.idleTimer = setTimeout(() => {
      if (this.busy || this.paused || this.pendingUi.size || this.driver === "tty") return this.resetIdleTimer();
      log.info(`idle stop ${this.meta.id}`);
      void this.stopRuntime().catch((err) => log.warn(`idle stop failed for ${this.meta.id}`, err));
    }, minutes * 60_000);
    this.idleTimer.unref?.();
  }

  setPortForward(containerPort: number, hostPort: number | null | undefined): Promise<void> {
    return this.serial(async () => {
      if (this.meta.runtime !== "container") throw new Error("Port forwarding requires a container session.");
      const previous = this.meta.portForwards;
      const existing = previous.find((forward) => forward.containerPort === containerPort);
      if (existing && hostPort !== undefined && existing.hostPort !== hostPort) {
        throw new Error("Remove the existing forward before assigning a different local port.");
      }
      if (!existing && hostPort !== undefined && previous.length >= MAX_PORT_FORWARDS) {
        throw new Error(`A session can forward up to ${MAX_PORT_FORWARDS} ports.`);
      }
      const next =
        hostPort === undefined
          ? previous.filter((forward) => forward.containerPort !== containerPort)
          : existing
            ? previous
            : [...previous, { containerPort, hostPort }];
      const name = this.applied && this.plan?.runtime === "container" ? this.plan.containerName : null;
      if (name) await this.host.syncPorts(name, next, hostPort === undefined ? undefined : containerPort);
      try {
        const meta = { ...this.meta, portForwards: next };
        this.host.saveMeta(meta);
        this.meta = meta;
      } catch (err) {
        if (name) await this.host.syncPorts(name, previous).catch((restore) => log.warn("could not restore port forwards", restore));
        throw err;
      }
      this.changed();
    });
  }

  /** Stop pi and the container (keeps the container for a fast restart). */
  stopRuntime(): Promise<void> {
    this.stopRequests++; // a restart queued before this stop must not undo it
    return this.serial(() => this.stopRuntimeNow());
  }

  /** Management from the overview shares the start/stop queue with the session UI. */
  manageContainer(name: string, id: string, action: "stop" | "delete"): Promise<void> {
    this.stopRequests++;
    return this.serial(async () => {
      await this.host.checkContainer(name, id);
      if (this.plan?.containerName === name) await this.stopRuntimeNow(id);
      else if (action === "stop") await this.host.stopContainer(name, id);
      if (action === "delete") await this.host.removeContainer(name, id);
    });
  }

  private async stopRuntimeNow(expectedId?: string, revoke = false): Promise<void> {
    const interrupt = revoke && this.busy;
    if (interrupt) {
      // Give pi time to record the interruption, then force the stop regardless.
      const aborted = this.abort().catch((err) => log.warn("abort before revocation failed", err));
      await Promise.race([aborted, new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
    if (this.paused) await this.resume().catch(() => undefined);
    let driverErr: unknown = null;
    await this.stopDriver(revoke).catch((err) => (driverErr = err));
    if (this.plan?.runtime === "container") {
      try {
        // Always attempted, even when stopping pi failed: the container stop is what ends access.
        await this.host.stopContainer(this.plan.containerName, expectedId);
        this.applied = null;
        this.paused = false;
      } catch (err) {
        this.stopFailed = true;
        const failure = new Error("Could not confirm the container stopped. Retry Stop. " + (err as Error).message, { cause: err });
        this.fail(failure);
        throw failure;
      }
    } else if (driverErr) {
      this.stopFailed = true;
      this.fail(driverErr);
      throw driverErr;
    }
    if (this.stopFailed) this.lastError = null;
    this.stopFailed = false;
    this.outcome = interrupt ? "interrupted" : "none";
    this.changed();
  }

  close(): void {
    this.opened = false;
  }

  /** Stop everything; waits for any in-flight start to finish first. */
  async dispose(): Promise<void> {
    await this.stopRuntime();
    this.tail?.dispose();
    if (this.bridgeWatch) clearInterval(this.bridgeWatch);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }
}
