// One SDK process per session serves chat and the live terminal. Lifecycle
// changes are serialized and stale callbacks are ignored after a restart.
import { packHistory } from "@shared/history-transfer";
import { activeTime, changeClock, parseBreaks } from "@shared/turns";
import type { ModelService } from "./model-service";
import { mcpKey, runtimeServers, type McpSelection } from "../pi/mcp";
import type { ModelAccess } from "@shared/types";
import type { Activity, Watch, SideProgress } from "@shared/collaboration";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sanitizeUiRequest, sanitizeWidgetLines } from "@shared/ui-request";
import { MAX_PORT_FORWARDS } from "@shared/ports";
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
import { activePath, buildIndex, isTreeEntry, textOf } from "@shared/chat-model";
import { parseJsonl } from "../core/jsonl";
import { isInside, readNoFollow, readTextNoFollow } from "../core/safe-fs";
import { modelsVersion } from "../pi/credentials";
import { writeText, writeJson } from "../core/json-store";
import { logger } from "../core/log";
import { RpcClient, type RpcRecord } from "../pi/rpc-client";
import { restoreTarget, samePosition } from "./branch-restore";
import { branchSelection, nextSelection, type ModelChange, type ProfileModels } from "./model-selection";
import { driverCommand, type LaunchInput, type LaunchPlan } from "./launch";
import type { ContainerTemplate } from "@shared/templates";
import type { StopReason } from "./agent-inbox";
import { isMetric } from "./metrics";
import { SessionLifecycle } from "./lifecycle";
import type { SessionPaths } from "./layout";
import { listTranscripts, readTranscript, trimTranscript, TranscriptHistory, transcriptMetadata } from "./transcript";

const log = logger("session");

type SideReader = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export interface ControllerHost {
  createModelService?(): ModelService;
  offlineModels(): ProfileModels;
  pico?(c: SessionController, tool: string, args: unknown, valid: () => boolean): Promise<unknown>;
  settled?(c: SessionController, aborted: boolean): void;
  taskFinished?(c: SessionController, aborted: boolean): void;
  stopped?(c: SessionController, reason: StopReason): void;
  takeSteer?(c: SessionController): unknown;
  steerDelivered?(c: SessionController, deliveryId: string): void;
  /** Build a fresh launch plan (policy, mounts, args) for this session. */
  plan(meta: SessionMeta): Promise<{ plan: LaunchPlan; cmdInput: LaunchInput }>;
  /** Ensure the container exists/runs (container runtime only). */
  ensureContainer(plan: LaunchPlan, onLog: (s: string) => void, current: () => boolean): Promise<void>;
  prepareSoftware(plan: LaunchPlan, user: string | null, packages: string[], retry?: boolean): Promise<string | undefined>;
  syncPorts(name: string, ports: PortForward[], strictPort?: number): Promise<void>;
  checkContainer(name: string, id: string): Promise<ContainerState>;
  stopContainer(name: string, expectedId?: string): Promise<void>;
  unverified?(meta: SessionMeta): boolean;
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
  emitTerminal(sessionId: string, viewId: string, data: string): void;
  summaryChanged(): void;
  notify(kind: "finished" | "waiting" | "error" | "activity", meta: SessionMeta, message: string): void;
  isViewed(sessionId: string): boolean;
}

type Outcome = "none" | "finished" | "interrupted" | "error";

const UI_DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

/** What the container's firewall actually allows (resolved subnets/hosts, not preferences). */
export interface EffectiveNet {
  mode: string;
  wireGuardProfileId?: string | null;
  wireGuardRoutes?: ContainerConfig["wireGuardRoutes"];
  wireGuardDns?: ContainerConfig["wireGuardDns"];
  wireGuardHostPorts?: number[];
  subnets: string[];
  hosts: string[];
  /** LAN modes: DNS lookups allowed from inside the container */
  dns: boolean;
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

export class SessionController {
  meta: SessionMeta;
  private generation = 0;
  private driver: Driver = "none";
  private rpc: RpcClient | null = null;
  private modelService?: ModelService;
  private child: ChildProcess | null = null;
  private terminalView: string | null = null;
  private plan: LaunchPlan | null = null;
  private starting: Promise<void> | null = null;
  private busy = false;
  private promptRequests = 0;
  private shellRequests = 0;
  private driverShell = false;
  private restarting = false;
  private wakeCheck?: NodeJS.Timeout;
  private wakeIssue?: SessionSummary["wakeIssue"];
  private paused = false;
  private outcome: Outcome = "none";
  private lastError: string | null = null;
  private lastToken?: number;
  private lastOutput?: number;
  private retry?: string;
  watch?: Watch;
  private sideRequests = new Map<string, SideReader | null>();
  private decisions = new Map<string, (ok: boolean) => void>();
  private pendingUi = new Map<string, ExtensionUiRequest>();
  private lastAssistantTs?: number;
  private live: LiveState = { isStreaming: false, isCompacting: false, steeringQueue: [], followUpQueue: [], statusEntries: {}, widgets: {} };
  private stream: StreamState | null = null;
  private pending: PiMessage[] = [];
  private readonly history = new TranscriptHistory((entries, reset, replay) => this.onEntries(entries, reset, replay));
  private branchModel?: { version: number; leafId: SessionMeta["leafId"]; selection: SessionMeta["initialSelection"] };
  private metrics: MetricRecord[] = [];
  private modelsRestartRequired = false;
  private metricsOffset = 0;
  private metricsIno = 0;
  /** While a driver starts, pi's initial leaf report must not overwrite the saved branch. */
  private restoringLeaf = false;
  private branchRecoveryAvailable = false;
  /** Set by Stop while a driver is starting (before pi runs). */
  private cancelStart = false;
  readonly epoch = randomUUID();
  private bridgeWatch: NodeJS.Timeout | null = null;
  private bridgeStamp = "";
  private inventoryStamp = "";
  private seq = 0;
  private outbox: SessionEventPayload[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private hold?: { until: number; pid?: number };
  private editorCapture: { text: string | null } | null = null;
  private closingDriver = false;
  private interruptingForRefresh = false;
  private opened = false;
  /** Volatile UI backup only. Never written to the transcript or sent to pi. */
  draft = "";
  /** Lifecycle operations (start, stop, recreate) run strictly one after another. */
  private readonly lifecycle = new SessionLifecycle();
  private get ops() {
    return this.lifecycle.settled;
  }
  private get opsPending() {
    return this.lifecycle.pending;
  }
  private wasWorking = false;
  private wasReady = false;
  private terminalDraft = false;
  /** A stopped driver can leave a perfectly valid but obsolete bridge.json behind. */
  private driverId = "";
  private bridgeReport: { leafId: string | null; navigation?: TreeNavigation; settled?: boolean; aborted?: boolean } | null = null;
  /** Counts explicit stops (user, archive, idle, teardown) so queued restarts can yield to them. */
  private get stopRequests() {
    return this.lifecycle.epoch;
  }
  private disposed = false;
  private restartWhenIdle = false;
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
    try {
      const data = readTextNoFollow(join(paths.dir, "turn-breaks.json"), 128 * 1024);
      if (data) this.live.turnBreaks = parseBreaks(JSON.parse(data));
    } catch {
      /* Timing is optional for imported and older sessions. */
    }
  }

  // ------------------------------------------------------------------ status

  get status(): SessionStatus {
    if (this.host.unverified?.(this.meta) || (this.stopFailed && this.meta.runtime === "container")) return "unknown";
    if (this.starting || this.restarting) return "starting";
    if (this.paused) return "paused";
    if (this.pendingUi.size > 0 || this.live.terminalDialog) return "waiting";
    // Compaction can also run between turns, while the last outcome is still "finished".
    if (this.live.isCompacting) return "compacting";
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

  get hasActiveWork(): boolean {
    if (this.paused) return false;
    if (this.sideRequests.size || this.shellRequests || this.driverShell) return true;
    return !this.pendingUi.size && !this.live.terminalDialog && (this.busy || this.live.isCompacting || this.promptRequests > 0);
  }

  summary(): SessionSummary {
    return {
      ...this.meta,
      idleHold: this.hold,
      hostApproved: this.meta.runtime !== "host" || this.host.hostApproved(this.meta),
      status: this.status,
      workInProgress: this.workInProgress(),
      shellActive: this.driverShell || this.shellRequests > 0,
      restarting: this.restarting,
      driver: this.driver,
      statusDetail: this.lastError ?? undefined,
      branchRecoveryAvailable: this.branchRecoveryAvailable && !this.starting && this.driver === "none",
      modelsRestartRequired: this.driver !== "none" && this.modelsRestartRequired,
      wakeIssue: this.wakeIssue,
    };
  }

  private changed(): void {
    const active = this.hasSessionActivity();
    // Warming pi, restarting and the automatic idle stop are not work.
    if (this.wasWorking && !active) this.recordActivity("lastUsedAt");
    this.wasWorking = active && !this.closingDriver;
    const clock = changeClock(
      this.live.clock,
      {
        active: this.busy,
        compacting: this.live.isCompacting,
        blocked: this.paused ? "paused" : this.pendingUi.size || this.live.terminalDialog ? "waiting" : undefined,
      },
      Date.now(),
    );
    if (clock !== this.live.clock) this.pushLive({ clock });
    if (this.status !== "running") this.clearWakeCheck();
    this.suspendWatchers();
    this.host.summaryChanged();
    const ready = !active && !this.workInProgress() && !this.disposed && !this.stopFailed && this.driver === "shared";
    if (ready && !this.wasReady) this.host.settled?.(this, false);
    this.wasReady = ready;
    if (this.restartWhenIdle && !this.applyingChanges && !this.workInProgress()) {
      this.restartWhenIdle = false;
      if (!this.disposed && this.driver !== "none" && this.meta.pendingMountChange) void this.applyRuntimeChanges(false).catch((err) => this.fail(err));
    }
  }

  /** Refresh only the visible pane. Reopening a session here could replace a new draft. */
  refreshView() {
    if (!this.host.isViewed(this.meta.id) || !this.rpc || this.rpc.isClosed || this.closingDriver) return;
    this.history.tail?.check();
    this.pushLive(this.live);
    this.pushStream();
    if (this.terminalView && !this.paused) {
      try {
        this.rpc.terminal("terminal_visible", { visible: true, viewId: this.terminalView });
      } catch {
        // A driver exit can race a focus or resume event.
      }
    }
  }

  private clearWakeCheck() {
    clearTimeout(this.wakeCheck);
    this.wakeCheck = undefined;
    this.wakeIssue = undefined;
  }

  /** Silence is not proof of failure. Never cancel work or resubmit a prompt on resume. */
  afterWake() {
    const rpc = this.rpc;
    if (!rpc || rpc.isClosed || this.closingDriver || this.status !== "running") return;
    this.clearWakeCheck();
    this.changed();
    this.history.tail?.check();
    this.readBridgeState();
    const check = setTimeout(async () => {
      const state = await rpc.call<{ idle?: boolean }>("get_state", {}, 5000).catch(() => null);
      if (this.wakeCheck !== check || this.rpc !== rpc || rpc.isClosed || this.closingDriver) return;
      this.wakeCheck = undefined;
      // Reconcile a missed completion only with confirmation from both the
      // current driver and its session file. Pauses between tools are normal.
      this.readBridgeState();
      if (state?.idle && this.bridgeReport?.settled) {
        this.finishRun(!!this.bridgeReport.aborted);
        return;
      }
      if (state && (this.stream?.runningTools.length || this.retry)) return;
      this.wakeIssue = { id: randomUUID(), kind: state ? "quiet" : "unresponsive" };
      log.info("Turn quiet after system resume", this.wakeIssue.kind);
      this.changed();
    }, 15000);
    this.wakeCheck = check;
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
    for (const ev of events) if (ev.kind === "entries" && Array.isArray(ev.entries)) ev.entries = packHistory(ev.entries);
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
      this.history.entries.slice(-200).some((e) => e.message?.timestamp === message.timestamp && e.message?.role === message.role)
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
    if (file === this.history.file && this.history.tail) {
      this.history.tail.start();
      return;
    }
    this.history.select(file);
    this.push({ kind: "entries", entries: [], reset: true });
    if (!file) return;
    if (basename(file) !== this.meta.activeTranscript) {
      this.meta = { ...this.meta, activeTranscript: basename(file) };
      this.host.saveMeta(this.meta);
    }
    this.history.tail?.start();
    this.push({ kind: "transcripts", transcripts: listTranscripts(this.paths.pi), active: basename(file) });
  }

  private onEntries(entries: SessionEntry[], reset: boolean, replay: boolean): void {
    if (!replay && !this.restoringLeaf && this.driver === "shared" && this.busy) {
      // The persisted entry can reach the renderer before the bridge publishes its new leaf.
      const last = [...entries].reverse().find(isTreeEntry);
      if (last) this.updateLeaf(last.id);
    }
    // Drop pending live messages that are now persisted.
    if (this.pending.length) {
      const ts = new Set(
        this.history.entries
          .slice(-200)
          .map((e) => e.message?.timestamp)
          .filter((x): x is number => typeof x === "number"),
      );
      const before = this.pending.length;
      this.pending = this.pending.filter((m) => !(typeof m.timestamp === "number" && ts.has(m.timestamp)));
      if (this.pending.length !== before) this.pushStream();
    }
    this.push({ kind: "entries", entries, reset, historyToken: this.epoch + ":" + this.history.version });
    if (entries.length) {
      const previous = this.meta;
      this.meta = transcriptMetadata(previous, entries, replay);
      if (replay && this.opened && this.driver === "none" && !this.starting) this.showSavedModel();
      if (replay && isDeepStrictEqual(previous, this.meta)) return;
      if (!replay && !this.starting && this.meta.initialSelection && entries.some((e) => e.message?.role === "user" || e.message?.role === "assistant")) {
        this.meta = { ...this.meta, initialSelection: undefined };
      }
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
    if (!this.history.entries.length && typeof leafId === "string") leafId = undefined;
    if (leafId !== this.live.leafId) this.pushLive({ leafId });
    if (!this.restoringLeaf && leafId !== this.meta.leafId) {
      const restoreExactLeaf = leafId !== undefined && this.history.entries.length > 0 && this.history.entries.at(-1)?.id !== leafId;
      this.meta = { ...this.meta, leafId, restoreExactLeaf: restoreExactLeaf || undefined };
      this.host.saveMeta(this.meta);
    }
  }

  needsModelsRestart(): boolean {
    this.checkModelsVersion();
    return this.modelsRestartRequired && !this.meta.pendingMountChange;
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
      if (!b || b.driverId !== this.driverId || b.mode !== "tui") return;
      if (typeof b.sessionFile !== "string" || (typeof b.leafId !== "string" && b.leafId !== null)) return;
      const host = this.plan.map.toHost(b.sessionFile);
      if (!this.validTranscript(host)) return;
      if (this.restoringLeaf && this.history.file && host !== this.history.file && existsSync(this.history.file)) return;
      if (host !== this.history.file) this.attachTail(host);
      this.history.tail?.check();
      this.bridgeStamp = stamp;
      this.bridgeReport = { leafId: b.leafId, navigation: b.navigation, settled: b.busy === false, aborted: b.aborted === true };
      if (!this.restoringLeaf && !this.busy) this.updateLeaf(b.leafId);
      const ctx = b.contextUsage;
      if (ctx && num(ctx.contextWindow) && ctx.contextWindow > 0 && (ctx.tokens === null || num(ctx.tokens)) && (ctx.percent === null || num(ctx.percent))) {
        this.pushLive({ contextUsage: ctx });
      }
    } catch {
      /* not yet written */
    }
  }

  private readInventory(): void {
    if (this.driver === "none" || !this.driverId || !this.plan) return;
    const f = join(this.paths.state, "inventory.json");
    try {
      const st = lstatSync(f);
      const stamp = `${st.ino}:${st.mtimeMs}`;
      if (!st.isFile() || stamp === this.inventoryStamp) return;
      const text = readTextNoFollow(f, 4 * 1024 * 1024);
      if (!text) return;
      const report = JSON.parse(text);
      this.inventoryStamp = stamp;
      // Offline listings belong to the session. A previous driver may have
      // used a local server with the same name as a profile server in this plan.
      if (report?.driverId === this.driverId) this.host.recordInventory(this.plan, report);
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
      while (this.metricsOffset < st.size) {
        const chunk = readNoFollow(f, { offset: this.metricsOffset, maxBytes: 8 * 1024 * 1024 });
        if (!chunk) return;
        const lastNl = chunk.data.lastIndexOf(0x0a);
        if (lastNl < 0) {
          if (chunk.data.length < 8 * 1024 * 1024) return;
          this.metricsOffset += chunk.data.length;
          continue;
        }
        this.metricsOffset += lastNl + 1;
        const { records } = parseJsonl<MetricRecord>(chunk.data.subarray(0, lastNl + 1).toString("utf8"));
        for (const r of records) {
          if (!isMetric(r)) continue;
          this.metrics.push(r);
          if (this.opened) this.push({ kind: "metric", record: r });
        }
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

  /** Visits never postpone cleanup. Side chats and shell commands can leave the transcript unchanged. */
  private recordActivity(field: "lastUsedAt" | "lastViewedAt"): void {
    if (this.disposed) return;
    this.meta = { ...this.meta, cleanupUncertain: field === "lastUsedAt" ? undefined : this.meta.cleanupUncertain, [field]: new Date().toISOString() };
    try {
      this.host.saveMeta(this.meta);
    } catch (error) {
      log.warn("Could not save last session activity", error);
    }
  }

  open(cached?: string): SessionSnapshot {
    this.opened = true;
    if (!this.history.tail) this.attachTail(this.activeTranscriptFile());
    else this.history.tail.start();
    const unread = this.meta.unread;
    this.meta = { ...this.meta, unread: false };
    this.recordActivity("lastViewedAt");
    if (this.driver === "none" && !this.starting) {
      this.live = { ...this.live, ...this.host.offlineModels().display(this.savedSelection()) };
    }
    if (unread) this.changed();
    // The snapshot includes the entire transcript. Don't send the same entries
    // a second time as events while the renderer is waiting for it.
    const metrics = this.allMetrics();
    const historyToken = this.epoch + ":" + this.history.version;
    this.outbox = this.outbox.filter((e) => e.kind !== "entries" && e.kind !== "stream" && e.kind !== "metric" && e.kind !== "metricsReset");
    this.flush();
    return {
      summary: this.summary(),
      draft: this.draft,
      historyToken,
      reusedHistory: cached === historyToken,
      entries: cached === historyToken ? [] : packHistory(this.history.entries),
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
    const image = this.history.tail?.image(ref);
    if (!image) throw new Error("This image is no longer available in the active transcript.");
    return image;
  }

  // ------------------------------------------------------------------ driver lifecycle

  /** Run a lifecycle operation after all previously queued ones. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    return this.lifecycle.run(fn);
  }

  private checkDriver(stops: number, rpc: RpcClient) {
    this.lifecycle.check(stops, this.canStart(stops) && this.rpc === rpc && !rpc.isClosed && !this.closingDriver);
  }

  private canStart(stops: number): boolean {
    return !this.disposed && !this.meta.archived && stops === this.stopRequests;
  }

  private cancelRestarts(): void {
    this.lifecycle.invalidate();
    this.cancelStart = true;
    this.restartWhenIdle = false;
  }

  /** Restart is one operation. Stop and teardown can supersede both the probe and the shutdown. */
  restartRuntime(probe?: () => Promise<void>): Promise<boolean> {
    const stops = this.stopRequests;
    return this.serial(async () => {
      if (!this.canStart(stops)) return false;
      if (this.status === "unknown") throw new Error("Retry the container stop before restarting pi.");
      const checkPodman = this.meta.runtime === "container" && this.status === "error";
      this.restarting = true;
      this.changed();
      try {
        if (checkPodman) await probe?.();
        if (!this.canStart(stops)) return false;
        this.restartWhenIdle = false;
        await this.stopRuntimeNow();
        if (!this.canStart(stops)) return false;
        await this.ensureRpcNow();
        return this.canStart(stops);
      } finally {
        this.restarting = false;
        this.changed();
      }
    });
  }

  /** Both views attach to this process. Opening a view never replaces it. */
  async ensureRpc(): Promise<RpcClient> {
    const stops = this.stopRequests;
    if (!this.canStart(stops)) throw new Error("This session is no longer active.");
    if (this.opsPending === 0 && this.driver === "shared" && this.rpc && !this.rpc.isClosed) return this.rpc;
    return this.serial(async () => {
      if (!this.canStart(stops)) throw new Error("Session start cancelled.");
      const rpc = await this.ensureRpcNow();
      this.checkDriver(stops, rpc);
      return rpc;
    });
  }

  private async ensureRpcNow(openLatest = false): Promise<RpcClient> {
    if (this.host.unverified?.(this.meta)) throw new Error("Container status unknown. Retry the container check before starting pi.");
    if (this.disposed || this.meta.archived) throw new Error("This session is no longer active.");
    if (this.driver === "shared" && this.rpc && !this.rpc.isClosed) return this.rpc;
    const stops = this.stopRequests;
    this.starting = this.startDriver(openLatest);
    this.changed();
    try {
      await this.starting;
    } finally {
      this.starting = null;
      this.changed();
    }
    this.lifecycle.check(stops, this.canStart(stops));
    if (!this.rpc) throw new Error(this.lastError ?? "pi did not start");
    return this.rpc;
  }

  toolWorker() {
    if (!this.applied || !this.plan || !this.cmdInput) return null;
    return {
      name: this.plan.containerName,
      helperImage: this.cmdInput.helperImage,
      network: this.plan.network,
      user: this.cmdInput.execUser,
      persistent: !!this.plan.env.PICO_TOOLS_DIR,
    };
  }

  private workInProgress(): boolean {
    return !!(this.starting || this.restarting || this.closingDriver || this.hasSessionActivity());
  }

  private hasSessionActivity(): boolean {
    return !!(
      this.busy ||
      this.promptRequests ||
      this.shellRequests ||
      this.driverShell ||
      this.terminalDraft ||
      this.sideRequests.size ||
      this.paused ||
      this.live.isStreaming ||
      this.live.isCompacting ||
      this.pendingUi.size ||
      this.live.terminalDialog ||
      (this.hold && this.hold.until > Date.now())
    );
  }

  private requireIdle() {
    if (this.workInProgress()) throw new Error("Wait for the agent to finish or stop it first.");
  }

  async selectTemplate(template: ContainerTemplate) {
    this.requireIdle();
    const stops = this.stopRequests;
    return this.serial(async () => {
      this.requireIdle();
      const restart = this.driver !== "none";
      const next = { ...this.meta, template, templateInvalid: undefined, legacyModels: undefined };
      this.host.saveMeta(next);
      this.meta = next;
      this.configVersion++;
      this.changed();
      if (restart) {
        await this.stopRuntimeNow(undefined, false, "refresh");
        if (this.canStart(stops)) await this.ensureRpcNow();
      }
    });
  }

  rememberApt(packages: string[]) {
    const next = { ...this.meta, rememberedApt: packages };
    this.host.saveMeta(next);
    this.meta = next;
    this.refreshPolicy();
    this.changed();
  }

  private async provision(plan: LaunchPlan, user: string | null, retry = false) {
    this.provisioning = true;
    try {
      const message = await this.host.prepareSoftware(plan, user, this.meta.rememberedApt ?? [], retry);
      if (message) {
        this.push({ kind: "notice", level: "warning", message });
        return { ok: false, message };
      }
      return { ok: true };
    } finally {
      this.provisioning = false;
    }
  }

  retrySoftware() {
    this.requireIdle();
    return this.serial(async () => {
      this.requireIdle();
      if (!this.applied || !this.plan || !this.cmdInput) throw new Error("Start this container first.");
      return this.provision(this.plan, this.cmdInput.execUser, true);
    });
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
  private async prepare() {
    const stops = this.stopRequests;
    const valid = () => this.canStart(stops);
    const check = () => this.lifecycle.check(stops, valid());
    check();
    const version = this.configVersion;
    const start = performance.now();
    const { plan, cmdInput } = await this.host.plan(this.meta);
    const planned = performance.now();
    check();
    if (version !== this.configVersion) return null;
    this.plan = plan;
    this.cmdInput = cmdInput;
    this.modelsRestartRequired = false;
    this.host.writeBridgePolicy(this.meta, plan);
    let ready = planned;
    if (plan.runtime === "container") {
      try {
        await this.host.ensureContainer(
          plan,
          (s) => log.debug(s),
          () => valid() && version === this.configVersion,
        );
      } catch (error) {
        check();
        if (version !== this.configVersion && error instanceof Error && error.message === "Session start cancelled.") return null;
        throw error;
      }
      ready = performance.now();
      this.resetIdleTimer();
      check();
      // Only now is this what the container really has.
      this.applied = {
        mounts: plan.mounts,
        container: cmdInput.container,
        net: {
          mode: cmdInput.container.network,
          wireGuardProfileId: cmdInput.wireGuard ? cmdInput.container.wireGuardProfileId : undefined,
          wireGuardRoutes: cmdInput.wireGuard ? cmdInput.container.wireGuardRoutes : undefined,
          wireGuardDns: cmdInput.wireGuard ? cmdInput.container.wireGuardDns : undefined,
          wireGuardHostPorts: cmdInput.wireGuard ? cmdInput.container.wireGuardHostPorts : undefined,
          subnets: cmdInput.lanSubnets,
          hosts: cmdInput.allowHosts,
          dns: !cmdInput.wireGuard && cmdInput.container.lanDns,
        },
      };
    }
    if (version !== this.configVersion) return null;
    if (plan.runtime === "container") {
      if (plan.legacyModels && JSON.stringify(this.meta.legacyModels) !== JSON.stringify(plan.legacyModels)) {
        this.meta = { ...this.meta, legacyModels: plan.legacyModels };
        this.host.saveMeta(this.meta);
      }
      if (this.meta.template || this.meta.rememberedApt?.length) await this.provision(plan, cmdInput.execUser);
      check();
      if (version !== this.configVersion) return null;
    }
    if (this.meta.pendingMountChange) {
      this.pendingSinceStops = null;
      this.meta = { ...this.meta, pendingMountChange: false };
      this.host.saveMeta(this.meta);
    }
    if (plan.runtime === "container" && this.meta.portForwards.length) {
      await this.host.syncPorts(plan.containerName, this.meta.portForwards).catch((err) => log.warn("could not restore port forwards", err));
    }
    check();
    if (version !== this.configVersion) return null;
    this.startStateWatch();
    return {
      plan,
      cmdInput,
      version,
      timings: { planMs: Math.round(planned - start), containerMs: Math.round(ready - planned), setupMs: Math.round(performance.now() - ready) },
    };
  }

  private provisioning = false;
  private cmdInput: LaunchInput | null = null;
  private applied: { mounts: LaunchPlan["mounts"]; container: ContainerConfig; net: EffectiveNet } | null = null;

  private driverSession(plan: LaunchPlan) {
    const file = this.history.file ?? this.activeTranscriptFile();
    const sessionId = this.meta.id;
    if (file) {
      this.attachTail(file);
      return { transcriptAgentPath: plan.map.toAgent(file) ?? file };
    }
    // Pi normally keeps setup entries in memory until the first user message.
    // Open a durable header so initial extension commands are persisted too.
    const timestamp = new Date().toISOString();
    const path = join(this.paths.pi, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
    const header = { type: "session", version: 3, id: sessionId, timestamp, cwd: plan.cwd };
    writeFileSync(path, JSON.stringify(header) + "\n", { flag: "wx", mode: 0o600 });
    this.attachTail(path);
    return { transcriptAgentPath: plan.map.toAgent(path) ?? path, name: this.meta.titleIsAuto ? undefined : this.meta.title };
  }

  private async startDriver(openLatest = false): Promise<void> {
    if (this.stopFailed) throw new Error("The previous stop failed. Retry Stop before starting pi.");
    this.lastError = null;
    if (this.outcome === "error") this.outcome = "none";
    this.cancelStart = false;
    const stops = this.stopRequests;
    const gen = ++this.generation;
    const valid = () => this.canStart(stops) && gen === this.generation && !this.cancelStart;
    try {
      // A settings change may arrive after the container is ready but before
      // pi exists. Retire obsolete helpers before retrying with a fresh plan.
      for (let attempt = 0; attempt < 5; attempt++) {
        const prepared = await this.prepare();
        if (!prepared) continue;
        const { plan, cmdInput, version, timings } = prepared;
        const serviceStart = performance.now();
        const current = () => valid() && version === this.configVersion;
        this.lifecycle.check(stops, valid());
        const podmanBin = await this.host.podmanBin();
        this.lifecycle.check(stops, valid());
        if (!current()) continue;
        if (plan.runtime === "container" && this.host.createModelService) {
          await this.modelService?.close();
          this.lifecycle.check(stops, valid());
          if (!current()) continue;
          const service = (this.modelService = this.host.createModelService());
          const initial = this.selectionForCopy();
          const primary = this.meta.modelPrimary ?? (initial ? initial.provider + "/" + initial.modelId : this.meta.model);
          await service.start(podmanBin, plan, cmdInput, primary, this.meta.modelAccess, current, (name) => {
            if (gen === this.generation && this.modelService === service) void this.rpc?.call("mcp_unavailable", { name }, 5000).catch(() => {});
          });
          if (!current()) {
            await service.close();
            this.lifecycle.check(stops, valid());
            continue;
          }
          if (service.primary) {
            plan.env.PICO_CURRENT_MODEL = service.primary;
            if (this.meta.modelPrimary !== service.primary) {
              this.meta = { ...this.meta, modelPrimary: service.primary };
              this.host.saveMeta(this.meta);
            }
          }
        }
        this.restoringLeaf = true;
        this.driverId = randomUUID();
        this.bridgeReport = null;
        this.bridgeStamp = "";
        this.inventoryStamp = "";
        const cmd = driverCommand(
          { ...plan, env: { ...plan.env, PICO_DRIVER_ID: this.driverId, PICO_INITIAL_MODEL: JSON.stringify(this.meta.initialSelection ?? null) } },
          cmdInput,
          this.driverSession(plan),
          podmanBin,
        );
        log.info(`start shared pi session ${this.meta.id} (gen ${gen})`);
        const driverStart = performance.now();
        await this.startRpc(gen, cmd, plan, openLatest);
        if (valid())
          log.info("Session startup", {
            ...timings,
            servicesMs: Math.round(driverStart - serviceStart),
            driverMs: Math.round(performance.now() - driverStart),
          });
        return;
      }
      throw Error("The session configuration keeps changing. Try starting again.");
    } catch (err) {
      if (gen === this.generation) {
        await this.modelService?.close();
        if (!valid()) this.outcome = "interrupted";
        else this.fail(err);
      }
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
    const mcp = this.cmdInput?.mcp;
    if (mcp?.invalid) this.notice("MCP disabled because pico-mcp.json is unreadable. Check Settings → MCP.");
    if (mcp && plan.env.PICO_MCP_INPUT === "1") child.stdin.write(JSON.stringify({ entries: runtimeServers(mcp.entries), inactive: mcp.inactive }) + "\n");
    this.child = child;
    this.rpc = rpc;
    this.driver = "shared";
    rpc.on("event", (rec: RpcRecord) => gen === this.generation && this.onRpcEvent(rec));
    rpc.on("ui", (rec: RpcRecord) => gen === this.generation && this.onUiRequest(rec));
    rpc.on("stderr", (s: string) => log.debug(`[${this.meta.id} stderr] ${s.trim()}`));
    rpc.on("exit", (code: number | null, signal: string | null) => gen === this.generation && this.onDriverExit(code, signal, rpc.lastStderr));
    try {
      const stops = this.stopRequests;
      const state = await rpc.call<{
        model?: PiModel;
        thinkingLevel?: string;
        sessionFile?: string;
        sessionName?: string;
        autoCompactionEnabled?: boolean;
        availableThinkingLevels?: string[];
        modelWarning?: string;
      }>("get_state", {}, 90_000);
      if (this.rpc !== rpc || gen !== this.generation) return;
      this.checkDriver(stops, rpc);
      if (state.modelWarning) this.push({ kind: "notice", level: "warning", message: state.modelWarning });
      this.pushLive({
        model: state.model,
        thinkingLevel: state.thinkingLevel,
        availableThinkingLevels: state.availableThinkingLevels,
        sessionFile: state.sessionFile,
        sessionName: state.sessionName,
        autoCompactionEnabled: state.autoCompactionEnabled,
      });
      // Prompts must not reach pi on another branch than the one the user was on.
      await this.waitForBridge(gen, 5000);
      this.checkDriver(stops, rpc);
      await this.restoreLeaf((message) => {
        this.checkDriver(stops, rpc);
        return rpc.call("prompt", { message }, 30_000);
      }, openLatest);
      this.checkDriver(stops, rpc);
      // Non-empty transcripts load their own model. Apply any offline change
      // to the restored branch before accepting a prompt or a side question.
      const saved = this.meta.initialSelection;
      if (saved && this.rpc === rpc && !this.cancelStart) {
        if (this.live.model?.provider !== saved.provider || this.live.model.id !== saved.modelId) {
          await rpc.call("set_model", { provider: saved.provider, modelId: saved.modelId });
        }
        this.checkDriver(stops, rpc);
        if (saved.thinkingLevel && saved.thinkingLevel !== this.live.thinkingLevel) {
          await rpc.call("set_thinking_level", { level: saved.thinkingLevel });
        }
        if (this.history.entries.some((e) => e.message?.role === "user" || e.message?.role === "assistant")) {
          this.meta = { ...this.meta, initialSelection: undefined };
          this.host.saveMeta(this.meta);
        }
      }
      void this.refreshStats();
      this.resetIdleTimer();
    } catch (err) {
      if (gen !== this.generation || this.cancelStart) return;
      this.fail(err);
      // Don't leave a half-started pi behind.
      await this.stopDriver(true).catch(() => undefined);
    }
  }

  /** xterm is disposable. Ask pi to paint the current screen on each attach. */
  showTerminal(viewId: string, visible: boolean): void {
    if (!visible && this.terminalView !== viewId) return;
    this.terminalView = visible ? viewId : null;
    this.rpc?.terminal("terminal_visible", { visible, viewId });
    this.resetIdleTimer();
  }

  terminalInput(viewId: string, data: string): void {
    if (this.terminalView !== viewId || this.paused || (this.restoringLeaf && !this.live.terminalDialog) || this.pendingUi.size) return;
    // Protect the interval before the editor reports its post-input state.
    if (this.rpc) this.terminalDraft = true;
    this.rpc?.terminal("terminal_input", { data });
    this.resetIdleTimer();
  }

  terminalResize(viewId: string, cols: number, rows: number): void {
    if (this.terminalView !== viewId || !Number.isInteger(cols) || !Number.isInteger(rows)) return;
    this.rpc?.terminal("terminal_resize", { cols: Math.min(1000, Math.max(20, cols)), rows: Math.min(500, Math.max(5, rows)) });
  }

  async terminalCommand(text: string): Promise<void> {
    if (this.paused || this.branchRecoveryAvailable) throw new Error("Resume this session before running a terminal command.");
    await this.rpcCall("terminal_command", { text });
  }

  private onDriverExit(code: number | null, signal: string | null, stderr: string): void {
    void this.modelService?.close();
    const expected = this.closingDriver;
    log.info(`driver exit ${this.meta.id} code=${code} signal=${signal} expected=${expected}`);
    // Capture the last position published by session_shutdown, even between watch ticks.
    this.readBridgeState();
    const wasBusy = this.busy;
    this.rpc = null;
    this.child = null;
    this.terminalView = null;
    this.driver = "none";
    this.driverShell = false;
    this.terminalDraft = false;
    this.busy = false;
    this.stream = null;
    this.pushStream();
    this.hold = undefined;
    if (!expected) this.host.stopped?.(this, "exit");
    this.retry = undefined;
    this.watch = undefined;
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
    this.pushLive({ isStreaming: false, isCompacting: false, terminalDialog: false, steeringQueue: [], followUpQueue: [] });
    this.history.tail?.check();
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
      if (report && !this.history.tail?.catchingUp) {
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
      if (!openLatest && typeof saved === "string" && !this.history.entries.length) {
        throw new Error("The saved branch cannot be verified against an empty transcript.");
      }
      const mustNavigate = this.meta.restoreExactLeaf && actual !== saved;
      if (!openLatest && saved !== undefined && this.history.entries.length && (mustNavigate || !samePosition(this.history.entries, saved, actual))) {
        const { target, expected } = restoreTarget(this.history.entries, saved);
        const firstNewEntry = this.history.entries.length;
        actual = await this.navigateTree(target, true, send);
        if (!samePosition(this.history.entries, expected, actual, firstNewEntry)) throw new Error("pi opened a different branch.");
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
    const stops = this.stopRequests;
    return this.serial(async () => {
      if (!this.canStart(stops)) return;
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
    // A stopped driver has its own persistent error banner and recovery action.
    if (this.driver !== "none" && !this.branchRecoveryAvailable) this.push({ kind: "notice", level: "error", message: msg });
    this.changed();
  }

  /** Stop the active driver; resolves once the pi process has exited. */
  async stopDriver(force = false, reason: StopReason = "stop"): Promise<void> {
    this.clearWakeCheck();
    const gen = this.generation;
    this.host.stopped?.(this, reason);
    this.hold = undefined;
    this.closingDriver = true;
    this.terminalDraft = false;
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
      }
      // A killed `podman exec` client can leave pi running inside the container.
      if (unclean && this.plan?.runtime === "container") await this.host.killPiInContainer(this.plan.containerName);
    } finally {
      if (gen === this.generation) await this.modelService?.close();
      this.closingDriver = false;
      // A newer driver may exist if this was an emergency stop racing a start — leave it alone.
      if (gen === this.generation) {
        this.generation++;
        this.rpc = null;
        this.child = null;
        this.terminalView = null;
        this.driver = "none";
        this.driverShell = false;
        this.terminalDraft = false;
        this.busy = false;
        this.stream = null;
        this.pushStream();
        this.pushLive({ isStreaming: false, isCompacting: false, terminalDialog: false });
        this.cancelAllUi();
      }
      this.changed();
    }
  }

  // Inspect the active branch without opening a second view or consuming UI events.
  activity(): Activity {
    return {
      status: this.status,
      hold: this.hold,
      model: this.live.model ? this.live.model.provider + "/" + this.live.model.id : undefined,
      streamingText: this.stream ? textOf(this.stream.content.filter((b) => b.type === "text")).slice(-1800) : undefined,
      isCompacting: this.live.isCompacting,
      lastError: this.lastError ?? undefined,
      lastOutput: this.lastOutput,
      lastToken: this.lastToken,
      retry: this.retry,
      waiting: this.pendingUi.size ? "Approval or input requested" : this.live.terminalDialog ? "Terminal input requested" : undefined,
      sampledAt: Date.now(),
      watch: this.watch,
      tools: (this.stream?.runningTools ?? [])
        .slice(0, 12)
        .map((t) => ({ ...t, args: JSON.stringify(t.args ?? {}).slice(0, 1700), partial: t.partial?.slice(-3500) })),
    };
  }
  taskResult(marker: string) {
    const entries = this.history.entries;
    const leaf = this.live.leafId === undefined ? this.meta.leafId : this.live.leafId;
    const path = activePath(buildIndex(entries), leaf, entries);
    const start = path.findLastIndex((e) => e.message?.role === "user" && textOf(e.message.content).startsWith(marker));
    if (start < 0) return;
    const messages = path.slice(start + 1).map((e) => e.message);
    const end = messages.findIndex((m) => m?.role === "user");
    const final = messages.slice(0, end < 0 ? undefined : end).findLast((m) => m?.role === "assistant");
    if (!final || ["error", "aborted", "toolUse"].includes(final.stopReason ?? "")) return;
    return textOf(final.content).trim();
  }
  recentHistory(limit = 12, before?: string, tools = false) {
    const file = this.transcriptFile();
    const entries = this.history.tail ? this.history.entries : file ? readTranscript(file).entries : [];
    const leaf = this.live.leafId === undefined ? this.meta.leafId : this.live.leafId;
    if (leaf && !entries.some((e) => e.id === leaf)) return [];
    const path = activePath(buildIndex(entries), leaf, entries);
    const out: { id: string; role: string; text: string }[] = [];
    const end = before ? path.findIndex((e) => e.id === before) : path.length;
    for (let i = end - 1; i >= 0 && out.length < limit; i--) {
      const e = path[i]!,
        m = e.message;
      if (!m || !(["user", "assistant"].includes(m.role) || (tools && m.role === "toolResult"))) continue;
      const text =
        textOf(m.content) + (tools && Array.isArray(m.content) ? m.content.map((b) => (b.type === "toolCall" ? " [tool " + b.name + "]" : "")).join("") : "");
      if (text) out.unshift({ id: e.id, role: m.role, text: text.slice(-1500) });
    }
    return out;
  }
  async activeCall<T>(type: string, params: Record<string, unknown>, ms = 30000): Promise<T> {
    if (!this.rpc || this.rpc.isClosed || this.closingDriver || this.starting || this.paused || this.restoringLeaf || this.meta.archived)
      throw Error("This session is not ready. Start or resume it first.");
    return this.rpc.call<T>(type, params, ms);
  }
  async mcpStatus(reconnect?: string) {
    const read = () => this.activeCall<import("@shared/mcp").McpStatus>("mcp_status", { reconnect }, reconnect ? 60000 : 15000);
    if (!reconnect) return read();
    const rpc = this.rpc,
      stops = this.stopRequests;
    const check = () => {
      if (!rpc || rpc !== this.rpc || !this.canStart(stops) || this.workInProgress() || this.paused || this.meta.pendingMountChange)
        throw Error("Wait for this session to finish applying changes.");
    };
    check();
    return this.serial(async () => {
      check();
      if (this.plan?.runtime === "container") await this.modelService?.ensureMcp(reconnect);
      check();
      return read();
    });
  }

  async updateMcp(next: McpSelection) {
    const plan = this.plan;
    if (!plan || this.driver === "none") return;
    if (plan.mcpKey === mcpKey(next)) {
      // Only a collision with a local or extension-provided name needs a
      // restart. Reserve other names live so a later /reload still hides them.
      if (plan.env.PICO_MCP_DISABLED === "1") return;
      const updated = await this.activeCall<boolean>("mcp_reserve", { inactive: next.inactive }, 3000).catch(() => false);
      if (updated === true || plan !== this.plan || this.currentDriver === "none") return;
    }
    this.markConfigChanged();
    await this.applyRuntimeChanges(false);
  }

  async cancelSide(requestId: string) {
    if (!this.sideRequests.get(requestId)) return;
    if (this.paused) throw Error("Resume this session before cancelling side work.");
    await this.activeCall("side_cancel", { requestId }, 3000);
  }
  sideProgress(progress: SideProgress) {
    this.push({ kind: "sideProgress", progress });
  }
  async sideCall<T>(requestId: string, prepare: () => Promise<{ params: Record<string, unknown>; read: SideReader }>) {
    if (this.sideRequests.size) throw Error("A side question is already running. Wait or cancel it first.");
    // Copying a private workspace and collecting activity can take time too.
    const rpc = this.rpc;
    const stops = this.stopRequests;
    this.sideRequests.set(requestId, null);
    this.changed();
    try {
      const { params, read } = await prepare();
      if (!this.canStart(stops) || this.rpc !== rpc) throw Error("Side question cancelled.");
      this.sideRequests.set(requestId, read);
      return await this.activeCall<T>("side_ask", { requestId, ...params }, 605000);
    } finally {
      this.sideRequests.delete(requestId);
      this.changed();
    }
  }
  askPico(title: string, message: string) {
    if (this.decisions.size >= 6) throw Error("Too many pending requests");
    const id = "pico-" + randomUUID();
    const request: ExtensionUiRequest = { id, method: "confirm", title, message };
    this.pendingUi.set(id, request);
    this.push({ kind: "ui", request });
    this.changed();
    this.host.notify("waiting", this.meta, title);
    return new Promise<boolean>((resolve) => this.decisions.set(id, resolve));
  }
  revokeDecisions() {
    for (const id of this.decisions.keys()) this.respondUi(id, { cancelled: true });
  }
  notice(message: string) {
    this.push({ kind: "notice", level: "warning", message });
    this.host.notify("activity", this.meta, message);
  }
  private observed(event: Watch) {
    if (!this.watch || (this.watch !== event && event !== "finish")) return;
    this.watch = undefined;
    this.notice(event === "output" ? "New tool output received." : "Tool or agent finished.");
  }
  refreshPico() {
    this.refreshPolicy();
    if (this.rpc && !this.rpc.isClosed) void this.rpc.call("pico_refresh", {}, 5000).catch(() => undefined);
  }
  resetIdle() {
    this.resetIdleTimer();
  }
  holdIdle(hold?: { until: number; pid?: number }) {
    this.hold = hold;
    this.resetIdleTimer();
    this.changed();
  }
  // ------------------------------------------------------------------ RPC events

  /** Opening the picker and choosing an item can reuse the branch resolved on open.
   * Only cache the preference, so edits to the profile's model catalog still apply. */
  private savedSelection() {
    const { initialSelection, leafId } = this.meta;
    if (initialSelection) return initialSelection;
    const { version } = this.history;
    if (this.branchModel?.version !== version || this.branchModel.leafId !== leafId) {
      this.branchModel = { version, leafId, selection: branchSelection(this.history.entries, this.meta) };
    }
    return this.branchModel.selection;
  }

  private showSavedModel(catalog = this.host.offlineModels()) {
    const display = catalog.display(this.savedSelection());
    const { model, thinkingLevel, availableThinkingLevels } = this.live;
    if (!isDeepStrictEqual(display, { model, thinkingLevel, availableThinkingLevels })) this.pushLive(display);
  }

  async models(approvedOnly = false) {
    if (this.driver === "none") {
      const catalog = this.host.offlineModels();
      this.showSavedModel(catalog);
      const access = this.meta.modelAccess;
      if (!approvedOnly || this.meta.runtime !== "container" || access?.mode === "all") return catalog.models;
      const model = this.live.model;
      return catalog.models.filter(
        (m) => (m.provider === model?.provider && m.id === model.id) || (access?.mode === "selected" && access.additional.includes(m.provider + "/" + m.id)),
      );
    }
    const live = (await this.activeCall<{ models: PiModel[] }>("get_available_models", {})).models ?? [];
    return this.modelService && !approvedOnly
      ? [...this.modelService.catalog, ...live.filter((m) => !this.modelService!.catalog.some((v) => v.provider === m.provider && v.id === m.id))]
      : live;
  }

  async instructionPreview(draft: { basePrompt: string; instructions: string }) {
    if (this.driver !== "shared" || this.starting) return {};
    return this.activeCall<{ text?: string; last?: string; layers?: string[] }>("get_instructions", { draft });
  }

  async setModelAccess(access: ModelAccess) {
    if (this.meta.runtime !== "container") throw Error("Scoped model access requires a container.");
    if (this.starting || this.restarting || this.closingDriver) throw Error("Wait for pi to finish starting.");
    const service = this.driver === "shared" ? this.modelService : undefined;
    const current = this.live.model;
    if (service) await service.select(service.primary, access);
    this.meta = { ...this.meta, modelAccess: access.mode === "current" ? undefined : access };
    this.host.saveMeta(this.meta);
    this.changed();
    if (service) {
      const live = current && current.provider + "/" + current.id;
      const fallback = service.catalog.find((m) => m.provider + "/" + m.id === service.primary);
      const reset = live && live !== service.primary && access.mode !== "all" && !(access.mode === "selected" && access.additional.includes(live));
      await this.activeCall("refresh_models", reset && fallback ? { provider: fallback.provider, modelId: fallback.id } : {});
    }
  }

  async changeModel(change: ModelChange) {
    if (this.driver === "shared") {
      const service = this.modelService;
      if (service?.catalog.length && (change.type === "set_model" || change.type === "cycle_model")) {
        const current = service.catalog.findIndex((m) => m.id === this.live.model?.id && m.provider === this.live.model?.provider);
        const next = change.type === "set_model" ? { provider: change.provider, id: change.modelId } : service.catalog[(current + 1) % service.catalog.length]!;
        const key = next.provider + "/" + next.id;
        const previous = service.primary;
        if (previous !== key) {
          if (this.hasSessionActivity()) throw Error("Wait for the session to finish before changing model access.");
          await service.select(key, this.meta.modelAccess);
          try {
            await this.activeCall("refresh_models", { provider: next.provider, modelId: next.id });
            if (service !== this.modelService || this.driver !== "shared") throw Error("Session closed.");
            this.meta = { ...this.meta, modelPrimary: key };
            this.host.saveMeta(this.meta);
            this.changed();
          } catch (error) {
            await service.select(previous, this.meta.modelAccess);
            await this.activeCall("refresh_models", {}).catch(() => {});
            throw error;
          }
          return;
        }
        if (change.type === "cycle_model") return;
      }
      const { type, ...params } = change;
      await this.activeCall(type, params);
      return;
    }
    if (this.disposed || this.starting || this.restarting || this.meta.archived || this.status === "unknown") throw Error("Session is not ready.");
    const catalog = this.host.offlineModels();
    const initialSelection = nextSelection(catalog, this.savedSelection(), change);
    const next = {
      ...this.meta,
      initialSelection,
      ...(this.meta.runtime === "container" && (change.type === "set_model" || change.type === "cycle_model")
        ? { modelPrimary: initialSelection.provider + "/" + initialSelection.modelId }
        : {}),
    };
    this.host.saveMeta(next);
    this.meta = next;
    // The sidebar shows the last answer's model. Staging a choice changes only
    // this chat's controls, so avoid rebuilding the profile and probing containers.
    this.showSavedModel(catalog);
  }

  selectionForCopy() {
    const file = this.activeTranscriptFile();
    const display =
      this.driver !== "none" && this.live.model
        ? this.live
        : this.host
            .offlineModels()
            .display(branchSelection(file && !this.meta.initialSelection ? readTranscript(file).entries : this.history.entries, this.meta));
    return display.model ? { provider: display.model.provider, modelId: display.model.id, thinkingLevel: display.thinkingLevel } : undefined;
  }
  private rememberSelection() {
    const model = this.live.model;
    if (!model || this.restoringLeaf || this.history.entries.some((e) => e.message?.role === "user" || e.message?.role === "assistant")) return;
    const saved = this.meta.initialSelection;
    if (saved?.provider === model.provider && saved.modelId === model.id && saved.thinkingLevel === this.live.thinkingLevel) return;
    this.meta = { ...this.meta, initialSelection: { provider: model.provider, modelId: model.id, thinkingLevel: this.live.thinkingLevel } };
    this.host.saveMeta(this.meta);
  }

  private onRpcEvent(rec: RpcRecord): void {
    if (rec.type === "terminal_draft") {
      this.terminalDraft = rec.dirty === true;
      this.changed();
      return;
    }
    if (rec.type === "terminal_data") {
      if (this.terminalView && rec.viewId === this.terminalView && typeof rec.data === "string")
        this.host.emitTerminal(this.meta.id, this.terminalView, rec.data);
      return;
    }
    this.resetIdleTimer();
    const now = Date.now();
    if ((this.wakeCheck || this.wakeIssue) && /^(agent_start|message_|tool_execution_|auto_retry_)/.test(rec.type)) {
      const displayed = !!this.wakeIssue;
      this.clearWakeCheck();
      if (displayed) this.changed();
    }
    switch (rec.type) {
      case "side_open": {
        if (this.terminalView && typeof rec.text === "string") this.push({ kind: "sideOpen", text: rec.text.slice(0, 12000) });
        break;
      }
      case "side_progress": {
        const requestId = String(rec.requestId);
        if (this.sideRequests.has(requestId))
          this.sideProgress({
            requestId,
            activity: typeof rec.activity === "string" ? rec.activity.slice(0, 200) : undefined,
            delta: typeof rec.delta === "string" ? rec.delta.slice(0, 64000) : undefined,
          });
        break;
      }
      case "side_lookup": {
        const rpc = this.rpc,
          id = rec.id,
          read = this.sideRequests.get(String(rec.requestId));
        if (!rpc || typeof id !== "string" || !read || typeof rec.reader !== "string") return;
        void read(rec.reader, rec.args && typeof rec.args === "object" ? (rec.args as Record<string, unknown>) : {})
          .then(
            (value) => rpc.picoReply(id, value),
            (e) => rpc.picoReply(id, null, String(e.message ?? e)),
          )
          .catch(() => undefined);
        break;
      }
      case "pico_steer_ready": {
        const rpc = this.rpc;
        if (!rpc || rpc.isClosed || typeof rec.id !== "string") return;
        try {
          const message = this.busy && !this.closingDriver && !this.starting && !this.disposed ? this.host.takeSteer?.(this) : undefined;
          rpc.picoReply(rec.id, message ?? null);
        } catch (e) {
          log.warn("Could not check incoming steering", e);
          if (!rpc.isClosed) rpc.picoReply(rec.id, null);
        }
        break;
      }
      case "mcp_stopped":
        this.notice("Stopped after three identical failed MCP calls or batches. Check the connection in Permissions → MCP before continuing.");
        break;
      case "pico_steer_delivered":
        if (typeof rec.deliveryId === "string") this.host.steerDelivered?.(this, rec.deliveryId);
        break;
      case "pico_delivery_error":
        this.notice("Incoming agent message failed: " + String(rec.error).slice(0, 200));
        break;
      case "pico_request": {
        const rpc = this.rpc,
          gen = this.generation,
          id = rec.id;
        if (!rpc || typeof id !== "string" || typeof rec.tool !== "string" || !this.host.pico) return;
        const valid = () => gen === this.generation && rpc === this.rpc && !rpc.isClosed && this.busy && !this.meta.archived;
        void this.host
          .pico(this, rec.tool, rec.args, valid)
          .then(
            (value) => {
              if (valid()) rpc.picoReply(id, value);
            },
            (e) => {
              if (rpc === this.rpc && !rpc.isClosed) rpc.picoReply(id, null, String(e.message ?? e));
            },
          )
          .catch(() => undefined);
        break;
      }
      case "ui_closed":
        if (typeof rec.id === "string" && !this.decisions.has(rec.id) && this.pendingUi.delete(rec.id)) {
          this.push({ kind: "uiClosed", requestId: rec.id });
          this.changed();
        }
        break;
      case "terminal_dialog":
        this.pushLive({ terminalDialog: rec.open === true });
        if (rec.open) this.host.notify("waiting", this.meta, "An extension needs input in Terminal");
        this.changed();
        break;
      case "session_changed":
      case "model_state":
        if (rec.type === "session_changed") {
          this.pending = [];
          this.stream = null;
          this.pushStream();
          this.pushLive({ statusEntries: {}, widgets: {}, steeringQueue: [], followUpQueue: [], terminalDialog: false });
          this.readBridgeState();
          void this.refreshStats();
        }
        this.pushLive({
          model: rec.model as PiModel,
          thinkingLevel: rec.thinkingLevel as string,
          availableThinkingLevels: rec.availableThinkingLevels as string[],
          sessionName: rec.sessionName as string,
          sessionFile: rec.sessionFile as string,
          autoCompactionEnabled: rec.autoCompactionEnabled === true,
        });
        if (rec.type === "model_state") this.rememberSelection();
        break;
      case "agent_start":
        if (this.bridgeReport) this.bridgeReport.settled = false;
        this.lastToken = undefined;
        this.lastAssistantTs = undefined;
        this.lastOutput = undefined;
        this.retry = undefined;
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
          this.stream = { ...newStream(now), messageTs: m.timestamp };
          this.pushStream();
        } else if (m && (m.role === "user" || m.role === "bashExecution" || m.role === "custom")) {
          this.queuePending(m);
          this.pushStream();
        }
        break;
      }
      case "message_update": {
        if ((rec.assistantMessageEvent as { delta?: string })?.delta) this.lastToken = now;
        if (!this.stream) this.stream = newStream(now);
        const event = rec.assistantMessageEvent as Parameters<typeof applyAssistantEvent>[1];
        const stream = applyAssistantEvent(this.stream, event, now);
        const thinking = typeof event?.type === "string" && event.type.startsWith("thinking_") && event.type !== "thinking_end";
        this.stream = { ...stream, lastActivity: now, thinkingAt: thinking ? (stream.thinkingAt ?? activeTime(this.live.clock, now)) : undefined };
        this.pushStream();
        break;
      }
      case "message_end": {
        const m = rec.message as PiMessage | undefined;
        if (m?.role === "assistant") {
          this.lastAssistantTs = m.timestamp;
          this.pending = this.pending.filter((p) => p.timestamp !== m.timestamp || p.role !== m.role);
          this.queuePending(m);
          this.stream = this.stream && this.stream.runningTools.length ? { ...this.stream, content: [] } : null;
          this.pushStream();
        } else if (m?.role === "toolResult") {
          this.queuePending(m);
          this.pushStream();
        }
        this.history.tail?.check();
        break;
      }
      case "tool_execution_start": {
        const s = this.stream ?? newStream(now);
        this.stream = {
          ...s,
          lastActivity: now,
          thinkingAt: undefined,
          runningTools: [
            ...s.runningTools.filter((t) => t.id !== rec.toolCallId),
            { id: String(rec.toolCallId), name: String(rec.toolName), args: rec.args, startedAt: now, activeStart: activeTime(this.live.clock, now) },
          ],
        };
        this.pushStream();
        break;
      }
      case "tool_execution_update": {
        if (!this.stream) break;
        const partial = toolPartialText(rec.partialResult);
        if (partial && this.stream.runningTools.find((t) => t.id === rec.toolCallId)?.partial !== partial) {
          this.lastOutput = now;
          this.observed("output");
        }
        this.stream = {
          ...this.stream,
          lastActivity: Math.max(this.lastOutput ?? 0, this.stream.lastActivity ?? this.stream.startedAt),
          runningTools: this.stream.runningTools.map((t) =>
            t.id === rec.toolCallId ? { ...t, partial, updatedAt: partial && partial !== t.partial ? now : t.updatedAt } : t,
          ),
        };
        this.pushStream();
        break;
      }
      case "tool_execution_end": {
        this.observed("finish");
        if (!this.stream) break;
        const runningTools = this.stream.runningTools.filter((t) => t.id !== rec.toolCallId);
        this.stream = runningTools.length || this.stream.content.length ? { ...this.stream, runningTools } : null;
        this.pushStream();
        break;
      }
      case "turn_end":
      case "agent_end":
        this.history.tail?.check();
        break;
      case "agent_settled":
        this.finishRun(!!rec.aborted);
        break;
      case "queue_update":
        this.pushLive({
          queueIds: rec.queueIds as LiveState["queueIds"],
          steeringQueue: (rec.steering as string[]) ?? [],
          followUpQueue: (rec.followUp as string[]) ?? [],
        });
        break;
      case "compaction_start":
        this.pushLive({ isCompacting: true });
        this.changed();
        this.push({ kind: "notice", level: "info", message: `Compacting context (${String(rec.reason)})…` });
        break;
      case "compaction_end": {
        this.pushLive({ isCompacting: false });
        this.changed();
        const err = rec.errorMessage as string | undefined;
        if (err) this.push({ kind: "notice", level: "error", message: `Compaction failed: ${err}` });
        else if (!rec.aborted)
          this.push({ kind: "notice", level: "info", message: rec.willRetry ? "Context compacted. Retrying the interrupted turn…" : "Context compacted." });
        this.history.tail?.check();
        void this.refreshStats();
        break;
      }
      case "auto_retry_start":
        this.retry = "Retry " + String(rec.attempt) + " of " + String(rec.maxAttempts);
        this.push({
          kind: "notice",
          level: "warning",
          message: `Retrying (${String(rec.attempt)}/${String(rec.maxAttempts)}): ${String(rec.errorMessage ?? "")}`,
        });
        break;
      case "auto_retry_end":
        this.retry = undefined;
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
        this.rememberSelection();
        break;
      case "extension_error":
        this.push({
          kind: "notice",
          level: "error",
          message: `Extension error (${basename(String(rec.extensionPath ?? ""))}, ${String(rec.event)}): ${String(rec.error)}`,
        });
        break;
      case "shell_activity":
        this.driverShell = rec.active === true;
        if (!this.driverShell) {
          this.history.tail?.check();
          this.resetIdleTimer();
        }
        this.changed();
        break;
      case "bash_execution_update":
        if (typeof rec.id === "string") this.push({ kind: "bash", requestId: rec.id, delta: String(rec.delta ?? "") });
        break;
      default:
        break;
    }
  }

  private finishRun(aborted: boolean): void {
    // Metrics contain wall time. Keep only the exceptions needed to subtract
    // pauses and approval waits when folding the transcript after a restart.
    const clock = changeClock(this.live.clock, { active: true, compacting: false }, Date.now());
    if (this.lastAssistantTs && clock && (clock.pausedMs || clock.waitingMs)) {
      const { pausedMs, waitingMs } = clock;
      const turnBreaks = parseBreaks({ ...this.live.turnBreaks, [this.lastAssistantTs]: { pausedMs, waitingMs } });
      this.pushLive({ turnBreaks });
      try {
        writeJson(join(this.paths.dir, "turn-breaks.json"), turnBreaks, 0o600);
      } catch {
        log.warn("Could not save pause durations.");
      }
    }
    this.observed("finish");
    this.retry = undefined;
    this.revokeDecisions();
    this.busy = false;
    this.stream = null;
    this.pushStream();
    this.outcome = aborted ? "interrupted" : "finished";
    this.pushLive({ isStreaming: false });
    this.history.tail?.check();
    void this.refreshStats();
    if (!this.host.isViewed(this.meta.id) && !aborted) {
      this.meta = { ...this.meta, unread: true };
      this.host.saveMeta(this.meta);
    }
    this.host.taskFinished?.(this, aborted);
    this.host.settled?.(this, aborted && !this.interruptingForRefresh);
    if (!aborted) this.host.notify("finished", this.meta, "Finished");
    this.changed();
    this.resetIdleTimer();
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
      if (id.startsWith("pico-")) return;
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
    const decision = this.decisions.get(requestId);
    if (decision) {
      this.decisions.delete(requestId);
      decision("confirmed" in response && response.confirmed === true);
    } else this.rpc?.respondUi(requestId, response as Record<string, unknown>);
    this.push({ kind: "uiClosed", requestId });
    this.changed();
  }

  private cancelAllUi(): void {
    this.revokeDecisions();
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
    const stops = this.stopRequests;
    this.promptRequests++;
    this.changed();
    try {
      const rpc = await this.ensureRpc();
      this.checkDriver(stops, rpc);
      if (this.meta.titleIsAuto && !this.history.entries.some((e) => e.message?.role === "user") && !text.startsWith("/")) {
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
      this.changed();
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
  async abort(wakeId?: string): Promise<{ restored: string[] }> {
    // A queued click on the wake banner must never stop a subsequent turn.
    if (wakeId !== undefined && wakeId !== this.wakeIssue?.id) return { restored: [] };
    // Stop agent must also invalidate prompts and commands queued behind startup.
    if (this.starting || this.restarting || (!this.rpc && this.opsPending)) {
      this.cancelRestarts();
      if (this.restarting && !this.starting) return { restored: [] };
    }
    if (this.paused) await this.resume();
    if (this.starting && this.rpc) {
      this.cancelAllUi();
      await this.stopDriver(true);
      this.outcome = "interrupted";
      this.changed();
      return { restored: [] };
    }
    if (this.starting && !this.rpc) {
      // Cancel a start in progress (the container may still be building/starting).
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
    if (this.rpc !== rpc || (wakeId !== undefined && wakeId !== this.wakeIssue?.id)) return { restored };
    this.cancelAllUi();
    try {
      await rpc.call("abort_bash", {}, 3000).catch(() => undefined);
      if (wakeId !== undefined && wakeId !== this.wakeIssue?.id) return { restored };
      await rpc.call("abort", {}, 5000);
      // pi waits for idle before acknowledging abort. A missed settled event
      // should not leave the Stop button stuck on a completed turn.
      if (wakeId !== undefined && wakeId === this.wakeIssue?.id && this.rpc === rpc) this.finishRun(true);
    } catch (err) {
      // Only escalate against the pi this abort was sent to (a revocation may already have replaced it).
      if (this.rpc === rpc && (wakeId === undefined || wakeId === this.wakeIssue?.id)) {
        log.warn(`abort did not settle for ${this.meta.id}; stopping pi`, err);
        await this.stopDriver(true);
        this.outcome = "interrupted";
        this.changed();
      }
    }
    return { restored };
  }

  pause(): Promise<void> {
    const stops = this.stopRequests;
    return this.serial(async () => {
      if (this.paused || !this.canStart(stops)) return;
      const gen = this.generation;
      if (this.plan?.runtime === "container") {
        if (!(await this.host.pauseContainer(this.plan.containerName))) throw new Error("No matching session container found for this installation.");
      } else if (this.child?.pid) {
        process.kill(this.child.pid, "SIGSTOP");
      } else {
        throw new Error("Nothing is running");
      }
      if (gen !== this.generation || !this.canStart(stops)) return;
      this.paused = true;
      this.changed();
    });
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    if (this.plan?.runtime === "container") {
      if (!(await this.host.unpauseContainer(this.plan.containerName))) throw new Error("No matching session container found for this installation.");
    } else if (this.child?.pid) process.kill(this.child.pid, "SIGCONT");
    this.paused = false;
    this.changed();
  }

  async rpcCall<T>(type: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    const stops = this.stopRequests;
    const shell = type === "bash";
    if (shell) {
      this.shellRequests++;
      this.changed();
    }
    try {
      const rpc = await this.ensureRpc();
      this.checkDriver(stops, rpc);
      return await rpc.call<T>(type, params, timeoutMs);
    } finally {
      if (shell) {
        this.shellRequests--;
        this.resetIdleTimer();
        this.changed();
      }
    }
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
      if (this.driver !== "shared" || !rpc || rpc.isClosed || this.opsPending > 0) return this.lastCommands;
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
    const stops = this.stopRequests;
    return this.serial(async () => {
      if (this.workInProgress()) throw new Error("Stop the agent before deleting messages.");
      const prev = this.driver;
      await this.stopDriver(false, "transcript");
      this.history.tail?.check();
      const file = this.transcriptFile();
      if (!file || !this.validTranscript(file)) throw new Error("This session has no transcript yet.");
      const { leafId, records } = trimTranscript(file, this.live.leafId !== undefined ? this.live.leafId : this.meta.leafId, entryId);
      writeText(file, records.map((entry) => JSON.stringify(entry)).join("\n") + "\n", 0o600);
      this.branchRecoveryAvailable = false;
      this.history.tail?.check();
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
      if (prev === "shared" && this.canStart(stops)) await this.ensureRpcNow().catch((err) => log.warn("could not resume after deleting messages", err));
      this.changed();
    });
  }

  /** Make another transcript of this session active (e.g. one created by /new or /fork in the TUI). */
  switchTranscript(name: string): Promise<void> {
    const stops = this.stopRequests;
    return this.serial(async () => {
      if (this.workInProgress()) throw new Error("Wait for the agent to finish before switching transcripts.");
      const file = join(this.paths.pi, basename(name));
      if (!this.validTranscript(file) || !existsSync(file)) throw new Error("Transcript not found");
      const prev = this.driver;
      await this.stopDriver(false, "transcript");
      this.meta = { ...this.meta, activeTranscript: basename(name), leafId: undefined, restoreExactLeaf: undefined, initialSelection: undefined };
      this.branchRecoveryAvailable = false;
      this.pushLive({ leafId: undefined });
      this.host.saveMeta(this.meta);
      this.attachTail(file);
      if (prev === "none") this.showSavedModel();
      if (prev === "shared" && this.canStart(stops)) await this.ensureRpcNow();
      this.changed();
    });
  }

  currentLeaf(): string | null | undefined {
    return this.live.leafId;
  }

  transcriptFile(): string | null {
    return this.history.file ?? this.activeTranscriptFile();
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
    if (!interrupt && (this.stopFailed || this.disposed)) return;
    if (!interrupt && (this.applyingChanges || this.workInProgress())) {
      this.restartWhenIdle = true;
      return;
    }
    this.restartWhenIdle = false;
    const prev = this.driver;
    const stops = this.pendingSinceStops ?? this.stopRequests;
    this.applyingChanges++;
    try {
      // Stop an in-progress package download immediately on access revocation.
      if (interrupt && this.provisioning && this.plan?.runtime === "container") await this.host.stopContainer(this.plan.containerName).catch(() => undefined);
      await this.serial(async () => {
        if (interrupt) await this.stopRuntimeNow(undefined, true, "refresh");
        // A later revocation, explicit stop or archive takes precedence over restarting.
        if (prev === "none" || this.applyingChanges > 1 || !this.canStart(stops) || this.stopFailed) return;
        if (!interrupt && this.workInProgress()) {
          this.restartWhenIdle = true;
          return;
        }
        try {
          if (!interrupt) await this.stopDriver(false, "refresh");
          if (this.canStart(stops) && this.applyingChanges === 1) await this.ensureRpcNow();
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
      if (
        (this.hold && this.hold.until > Date.now()) ||
        this.hasActiveWork ||
        this.paused ||
        this.pendingUi.size ||
        this.live.terminalDialog ||
        this.terminalView ||
        this.terminalDraft
      )
        return this.resetIdleTimer();
      log.info(`idle stop ${this.meta.id}`);
      void this.stopRuntime("idle").catch((err) => log.warn(`idle stop failed for ${this.meta.id}`, err));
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
      this.refreshPolicy();
      this.changed();
    });
  }

  /** Stop pi and the container (keeps the container for a fast restart). */
  stopRuntime(reason: "stop" | "idle" = "stop"): Promise<void> {
    this.cancelRestarts();
    return this.serial(() => this.stopRuntimeNow(undefined, false, reason));
  }

  /** Management from the overview shares the start/stop queue with the session UI. */
  manageContainer(name: string, id: string, action: "stop" | "delete"): Promise<void> {
    this.cancelRestarts();
    return this.serial(async () => {
      await this.host.checkContainer(name, id);
      if (this.plan?.containerName === name) await this.stopRuntimeNow(id);
      else if (action === "stop") await this.host.stopContainer(name, id);
      if (action === "delete") await this.host.removeContainer(name, id);
    });
  }

  canCleanUp(pending = 0): boolean {
    return (
      this.opsPending === pending &&
      !this.disposed &&
      !this.opened &&
      !this.draft.trim() &&
      this.status === "stopped" &&
      !this.workInProgress() &&
      !this.live.steeringQueue.length &&
      !this.live.followUpQueue.length
    );
  }

  /** Yield to any launch or user action queued during the Podman check. */
  async cleanUpStopped(remove: (stillStopped: () => boolean) => Promise<void>): Promise<void> {
    if (!this.canCleanUp()) return;
    await this.serial(() => remove(() => this.canCleanUp(1)));
  }

  private async stopRuntimeNow(expectedId?: string, revoke = false, reason: StopReason = "stop"): Promise<void> {
    const interrupt = revoke && this.busy;
    if (interrupt) {
      // Give pi time to record the interruption, then force the stop regardless.
      this.interruptingForRefresh = reason === "refresh";
      const aborted = this.abort().catch((err) => log.warn("abort before revocation failed", err));
      await Promise.race([aborted, new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
    if (this.paused) await this.resume().catch(() => undefined);
    let driverErr: unknown = null;
    await this.stopDriver(revoke, reason).catch((err) => (driverErr = err));
    this.interruptingForRefresh = false;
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

  releaseHistory() {
    if (this.opened || this.driver !== "none" || this.starting || this.restarting || this.opsPending) return;
    this.history.release();
    this.metrics = [];
    this.metricsOffset = 0;
    this.metricsIno = 0;
  }

  private suspendWatchers() {
    if (this.opened || this.driver !== "none" || this.starting) return;
    this.history.tail?.suspend();
    if (this.bridgeWatch) clearInterval(this.bridgeWatch);
    this.bridgeWatch = null;
  }

  close(): void {
    if (this.terminalView) this.showTerminal(this.terminalView, false);
    if (this.opened) this.recordActivity("lastViewedAt");
    this.opened = false;
    this.suspendWatchers();
  }

  /** Stop everything; waits for any in-flight start to finish first. */
  async dispose(): Promise<void> {
    this.disposed = true;
    try {
      await this.stopRuntime();
    } catch (error) {
      // The service retains ownership after failed teardown so Stop can be retried.
      this.disposed = false;
      throw error;
    }
    this.history.release();
    if (this.bridgeWatch) clearInterval(this.bridgeWatch);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }
}
