import { ModelService } from "./model-service";
import { selectedMcp, mcpKey } from "../pi/mcp";
import { TaskBoard } from "./tasks";
import { prepareSessionFiles, resourceKey, sessionResources } from "./session-files";
import { modelEndpoints } from "@shared/model-config";
import { MetricsService } from "./metrics-service";
import { CHAT_ESTIMATE_REFRESH_MS } from "@shared/metrics";
import { isBusyStatus } from "@shared/turns";
import { sharedWorkspace, type Collaboration } from "@shared/collaboration";
import type { CleanupSettings } from "@shared/cleanup";
import { cleanupDue, stoppedPair } from "./cleanup";
import type { ProfileModels } from "./model-selection";
import { AgentAccess } from "./agent-access";
import { updateGuide } from "./guide";
import { TemplateStore, type TemplateImages } from "../container/templates";
import { type SoftwareService } from "../container/software";
import { packageList, type ContainerTemplate, type SoftwareInfo } from "@shared/templates";
import { cp, rm } from "node:fs/promises";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { MetricsQuery, PermissionTree, SessionEventPayload } from "@shared/ipc";
import type {
  AppSettings,
  ContainerConfig,
  CreateSessionInput,
  Grant,
  PiCommand,
  PolicyOverride,
  Profile,
  RuntimeKind,
  SessionMeta,
  SessionSummary,
  TaskProgress,
} from "@shared/types";
import { autoTitle } from "@shared/format";
import { mergePolicy, normalizeOverride, permissionPatch, type PermissionEdit } from "@shared/policy";
import { isPrivateLanSubnet } from "@shared/wireguard";
import { newId } from "../app/paths";
import { logger } from "../core/log";
import type { ContainerRuntime } from "../container/runtime";
import type { ImageService } from "../container/image";
import { planWireGuard } from "../container/wireguard";
import { detectLanSubnets, hostsFromBaseUrls, PROVIDER_HOSTS, resolveHosts } from "../container/network";
import type { Podman, PodmanContainer } from "../container/podman";
import type { PolicyService } from "../policy/policy-service";
import {
  annotate,
  approve,
  isApproved,
  isHostSessionApproved,
  profileScope,
  rescope,
  scopesFor,
  sessionScope,
  signHostSession,
} from "../policy/grant-approval";
import { CORE_EXTENSION_ID, type ResourceService } from "../pi/resources";
import type { PiRuntime } from "../pi/runtime";
import type { Sandbox } from "../pi/sandbox";
import { readJsonRaw } from "../core/json-store";
import { assertContainedDir, copyPrivateFile } from "../core/safe-fs";
import { modelsVersion, configuredProviders, ensureCredentials, prepareHostAgentDir, syncHostAuth } from "../pi/credentials";
import { SessionController, type ControllerHost, type EffectiveNet } from "./controller";
import { buildLaunchPlan, containerName, type LaunchPlan } from "./launch";
import { AGENT, ensureSessionDirs, groupPath, sessionPaths } from "./layout";
import { newSessionMeta, SessionStore } from "./session-store";
import { profileFits } from "./metrics";
import { trashOrExplain } from "../profiles/profile-service";
import { completeTranscript, listTranscripts, searchTranscript } from "./transcript";

const log = logger("sessions");

export interface SessionServiceDeps {
  chooseFolder?: (write: boolean) => Promise<string | undefined>;
  podman: Podman;
  sandbox: Sandbox;
  containers: ContainerRuntime;
  images: ImageService;
  templates: TemplateImages;
  software: SoftwareService;
  runtime: PiRuntime;
  resources: ResourceService;
  policy: PolicyService;
  settings: () => AppSettings;
  offlineModels: (profileDir: string) => ProfileModels;
  execPath: string;
  ownerTag: string;
  unverified?(name: string): boolean;
  emit(sessionId: string, epoch: string, seq: number, events: SessionEventPayload[]): void;
  emitTerminal(sessionId: string, viewId: string, data: string): void;
  sessionsChanged(list: SessionSummary[]): void;
  progress(p: TaskProgress): void;
  notify(kind: "finished" | "waiting" | "error" | "activity", meta: SessionMeta, message: string, visible: boolean): void;
  trash(path: string): Promise<void>;
}

const NETWORK_RANK: Record<string, number> = { lan: 0, "lan-allowlist": 1, full: 2 };

/** Await access removals; report the sessions whose old container could not be confirmed stopped. */
async function settleRevocations(ops: { c: SessionController; op: Promise<void> }[]): Promise<void> {
  const results = await Promise.allSettled(ops.map((o) => o.op));
  const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${ops[i]!.c.meta.title}: ${(r.reason as Error)?.message ?? r.reason}`] : []));
  if (failed.length) throw new Error(`The change is saved, but pico could not confirm that access was removed from:\n${failed.join("\n")}`);
}

/** True when `applied` could reach something `want` must not — i.e. access was removed. */
export function networkNarrowed(applied: EffectiveNet, want: EffectiveNet): boolean {
  if (want.mode === "full") return false; // nothing is narrower than before
  if (applied.mode === "wireguard" || want.mode === "wireguard") {
    return (
      applied.mode !== want.mode ||
      applied.wireGuardProfileId !== want.wireGuardProfileId ||
      JSON.stringify(applied.wireGuardRoutes ?? []) !== JSON.stringify(want.wireGuardRoutes ?? []) ||
      JSON.stringify(applied.wireGuardDns) !== JSON.stringify(want.wireGuardDns) ||
      applied.subnets.some((net) => !want.subnets.includes(net)) ||
      !!applied.wireGuardHostPorts?.some((port) => !want.wireGuardHostPorts?.includes(port))
    );
  }
  if (applied.mode !== "full" && applied.dns && !want.dns) return true;
  if (applied.mode !== "full" && NETWORK_RANK[want.mode]! > NETWORK_RANK[applied.mode]!) {
    // more permissive mode, but subnets may still have been removed
    return applied.subnets.some((x) => !want.subnets.includes(x));
  }
  if (applied.mode === "full") return true;
  if (applied.subnets.some((x) => !want.subnets.includes(x))) return true;
  if (applied.mode === "lan-allowlist") return want.mode === "lan" || applied.hosts.some((h) => !want.hosts.includes(h));
  return false;
}

interface ProfileCtx {
  profileId: string;
  profileDir: string;
  store: SessionStore;
}

export class SessionService {
  access?: AgentAccess;
  readonly tasks = new TaskBoard(this);
  runningControllers() {
    return this.controllers.values();
  }
  isCurrent(c: SessionController) {
    return !this.switching && !this.deleting.has(c.meta.id) && this.controllers.get(c.meta.id) === c;
  }
  saveIdle(c: SessionController, minutes: number) {
    const next = { ...c.meta, containerOverride: { ...c.meta.containerOverride, idleStopMinutes: minutes } };
    this.requireStore().save(next);
    c.meta = next;
    c.resetIdle();
    c.refreshPolicy();
    this.notifyChanged();
  }
  private profile: Profile | null = null;
  private profileDir = "";
  private store: SessionStore | null = null;
  private estimates?: { expires?: number; fits: ReturnType<typeof profileFits> };
  private controllers = new Map<string, SessionController>();
  private visible: string | null = null;
  private changeTimer: NodeJS.Timeout | null = null;
  private cleanupTimer?: NodeJS.Timeout;
  // Backups stay in memory across profile switches. Only the composer text
  // is recoverable. Other editors register presence, never file/image data.
  private drafts = new Map<string, { text: string; images?: boolean; files?: boolean; side?: boolean; edits?: boolean }>();
  setDraft(profileId: string, id: string, patch: { text?: string; images?: boolean; files?: boolean; side?: boolean; edits?: boolean }) {
    const key = profileId + ":" + id;
    const value = { text: "", ...this.drafts.get(key), ...patch };
    if (value.text || value.images || value.files || value.side || value.edits) this.drafts.set(key, value);
    else this.drafts.delete(key);
    const c = this.profile?.id === profileId ? this.controllers.get(id) : undefined;
    if (c) c.draft = value.text;
  }
  forgetDrafts(profileId: string) {
    for (const key of this.drafts.keys()) if (key.startsWith(profileId + ":")) this.drafts.delete(key);
  }

  private switching = false;
  private deleting = new Set<string>();

  constructor(private readonly d: SessionServiceDeps) {}

  // ------------------------------------------------------------------ profile scope

  /**
   * Switch the active profile. While switching, session operations are rejected so no controller
   * of the old profile can be created after teardown started.
   */
  async setProfile(profile: Profile | null, profileDir: string): Promise<void> {
    this.switching = true;
    try {
      await this.disposeAll();
      this.profile = profile;
      this.profileDir = profileDir;
      this.store = profile ? new SessionStore(profileDir) : null;
      this.estimates = undefined;
      this.access = profile ? new AgentAccess(this, this.d, profileDir, profile.id, () => this.notifyChanged()) : undefined;
      this.visible = null;
      this.recent = [];
      if (profile) {
        mkdirSync(join(profileDir, "sessions"), { recursive: true });
        // Resolve resources in the background so permission trees are populated.
        void this.d.resources.refresh(profileDir).catch((err) => log.warn("resource refresh failed", err));
      }
    } finally {
      this.switching = false;
      this.scheduleCleanup(30_000);
    }
    this.notifyChanged();
  }

  get activeProfileDir(): string {
    return this.profileDir;
  }

  get activeProfile(): Profile | null {
    return this.profile;
  }

  async shutdown(): Promise<void> {
    // A renderer opening another session during quit must not start a new worker
    // after the list of controllers to dispose has been captured.
    this.switching = true;
    clearTimeout(this.cleanupTimer);
    await this.disposeAll();
  }

  async disposeAll(): Promise<void> {
    this.metrics.close();
    const all = [...this.controllers.values()];
    const results = await Promise.allSettled(all.map((c) => c.dispose()));
    const failures: unknown[] = [];
    results.forEach((result, index) => {
      if (result.status === "rejected") failures.push(result.reason);
      else this.controllers.delete(all[index]!.meta.id);
    });
    if (failures.length) throw new AggregateError(failures, "Could not stop all sessions. Retry Stop before switching profiles.");
  }

  private unverified(meta: SessionMeta, profileId: string) {
    return meta.runtime === "container" && !!this.d.unverified?.(containerName(this.d.ownerTag, profileId, meta.id));
  }

  private stoppedSummary(m: SessionMeta, profileId: string): SessionSummary {
    const hostApproved = m.runtime !== "host" || isHostSessionApproved(m.hostApproval, sessionScope(profileId, m.id));
    return { ...m, hostApproved, status: this.unverified(m, profileId) ? "unknown" : "stopped", driver: "none" };
  }

  private requireStore(): SessionStore {
    if (!this.store) throw new Error("No active profile");
    return this.store;
  }

  list(): SessionSummary[] {
    if (!this.store) return [];
    return this.store
      .list()
      .map((m) => this.controllers.get(m.id)?.summary() ?? this.stoppedSummary(m, this.ctx().profileId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private notifyChanged(): void {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.d.sessionsChanged(this.list());
    }, 50);
  }

  controller(id: string): SessionController {
    if (this.deleting.has(id)) throw new Error("Session deletion in progress.");
    if (this.switching) throw new Error("Switching profiles — try again in a moment.");
    let c = this.controllers.get(id);
    if (c) return c;
    const meta = this.requireStore().get(id);
    if (!meta) throw new Error(`Unknown session ${id}`);
    // Each controller is bound to the profile it belongs to; later profile switches don't affect it.
    const ctx: ProfileCtx = { profileId: this.profile?.id ?? "p", profileDir: this.profileDir, store: this.requireStore() };
    c = new SessionController(
      meta,
      sessionPaths(ctx.profileDir, id),
      this.host(ctx),
      () => this.d.policy.containerEffective(ctx.profileDir, c?.meta ?? meta).idleStopMinutes,
    );
    c.draft = this.drafts.get(ctx.profileId + ":" + id)?.text ?? "";
    this.controllers.set(id, c);
    return c;
  }

  async manageContainer(entry: PodmanContainer, action: "stop" | "delete"): Promise<void> {
    const sessionId = entry.labels["pico.session"];
    const profileId = this.profile?.id;
    const tiedToSession =
      profileId &&
      entry.labels["pico.profile"] === profileId &&
      sessionId &&
      /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId) &&
      entry.name === containerName(this.d.ownerTag, profileId, sessionId);
    if (tiedToSession && this.store?.get(sessionId)?.runtime === "container") {
      await this.controller(sessionId).manageContainer(entry.name, entry.id, action);
    } else if (action === "delete") {
      await this.d.containers.remove(entry.name, entry.id);
    } else {
      await this.d.containers.stop(entry.name, entry.id);
    }
  }

  setVisible(id: string | null): void {
    this.visible = id;
    if (id) {
      this.recent = this.recent.filter((x) => x !== id);
      this.recent.push(id);
      if (this.recent.length > 3) this.recent.shift();
      for (const [key, c] of this.controllers) if (!this.recent.includes(key)) c.releaseHistory();
    }
  }
  private recent: string[] = [];

  /** One check at a time, only in the active profile. Replacing the timer also
   * invalidates a check awaiting Podman when a setting or profile changes. */
  scheduleCleanup(delay: number): void {
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = undefined;
    if (this.switching || !this.profile || !this.store) return;
    const options = this.d.settings().cleanupByProfile?.[this.profile.id];
    if (!options?.autoArchive && !options?.autoDelete) return;
    const current = () => !this.switching && this.cleanupTimer === timer;
    const timer = setTimeout(async () => {
      try {
        await this.cleanUp(options, current);
      } catch (error) {
        log.warn("Automatic cleanup skipped", error);
      } finally {
        if (current()) this.scheduleCleanup(15 * 60_000);
      }
    }, delay);
    this.cleanupTimer = timer;
    timer.unref();
  }

  private async cleanUp(options: CleanupSettings, current: () => boolean): Promise<void> {
    const { store, profileId } = this.ctx();
    const now = Date.now();
    const eligible = (id: string) => current() && id !== this.visible && !this.deleting.has(id) && !this.drafts.has(profileId + ":" + id);
    const candidates = store.list().filter((m) => eligible(m.id) && !this.unverified(m, profileId) && cleanupDue(m, options, now));
    const { ownerTag, podman, containers } = this.d;
    let rows: Map<string, PodmanContainer> | undefined;
    if (candidates.some((m) => m.runtime === "container")) {
      try {
        rows = new Map((await podman.listContainers("pico.root=" + ownerTag)).map((row) => [row.name, row]));
      } catch (error) {
        log.warn("Skipping container sessions without a Podman inventory", error);
      }
    }
    for (const { id } of candidates) {
      if (!current()) return;
      try {
        const c = this.controllers.get(id);
        if (!eligible(id) || (c && !c.canCleanUp())) continue;
        const meta = store.forCleanup(id);
        if (!meta || this.unverified(meta, profileId)) continue;
        if (c && (c.meta.runtime !== meta.runtime || !cleanupDue(c.meta, options, now))) continue;
        const due = cleanupDue(meta, options, now);
        if (!due) continue;
        const pair = meta.runtime === "container" && rows ? stoppedPair(rows, ownerTag, profileId, id) : undefined;
        if (meta.runtime === "container" && !pair) continue;
        if (due.archive) {
          // Manual Archive also stops the worker. Automatic archiving only updates the sidebar.
          const next = store.save({ ...meta, archived: true });
          if (c) c.meta = next;
          this.notifyChanged();
          log.info("Automatically archived session " + id);
        }
        const worker = pair?.worker;
        if (!due.remove || !worker) continue;
        const controller = this.controller(id);
        await controller.cleanUpStopped(async (stillStopped) => {
          const valid = () => {
            if (!eligible(id) || !stillStopped() || !cleanupDue(controller.meta, options, now)?.remove) return false;
            const latest = store.forCleanup(id);
            return !!latest && !!cleanupDue(latest, options, now)?.remove;
          };
          if (await containers.removeStopped(worker.name, worker.id, pair.helper?.id, due.cutoff, valid))
            log.info("Automatically removed stopped container " + worker.name);
        });
      } catch (error) {
        log.warn("Automatic cleanup skipped session " + id, error);
      }
    }
  }

  /** Lose only the window subscription. Session drivers and containers stay owned here. */
  detachView(): string | null {
    const id = this.visible;
    this.visible = null;
    if (id) this.controllers.get(id)?.close();
    return id;
  }

  // ------------------------------------------------------------------ host impl

  private host(ctx: ProfileCtx): ControllerHost {
    return {
      createModelService: () => new ModelService(this.d.podman),
      plan: (meta) => this.planFor(meta, ctx),
      offlineModels: () => this.d.offlineModels(ctx.profileDir),
      pico: async (c, tool, args, valid) => {
        if (!this.access || this.store !== ctx.store) throw Error("Profile closed");
        return this.access.request(c, tool, args, valid);
      },
      settled: (c, aborted) => this.access?.settled(c, aborted),
      taskFinished: (c, aborted) => this.tasks.finish(c, aborted),
      takeSteer: (c) => this.access?.inbox.takeSteer(c),
      steerDelivered: (c, deliveryId) => this.access?.inbox.finishSteer(c, deliveryId),
      stopped: (c, reason) => {
        this.tasks.finish(c, true);
        this.access?.stopped(c, reason);
      },
      prepareSoftware: (plan, user, packages, retry) => this.d.software.prepare(plan, user, packages, retry),
      ensureContainer: (plan, onLog, current) => this.d.containers.ensure(plan, onLog, current),
      syncPorts: (name, ports, strictPort) => this.d.containers.syncPorts(name, ports, strictPort),
      checkContainer: (name, id) => this.d.containers.checkOwned(name, id),
      stopContainer: (name, expectedId) => this.d.containers.stop(name, expectedId),
      unverified: (meta) => this.unverified(meta, ctx.profileId),
      hostApproved: (meta) => isHostSessionApproved(meta.hostApproval, sessionScope(ctx.profileId, meta.id)),
      removeContainer: (name, expectedId) => this.d.containers.remove(name, expectedId),
      pauseContainer: (name) => this.d.containers.pause(name),
      unpauseContainer: (name) => this.d.containers.unpause(name),
      killPiInContainer: (name) => this.d.containers.killPi(name),
      podmanBin: async () => (await this.d.podman.locate()) ?? "podman",
      writeBridgePolicy: (meta, plan) => this.writeBridgePolicy(meta, plan, ctx),
      recordInventory: (plan, report) => this.d.resources.recordReport(ctx.profileDir, report as never, plan.loadedExtensionIds, plan.map, plan.profileServers),
      saveMeta: (meta) => {
        ctx.store.save(meta);
      },
      emit: (id, epoch, seq, events) => this.d.emit(id, epoch, seq, events),
      emitTerminal: (id, viewId, data) => this.d.emitTerminal(id, viewId, data),
      summaryChanged: () => this.notifyChanged(),
      notify: (kind, meta, message) => {
        const visible = this.visible === meta.id;
        if (!visible || kind !== "finished") this.d.notify(kind, meta, message, visible);
      },
      isViewed: (id) => this.visible === id,
    };
  }

  private modelEndpointHosts(profileDir: string): string[] {
    const models = readJsonRaw<{ providers?: Record<string, { baseUrl?: string }> }>(join(profileDir, "agent", "models.json"));
    return hostsFromBaseUrls(modelEndpoints(models));
  }

  private providerHosts(profileDir: string): string[] {
    const hosts = new Set<string>();
    const agentDir = join(profileDir, "agent");
    const settings = readJsonRaw<{ defaultProvider?: string }>(join(agentDir, "settings.json"));
    // Use the host-maintained provider inventory for automatic network rules.
    for (const p of [settings?.defaultProvider, ...configuredProviders(profileDir)]) for (const h of PROVIDER_HOSTS[p ?? ""] ?? []) hosts.add(h);
    for (const h of this.modelEndpointHosts(profileDir)) hosts.add(h);
    return [...hosts];
  }

  private async planFor(meta: SessionMeta, ctx: ProfileCtx) {
    const profileDir = ctx.profileDir;
    const settings = this.d.settings();
    const agentDirHost = join(profileDir, "agent");
    const modelConfigVersion = modelsVersion(agentDirHost);
    if (meta.runtime === "container" && meta.templateInvalid) throw new Error("Invalid saved template. Choose a template in the session’s Container tab.");
    const paths = sessionPaths(profileDir, meta.id);
    // Verify existing profile/session folders before creating anything inside them.
    for (const dir of [join(profileDir, "sessions"), paths.dir, paths.pi, paths.workspace, paths.attachments, paths.state, paths.policyDir])
      if (existsSync(dir)) assertContainedDir(dir, profileDir);
    ensureSessionDirs(paths);
    const policy = this.d.policy.effective(profileDir, meta);
    ensureCredentials(profileDir);
    for (const dir of [
      join(profileDir, "agent"),
      join(profileDir, "agent", "credentials"),
      paths.pi,
      paths.workspace,
      paths.attachments,
      paths.state,
      paths.policyDir,
    ])
      assertContainedDir(dir, profileDir);
    const container = this.d.policy.containerEffective(profileDir, meta);
    const resources = await this.d.resources.forLaunch(profileDir);
    const mount = this.d.runtime.mountSpec(meta.runtime === "container" && !!meta.template);
    if (!mount) throw new Error("The pi runtime is not installed. Open Settings → pi runtime to install it.");
    let image = "";
    let helperImage = "";
    let networkBackend = "";
    let execUser: string | null = null;
    let hostAgentDir: string | undefined;
    if (meta.runtime === "container") {
      const info = await this.d.podman.info();
      if (!info.available) throw new Error(`Podman is required for container sessions: ${info.error ?? "not available"}`);
      networkBackend = await this.d.podman.networkBackend(settings.networkBackend);
      helperImage = await this.d.sandbox.ensureImage();
      image = helperImage;
      if (meta.template) {
        if (!existsSync(paths.tools)) mkdirSync(paths.tools, { mode: 0o700 });
        assertContainedDir(paths.tools, paths.dir);
        image = await this.d.templates.ensure(meta.template, networkBackend);
      }
      // Tokens a host pi refreshed must reach containers before they use the shared file.
      await syncHostAuth(profileDir).catch((err) => log.warn("could not sync host credentials", err));
      const uid = process.getuid?.() ?? 0;
      if (!info.rootless && uid !== 0) execUser = `${uid}:${process.getgid?.() ?? uid}`;
    } else if (!settings.allowHostSessions) {
      throw new Error("Host sessions (without container isolation) are disabled. Enable them in Settings → Sessions.");
    } else if (!isHostSessionApproved(meta.hostApproval, sessionScope(ctx.profileId, meta.id))) {
      throw new Error(
        "This session runs directly on your computer (no container) and was not created here. Allow it on this computer (button above the message box), or use a container session.",
      );
    } else {
      hostAgentDir = await prepareHostAgentDir(profileDir);
    }
    const { subnets: lanSubnets, hosts: allowHosts } = this.effectiveNet(profileDir, container);
    // LAN modes: names the container may need are resolved here (the container gets no DNS unless
    // the user enabled it): allowlisted hosts and the model endpoints from models.json.
    const hostEntries =
      meta.runtime === "container" && (container.network === "lan" || container.network === "lan-allowlist")
        ? await resolveHosts([...(container.network === "lan-allowlist" ? allowHosts : []), ...this.modelEndpointHosts(profileDir)])
        : [];
    if (meta.runtime === "container" && container.network === "lan-allowlist") {
      const missing = allowHosts.filter(
        (host) =>
          !["localhost", "host.containers.internal", "host.docker.internal"].includes(host.toLowerCase()) &&
          !hostEntries.some((e) => e.host === host.toLowerCase()),
      );
      if (missing.length) throw Error("Cannot resolve allowed hosts to IPv4. Check DNS or the allowlist and retry. " + missing.join(", "));
    }
    const inventory = this.d.resources.inventory(profileDir, paths.state);
    const knownExtensionTools = inventory.tools.filter((t) => t.extensionId !== CORE_EXTENSION_ID).map((t) => t.name);
    const input = {
      runtime: meta.runtime,
      mcp: selectedMcp(profileDir, meta, policy, resources),
      sessionId: meta.id,
      profileId: ctx.profileId,
      ownerTag: this.d.ownerTag,
      paths,
      agentDirHost,
      modelsVersion: modelConfigVersion,
      helperImage,
      template: meta.runtime === "container" ? meta.template : undefined,
      legacyModels: meta.legacyModels,
      endpointNames: container.allowProviderHosts ? this.providerHosts(profileDir) : this.modelEndpointHosts(profileDir),
      wireGuard:
        meta.runtime === "container" && container.network === "wireguard"
          ? await planWireGuard(profileDir, container.wireGuardProfileId, container.wireGuardDns, container.wireGuardRoutes)
          : undefined,
      hostAgentDir,
      policy,
      activeGrants: this.d.policy.activeGrants(policy, scopesFor(ctx.profileId, meta.id)),
      shared: this.store === ctx.store ? this.access?.sharedRoot(meta) : undefined,
      container,
      resources,
      piRoot: mount.hostRoot,
      piPackageRel: mount.packageRel,
      bridgeDirHost: this.d.runtime.bridgeDir(meta.runtime === "container"),
      image,
      networkBackend,
      lanSubnets,
      allowHosts,
      hostEntries,
      execUser,
      hostExecPath: this.d.execPath,
    };
    if (meta.runtime === "container") await prepareSessionFiles(paths, agentDirHost, resources, policy);
    const plan = buildLaunchPlan(input, knownExtensionTools);
    return { plan, cmdInput: input };
  }

  private writeBridgePolicy(meta: SessionMeta, plan: LaunchPlan, ctx: ProfileCtx): void {
    const profileDir = ctx.profileDir;
    const paths = sessionPaths(profileDir, meta.id);
    const policy = this.d.policy.effective(profileDir, meta);
    // A reimport gets a new identity. A removed copy's old overrides must
    // neither enable it nor block the new slash command by name.
    const installed = new Set(this.d.resources.get(profileDir).skills.map((s) => s.id));
    const removed = (id: string) => /^pico-[a-f0-9-]{36}\|/.test(id) && !installed.has(id);
    const activeSkills = Object.fromEntries(Object.entries(policy.skills).filter(([id]) => !removed(id)));
    // A live pi still has the old command registered until its next restart.
    for (const { kind, id } of plan.resourceReads) if (kind === "skills" && removed(id)) activeSkills[id] = false;
    const bp = this.d.policy.bridgePolicy(
      { ...policy, skills: activeSkills },
      {
        scopes: scopesFor(ctx.profileId, meta.id),
        container: plan.runtime === "container",
        workspaceHost: paths.workspace,
        persistentTools: !!plan.env.PICO_TOOLS_DIR,
        attachmentsHost: paths.attachments,
        agentDirHost: join(profileDir, "agent"),
        piAgentDir: plan.env.PI_CODING_AGENT_DIR!,
        policyDirHost: paths.policyDir,
        resourceReads: plan.resourceReads.filter(({ kind, id }) => (kind === "skills" ? activeSkills : policy[kind])[id] !== false).map(({ path }) => path),
      },
    );
    if (this.store === ctx.store && this.access) {
      const shared = this.access.mountedShared(meta, plan.mounts);
      if (shared) bp.paths.push({ path: AGENT.shared, mode: shared.mode });
      updateGuide(
        paths,
        meta,
        this.access.store.settings(meta.id),
        bp,
        this.d.policy.containerEffective(profileDir, meta),
        shared?.notify ? shared.mode : undefined,
      );
    }
    this.d.policy.writeBridgePolicy(paths.policyFile, bp);
  }

  // ------------------------------------------------------------------ CRUD

  async create(input: CreateSessionInput, prepare?: (paths: ReturnType<typeof sessionPaths>, id: string) => Promise<void>): Promise<SessionSummary> {
    const store = this.requireStore();
    const runtime: RuntimeKind = input.runtime ?? "container";
    if (runtime === "host" && !this.d.settings().allowHostSessions) throw new Error("Host sessions are disabled in Settings.");
    const meta = newSessionMeta(newId(), runtime, input.title);
    if (runtime === "container") meta.template = new TemplateStore(this.profileDir).get(input.templateId);
    if (input.like) {
      if (runtime !== "container") throw Error("Choose an isolated session.");
      const like = input.like,
        source = this.controller(like.id),
        ctx = this.ctx();
      const policy = this.d.policy.effective(ctx.profileDir, source.meta);
      if (like.model) meta.initialSelection = source.selectionForCopy();
      if (like.template && source.meta.template) meta.template = structuredClone(source.meta.template);
      if (like.network) {
        const { cpus, memoryMb, pidsLimit, env, idleStopMinutes, ...network } = this.d.policy.containerEffective(ctx.profileDir, source.meta);
        meta.containerOverride = structuredClone(network);
      }
      // Every folder is separately opted into, including inherited profile grants.
      const active = this.d.policy.activeGrants(policy, scopesFor(ctx.profileId, like.id));
      const grantsAdded = like.folders.map((f) => {
        const g = active.find((g) => g.id === f.id && (f.mode === "ro" || g.mode === f.mode) && g.canonical === f.hostPath);
        if (!g) throw Error("Folder access changed. Review the folders again.");
        return approve(
          { id: newId(), name: g.name, hostPath: f.hostPath, mode: f.mode, addedAt: new Date().toISOString() },
          sessionScope(ctx.profileId, meta.id),
        );
      });
      meta.policyOverride = { grantsRemoved: this.d.policy.defaults(ctx.profileDir).grants.map((g) => g.id), grantsAdded };
      if (like.tools) meta.policyOverride.tools = structuredClone(policy.tools);
      if (like.resources) {
        const { extensions, skills, prompts, workspaceMode, contextFiles } = policy;
        Object.assign(meta.policyOverride, structuredClone({ extensions, skills, prompts, workspaceMode, contextFiles }));
      }
    }
    if (runtime === "host") meta.hostApproval = signHostSession(sessionScope(this.ctx().profileId, meta.id));
    if (input.prompt) meta.title = autoTitle(input.prompt);
    if (prepare) {
      // A promotion can take time to copy a project. Publish only complete
      // sessions so the destination cannot be opened during the copy.
      const paths = sessionPaths(this.profileDir, meta.id);
      assertContainedDir(join(this.profileDir, "sessions"), this.profileDir);
      mkdirSync(paths.dir, { mode: 0o700 });
      try {
        ensureSessionDirs(paths);
        await prepare(paths, meta.id);
        if (this.store !== store) throw Error("Profile changed during session creation.");
        store.save(meta);
      } catch (error) {
        await rm(paths.dir, { recursive: true, force: true });
        throw error;
      }
    } else store.save(meta);
    const c = this.controller(meta.id);
    this.notifyChanged();
    if (input.prompt) void c.prompt(input.prompt, undefined).catch((err) => log.warn("initial prompt failed", err));
    return c.summary();
  }

  update(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }): SessionSummary {
    const c = this.controller(id);
    const next: SessionMeta = { ...c.meta };
    if (patch.title !== undefined) {
      next.title = patch.title.trim() || next.title;
      next.titleIsAuto = false;
    }
    if (patch.pinned !== undefined) next.pinned = patch.pinned;
    if (patch.archived !== undefined) {
      next.archived = patch.archived;
      if (patch.archived) next.pinned = false;
    }
    if ((c.meta.archived && !next.archived) || (c.meta.pinned && !next.pinned) || patch.title !== undefined) next.lastUsedAt = new Date().toISOString();
    c.meta = next;
    this.store?.save(next);
    if (patch.archived) void c.stopRuntime().catch((err) => log.warn("stop on archive failed", err));
    if (patch.title !== undefined && c.currentDriver === "shared") void c.rpcCall("set_session_name", { name: next.title }).catch(() => undefined);
    this.notifyChanged();
    return c.summary();
  }

  /** Move the session folder to the trash; deletes permanently only when `permanent` is set. */
  async delete(id: string, permanent = false): Promise<void> {
    const ctx = this.ctx();
    const meta = ctx.store.get(id);
    if (!meta) throw new Error("Unknown session");
    if (this.deleting.has(id)) throw new Error("Session deletion in progress.");
    this.deleting.add(id);
    try {
      const c = this.controllers.get(id);
      if (c) {
        await c.dispose();
        if (this.controllers.get(id) === c) this.controllers.delete(id);
      }
      const name = containerName(this.d.ownerTag, ctx.profileId, id);
      let stoppedId: string | undefined;
      if (meta.runtime === "container") {
        if (permanent) await this.d.containers.remove(name);
        else {
          const worker = await this.d.podman.state(name);
          if (worker.owner === this.d.ownerTag) stoppedId = worker.id;
          await this.d.containers.stop(name, stoppedId);
        }
      }
      const dir = sessionPaths(ctx.profileDir, id).dir;
      if (permanent) await rm(dir, { recursive: true, force: true });
      else await trashOrExplain(this.d.trash, dir);
      this.estimates = undefined;
      this.drafts.delete(ctx.profileId + ":" + id);
      if (this.store === ctx.store) this.access?.store.forget(id);
      if (!permanent && meta.runtime === "container")
        await this.d.containers.remove(name, stoppedId).catch((error) => {
          throw new Error("Session removed. Retry container deletion in Containers.", { cause: error });
        });
    } finally {
      this.deleting.delete(id);
      this.notifyChanged();
    }
  }

  // ------------------------------------------------------------------ fork / clone / import

  inheritedAccess(id: string): string[] {
    const { profileDir, profileId } = this.ctx();
    const meta = this.controller(id).meta;
    const active = this.d.policy.activeGrants(this.d.policy.effective(profileDir, meta), scopesFor(profileId, id));
    const details = active.map((g) => (g.mode === "rw" ? "Read and write" : "Read only") + " · " + g.hostPath);
    if (meta.runtime === "host" && isHostSessionApproved(meta.hostApproval, sessionScope(profileId, id)))
      details.unshift("Approved to run directly on this computer");
    return details;
  }

  async fork(id: string, entryId: string | undefined, position: "before" | "at"): Promise<SessionSummary> {
    const ctx = this.ctx();
    const src = this.controller(id);
    const file = src.transcriptFile();
    // Read the (container-writable) transcript once, without following symlinks.
    if (!file) throw new Error("This session has no transcript yet.");
    const { data, entries } = completeTranscript(file);
    // An unopened imported session can have no saved leaf. Derive it from
    // the same complete snapshot used to create the clone.
    const entry = entryId === undefined ? entries.at(-1) : entries.find((e) => e.id === entryId);
    if (!entry) throw new Error("Entry not found in the active transcript.");
    const leaf = position === "at" ? entry.id : entry.parentId;
    const meta = newSessionMeta(newId(), src.meta.runtime, `${src.meta.title} (fork)`);
    meta.parentId = src.meta.id;
    // A fork of an approved host session is approved too (user-initiated copy on this computer).
    if (meta.runtime === "host" && isHostSessionApproved(src.meta.hostApproval, sessionScope(ctx.profileId, src.meta.id)))
      meta.hostApproval = signHostSession(sessionScope(ctx.profileId, meta.id));
    // Approvals move with the fork (user-initiated copy).
    meta.policyOverride = this.rescopeOverride(
      structuredClone(src.meta.policyOverride),
      [sessionScope(ctx.profileId, src.meta.id)],
      sessionScope(ctx.profileId, meta.id),
    );
    meta.containerOverride = structuredClone(src.meta.containerOverride);
    if (meta.runtime === "container") {
      meta.template = src.meta.template ?? new TemplateStore(ctx.profileDir).get();
      meta.rememberedApt = src.meta.rememberedApt;
    }
    const dst = sessionPaths(ctx.profileDir, meta.id);
    assertContainedDir(join(ctx.profileDir, "sessions"), ctx.profileDir);
    mkdirSync(dst.dir, { mode: 0o700 });
    try {
      ensureSessionDirs(dst);
      if (leaf) {
        // pi's SessionManager extracts the branch — in the sandbox, on a private copy.
        const work = this.d.sandbox.tempDir("fork");
        try {
          writeFileSync(join(work, "source.jsonl"), data, { mode: 0o600, flag: "wx" });
          const { path } = await this.d.sandbox.helper<{ path: string }>(ctx.profileDir, "branch", (d) => ({ file: `${d.work}/source.jsonl`, leafId: leaf }), {
            workDir: work,
          });
          const name = basename(path ?? "");
          if (!name.endsWith(".jsonl") || name === "source.jsonl") throw new Error("pi could not create the branched transcript.");
          await copyPrivateFile(join(work, name), join(dst.pi, name));
          meta.activeTranscript = name;
        } finally {
          this.d.sandbox.cleanup(work);
        }
      }
      assertContainedDir(src.paths.workspace, ctx.profileDir);
      await cp(src.paths.workspace, dst.workspace, { recursive: true, verbatimSymlinks: true });
      if (existsSync(src.paths.attachments)) {
        assertContainedDir(src.paths.attachments, ctx.profileDir);
        await cp(src.paths.attachments, dst.attachments, { recursive: true, verbatimSymlinks: true });
      }
      ctx.store.save(meta);
    } catch (err) {
      await rm(dst.dir, { recursive: true, force: true });
      throw err;
    }
    this.notifyChanged();
    // Built from the captured profile (the active profile may have changed meanwhile).
    return this.stoppedSummary(meta, ctx.profileId);
  }

  async clone(id: string): Promise<SessionSummary> {
    const ctx = this.ctx();
    const src = this.controller(id);
    const leaf = src.currentLeaf();
    if (leaf === null) throw new Error("Nothing to clone yet.");
    const s = await this.fork(id, leaf, "at");
    const meta = ctx.store.get(s.id);
    if (!meta) return s;
    const named = { ...meta, title: `${src.meta.title} (clone)`, titleIsAuto: false };
    ctx.store.save(named);
    this.notifyChanged();
    return this.stoppedSummary(named, ctx.profileId);
  }

  async importJsonl(path: string): Promise<SessionSummary> {
    const { data, entries } = completeTranscript(path);
    const firstUser = entries.find((e) => e.message?.role === "user");
    const text = firstUser?.message?.content;
    const title = typeof text === "string" ? text : Array.isArray(text) ? text.map((b) => (b.type === "text" ? b.text : "")).join(" ") : basename(path);
    return this.create({ runtime: "container", title: autoTitle(title) }, async ({ pi }) => {
      const file = join(pi, path.endsWith(".jsonl") ? basename(path) : "import.jsonl");
      writeFileSync(file, data, { mode: 0o600 });
      // The live transcript reader waits for a complete line before publishing a record.
      if (data.at(-1) !== 10) appendFileSync(file, "\n");
    });
  }

  private queryId = 0;
  async search(query: string): Promise<{ id: string; snippet: string }[]> {
    const store = this.store,
      request = ++this.queryId;
    const current = () => store === this.store && request === this.queryId;
    const q = query.trim().toLowerCase();
    if (!q || !this.store) return [];
    const out: { id: string; snippet: string }[] = [];
    for (const m of this.store.list()) {
      if (m.title.toLowerCase().includes(q)) {
        out.push({ id: m.id, snippet: m.title });
        continue;
      }
      const p = sessionPaths(this.profileDir, m.id);
      for (const f of listTranscripts(p.pi)) {
        const hit = await searchTranscript(join(p.pi, f), q, current);
        if (!current()) return [];
        if (hit) {
          out.push({ id: m.id, snippet: hit });
          break;
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ permissions & grants

  private ctx(): ProfileCtx {
    if (!this.store || !this.profile) throw new Error("No active profile");
    return { profileId: this.profile.id, profileDir: this.profileDir, store: this.store };
  }

  reloadSkills(): void {
    this.d.resources.reloadSkills(this.ctx().profileDir);
    for (const c of this.controllers.values()) c.refreshPolicy();
  }

  /** Offer completions from the profile without loading extension code in a stopped session. */
  async commands(sessionId: string, start: boolean): Promise<PiCommand[]> {
    const c = this.controller(sessionId);
    if (start || c.currentDriver !== "none") return c.commands(start);
    const { inventory, effective } = this.permissionTree(sessionId);
    const extensions = new Set(inventory.extensions.filter((e) => effective.extensions[e.id] ?? e.enabledInPi).map((e) => e.id));
    extensions.add(CORE_EXTENSION_ID);
    const commands: PiCommand[] = [];
    for (const { name, description, extensionId } of inventory.commands) {
      if (extensions.has(extensionId)) commands.push({ name, description, source: "extension" });
    }
    const visible = c.meta.runtime === "container" ? sessionResources(this.d.resources.get(this.ctx().profileDir), effective) : inventory;
    for (const skill of visible.skills) {
      if (effective.skills[skill.id] ?? skill.enabledInPi) commands.push({ name: "skill:" + skill.name, description: skill.description, source: "skill" });
    }
    for (const prompt of visible.prompts) {
      if (prompt.name && (effective.prompts[prompt.id] ?? prompt.enabledInPi)) commands.push({ name: prompt.name, source: "prompt" });
    }
    return commands;
  }

  permissionTree(sessionId: string | null): PermissionTree {
    const { profileId, profileDir } = this.ctx();
    const defaults = this.d.policy.defaults(profileDir);
    const meta = sessionId ? this.controller(sessionId).meta : null;
    const effective = mergePolicy(defaults, meta?.policyOverride ?? null);
    return {
      inventory: this.d.resources.inventory(profileDir, meta ? sessionPaths(profileDir, meta.id).state : undefined),
      defaults: { ...defaults, grants: annotate(defaults.grants, scopesFor(profileId, null)) },
      override: meta?.policyOverride ?? null,
      effective: { ...effective, grants: annotate(effective.grants, scopesFor(profileId, sessionId)) },
    };
  }

  editPermission(sessionId: string | null, edit: PermissionEdit) {
    // Both setters persist synchronously before awaiting runtime reconciliation.
    if (sessionId) {
      const current = this.controller(sessionId).meta.policyOverride ?? {};
      return this.setOverride(sessionId, { ...current, ...permissionPatch(current, edit) });
    }
    if (edit.key === "restoreGrant" || edit.value === null) throw Error("Choose a profile default.");
    return this.setDefaults(permissionPatch(this.d.policy.defaults(this.ctx().profileDir), edit));
  }

  /** Persist a session override. */
  async setOverride(sessionId: string, override: PolicyOverride): Promise<PermissionTree> {
    const ctx = this.ctx();
    const c = this.controller(sessionId);
    const normalized = normalizeOverride(this.d.policy.defaults(ctx.profileDir), override);
    c.meta = { ...c.meta, policyOverride: normalized };
    ctx.store.save(c.meta);
    await this.afterPolicyChange(ctx, [c]);
    return this.permissionTree(sessionId);
  }

  async setDefaults(patch: Parameters<PolicyService["setDefaults"]>[1]): Promise<PermissionTree> {
    const ctx = this.ctx();
    this.d.policy.setDefaults(ctx.profileDir, patch);
    await this.afterPolicyChange(ctx, [...this.controllers.values()]);
    return this.permissionTree(null);
  }

  async mcpChanged() {
    const { profileDir } = this.ctx();
    this.access?.inbox.recheck();
    const resources = this.d.resources.get(profileDir);
    const ops = [];
    for (const c of this.controllers.values()) {
      if (c.meta.runtime !== "container") continue;
      // Invalidate plans synchronously, even while the pi driver is absent.
      if (c.currentDriver === "none") {
        c.bumpConfigVersion();
        continue;
      }
      const selected = selectedMcp(profileDir, c.meta, this.d.policy.effective(profileDir, c.meta), resources);
      if (selected) ops.push({ c, op: c.updateMcp(selected) });
    }
    await settleRevocations(ops);
  }

  async applyWorkspaceChanges(before: Collaboration, after: Collaboration) {
    const ctx = this.ctx();
    const changed: SessionController[] = [],
      reminders: SessionController[] = [];
    for (const c of this.controllers.values()) {
      const previous = sharedWorkspace(before, c.meta),
        next = sharedWorkspace(after, c.meta);
      if (previous?.id !== next?.id || previous?.mode !== next?.mode) changed.push(c);
      else if (previous?.notify !== next?.notify) reminders.push(c);
    }
    await this.afterPolicyChange(ctx, changed);
    for (const c of reminders) if (this.isCurrent(c)) c.refreshPolicy();
    // A worker left by a previous process might not have a controller yet.
    for (const g of before.groups) {
      if (!g.workspace?.enabled) continue;
      for (const [id, mode] of Object.entries(g.workspace.access)) {
        const next = sharedWorkspace(after, { id, runtime: "container" });
        if (next?.id === g.id && (mode === "ro" || next.mode === "rw")) continue;
        if (this.d.unverified?.(containerName(this.d.ownerTag, ctx.profileId, id)))
          throw Error("The change is saved, but an earlier container may still have access to /shared. Retry the container check.");
      }
    }
  }

  /**
   * Apply a policy change to running sessions. Tool rules apply instantly through the bridge.
   * Mount changes recreate the container: immediately (interrupting) when access was taken away,
   * after the current run when access was only added. Resolves once every removal is confirmed;
   * rejects (the change itself stays saved) when a session could not be confirmed stopped.
   */
  private async afterPolicyChange(ctx: ProfileCtx, ctrls: SessionController[]): Promise<void> {
    this.access?.inbox.recheck();
    const ops = ctrls.map((c) => ({ c, op: this.reconcilePolicy(ctx, c) }));
    this.notifyChanged();
    await settleRevocations(ops);
  }

  private async reconcilePolicy(ctx: ProfileCtx, c: SessionController): Promise<void> {
    // One damaged session must not prevent revocations in other group members.
    c.bumpConfigVersion();
    try {
      c.refreshPolicy();
      if (c.meta.runtime !== "container") return;
      // Compare what should be mounted with what the container was actually created with.
      const after = this.d.policy.effective(ctx.profileDir, c.meta);
      const desired = new Map<string, Pick<Grant, "hostPath" | "mode">>(
        this.d.policy.activeGrants(after, scopesFor(ctx.profileId, c.meta.id)).map((g) => [`${AGENT.grants}/${g.name}`, g]),
      );
      const shared = this.access && sharedWorkspace(this.access.store.data, c.meta);
      if (shared) desired.set(AGENT.shared, { hostPath: groupPath(ctx.profileDir, shared.id), mode: shared.mode });
      const applied = c.appliedMounts();
      let narrowed = false;
      let changed = false;
      if (applied) {
        for (const m of applied) {
          if (m.agent === AGENT.shared || m.agent.startsWith(`${AGENT.grants}/`)) {
            const want = desired.get(m.agent);
            if (!want || want.hostPath !== m.host || (m.mode === "rw" && want.mode === "ro")) narrowed = true;
            else if (want.mode !== m.mode) changed = true;
          } else if (m.agent === AGENT.workspace && m.mode !== after.workspaceMode) {
            if (m.mode === "rw") narrowed = true;
            else changed = true;
          }
        }
        for (const agent of desired.keys()) if (!applied.some((m) => m.agent === agent)) changed = true;
      }
      // No container applied yet: the next start plans from the current policy anyway.
      const current = c.currentDriver !== "none" && c.launchPlan();
      if (current) {
        const resources = this.d.resources.get(ctx.profileDir);
        if (current.resourceKey && current.resourceKey !== resourceKey(resources, after)) changed = true;
        if (current.mcpKey && current.mcpKey !== mcpKey(selectedMcp(ctx.profileDir, c.meta, after, resources))) changed = true;
      }
      if (!narrowed && !changed) return;
      c.markConfigChanged();
      return c.applyRuntimeChanges(narrowed);
    } catch (error) {
      // If the policy cannot be written, do not leave a worker using old access.
      if (c.appliedMounts()) await c.stopRuntime();
      throw error;
    }
  }

  private uniqueGrantName(existing: Grant[], hostPath: string): string {
    const base = (basename(hostPath) || "root").replace(/[^A-Za-z0-9._-]/g, "_");
    let name = base;
    let i = 2;
    while (existing.some((g) => g.name === name)) name = `${base}-${i++}`;
    return name;
  }

  async addGrant(sessionId: string | null, hostPath: string, mode: "ro" | "rw"): Promise<PermissionTree> {
    if (!isAbsolute(hostPath) || !existsSync(hostPath)) throw new Error("Choose an existing file or folder.");
    const ctx = this.ctx();
    const scope = sessionId ? sessionScope(ctx.profileId, sessionId) : profileScope(ctx.profileId);
    const make = (existing: Grant[]): Grant =>
      approve({ id: newId(), hostPath, mode, name: this.uniqueGrantName(existing, hostPath), addedAt: new Date().toISOString() }, scope);
    if (sessionId) {
      const c = this.controller(sessionId);
      const eff = this.d.policy.effective(ctx.profileDir, c.meta);
      const o = c.meta.policyOverride;
      return await this.setOverride(sessionId, { ...o, grantsAdded: [...(o.grantsAdded ?? []), make(eff.grants)] });
    }
    const defaults = this.d.policy.defaults(ctx.profileDir);
    return this.setDefaults({ grants: [...defaults.grants, make(defaults.grants)] });
  }

  /** Change a grant's mode and/or (re-)approve it on this machine. */
  async updateGrant(sessionId: string | null, grantId: string, patch: { mode?: "ro" | "rw"; reapprove?: boolean }): Promise<PermissionTree> {
    const ctx = this.ctx();
    const scopes = scopesFor(ctx.profileId, sessionId);
    const apply = (g: Grant, scope: string): Grant => {
      const next = { ...g, mode: patch.mode ?? g.mode };
      // Changing the mode of an approved grant keeps it approved; foreign grants need an explicit approval.
      return isApproved(g, scopes) || patch.reapprove ? approve(next, scope) : next;
    };
    if (sessionId) {
      const scope = sessionScope(ctx.profileId, sessionId);
      const c = this.controller(sessionId);
      const o = c.meta.policyOverride;
      const added = o.grantsAdded ?? [];
      if (added.some((g) => g.id === grantId))
        return this.setOverride(sessionId, { ...o, grantsAdded: added.map((g) => (g.id === grantId ? apply(g, scope) : g)) });
      const def = this.d.policy.effective(ctx.profileDir, c.meta).grants.find((g) => g.id === grantId);
      if (!def) throw new Error("Unknown grant");
      const next = apply(def, scope);
      if (!next.approval || !next.scope || !next.canonical) throw new Error("Approve the folder on this computer first.");
      return this.setOverride(sessionId, {
        ...o,
        grantModes: { ...(o.grantModes ?? {}), [grantId]: { mode: next.mode, approval: next.approval, scope: next.scope, canonical: next.canonical } },
      });
    }
    const defaults = this.d.policy.defaults(ctx.profileDir);
    return this.setDefaults({ grants: defaults.grants.map((g) => (g.id === grantId ? apply(g, profileScope(ctx.profileId)) : g)) });
  }

  async removeGrant(sessionId: string | null, grantId: string): Promise<PermissionTree> {
    const ctx = this.ctx();
    if (sessionId) {
      const c = this.controller(sessionId);
      const o = c.meta.policyOverride;
      const isDefault = this.d.policy.defaults(ctx.profileDir).grants.some((g) => g.id === grantId);
      return this.setOverride(sessionId, {
        ...o,
        grantsAdded: (o.grantsAdded ?? []).filter((g) => g.id !== grantId),
        grantsRemoved: isDefault ? [...new Set([...(o.grantsRemoved ?? []), grantId])] : o.grantsRemoved,
        grantModes: Object.fromEntries(Object.entries(o.grantModes ?? {}).filter(([id]) => id !== grantId)),
      });
    }
    const defaults = this.d.policy.defaults(ctx.profileDir);
    return this.setDefaults({ grants: defaults.grants.filter((g) => g.id !== grantId) });
  }

  /** Grants of a copied profile/session are re-approved for their new scope (user-initiated copy). */
  rescopeOverride(o: PolicyOverride, from: string[], to: string): PolicyOverride {
    return {
      ...o,
      grantsAdded: o.grantsAdded?.map((g) => rescope(g, from, to)),
      grantModes: o.grantModes
        ? Object.fromEntries(
            Object.entries(o.grantModes).map(([id, m]) => {
              const g = rescope({ id, hostPath: m.canonical, name: id, addedAt: "", ...m }, from, to);
              return [id, { mode: g.mode, approval: g.approval ?? "", scope: g.scope ?? "", canonical: g.canonical ?? "" }];
            }),
          )
        : undefined,
    };
  }

  /** Allow a host session that was not created on this computer (explicit user decision). */
  approveHostSession(id: string): SessionSummary {
    const ctx = this.ctx();
    const c = this.controller(id);
    if (c.meta.runtime !== "host") throw new Error("Only host sessions need this approval.");
    c.meta = { ...c.meta, hostApproval: signHostSession(sessionScope(ctx.profileId, id)) };
    ctx.store.save(c.meta);
    this.notifyChanged();
    return c.summary();
  }

  /** After duplicating a profile folder: move approvals to the new profile id. */
  rescopeCopiedProfile(dir: string, oldId: string, newId_: string): void {
    const defaults = this.d.policy.defaults(dir);
    this.d.policy.setDefaults(dir, { grants: defaults.grants.map((g) => rescope(g, [profileScope(oldId)], profileScope(newId_))) });
    const store = new SessionStore(dir);
    for (const m of store.list()) {
      const hostOk = m.runtime === "host" && isHostSessionApproved(m.hostApproval, sessionScope(oldId, m.id));
      store.save({
        ...m,
        policyOverride: this.rescopeOverride(m.policyOverride, [sessionScope(oldId, m.id)], sessionScope(newId_, m.id)),
        hostApproval: hostOk ? signHostSession(sessionScope(newId_, m.id)) : undefined,
      });
    }
  }

  private worker(id: string) {
    const c = this.controller(id);
    if (c.meta.runtime !== "container") throw new Error("Software management requires a container session.");
    return c;
  }

  async buildTemplate(t: ContainerTemplate) {
    await this.d.sandbox.ensureImage();
    await this.d.templates.ensure(t, await this.d.podman.networkBackend(this.d.settings().networkBackend), true);
  }

  async selectTemplate(id: string, templateId: string, version: number) {
    const c = this.worker(id);
    const t = new TemplateStore(this.profileDir).get(templateId);
    if (t.version !== version) throw new Error("This template has changed. Reopen the Container tab.");
    // Keep the existing worker and its recipe if a build is missing or fails.
    await this.buildTemplate(t);
    if (this.controllers.get(id) !== c || this.switching || this.deleting.has(id)) throw new Error("The session is no longer active.");
    await c.selectTemplate(t);
  }

  async softwareInfo(id: string): Promise<SoftwareInfo> {
    const c = this.worker(id);
    const w = c.toolWorker();
    if (!w) return { running: false, apt: [], pip: [], npm: [], missing: [] };
    return this.d.software.list(w, c.meta.rememberedApt ?? []);
  }

  async rememberApt(id: string, packages: string[]) {
    const c = this.worker(id);
    const next = packageList("apt", packages);
    const previous = c.meta.rememberedApt ?? [];
    const newlySelected = next.filter((n) => !previous.includes(n));
    if (newlySelected.length) {
      const current = await this.softwareInfo(id);
      if (newlySelected.some((n) => !current.apt.includes(n))) throw new Error("The installed packages changed. Refresh the list.");
    }
    if (this.controllers.get(id) !== c || this.switching || this.deleting.has(id)) throw new Error("The session is no longer active.");
    c.rememberApt(next);
  }
  async clearToolCache(id: string) {
    const c = this.worker(id);
    const w = c.toolWorker();
    if (!w || isBusyStatus(c.status)) throw new Error("Wait for the session to be idle.");
    await this.d.software.clearCache(w);
  }

  async setContainerOverride(sessionId: string, override: Partial<ContainerConfig>): Promise<ContainerConfig> {
    const ctx = this.ctx();
    const c = this.controller(sessionId);
    c.meta = { ...c.meta, containerOverride: override };
    ctx.store.save(c.meta);
    this.notifyChanged();
    if (c.meta.runtime === "container") await settleRevocations(this.reconcileContainer(ctx, c));
    return this.d.policy.containerEffective(ctx.profileDir, c.meta);
  }

  /** Subnets/hosts a container config resolves to (the same computation as at launch). */
  private effectiveNet(profileDir: string, container: ContainerConfig): EffectiveNet {
    const subnets = container.lanSubnets.length ? container.lanSubnets : detectLanSubnets();
    if (container.network === "wireguard") {
      return {
        mode: container.network,
        wireGuardProfileId: container.wireGuardProfileId,
        wireGuardRoutes: container.wireGuardRoutes,
        wireGuardDns: container.wireGuardDns,
        wireGuardHostPorts: container.wireGuardHostPorts,
        subnets: container.wireGuardLan ? [...new Set(subnets.filter(isPrivateLanSubnet))] : [],
        hosts: [],
        dns: false,
      };
    }
    return {
      mode: container.network,
      subnets,
      hosts: [...container.allowedHosts, ...(container.allowProviderHosts ? this.providerHosts(profileDir) : [])],
      dns: container.lanDns,
    };
  }

  /** Apply a changed container config: restrictions immediately (returned to await), everything else when idle. */
  private reconcileContainer(ctx: ProfileCtx, c: SessionController): { c: SessionController; op: Promise<void> }[] {
    const applied = c.appliedContainer();
    const appliedNet = c.appliedNet();
    if (!applied || !appliedNet) {
      c.bumpConfigVersion();
      return [];
    }
    const want = this.d.policy.containerEffective(ctx.profileDir, c.meta);
    const wantNet = this.effectiveNet(ctx.profileDir, want);
    // Compare resolved rules too: equal preferences can still resolve differently (providers, LAN).
    const sameNet = JSON.stringify(wantNet) === JSON.stringify(appliedNet);
    if (JSON.stringify(want) === JSON.stringify(applied) && sameNet) {
      c.bumpConfigVersion();
      return [];
    }
    c.markConfigChanged();
    return [{ c, op: c.applyRuntimeChanges(networkNarrowed(appliedNet, wantNet)) }];
  }

  /** Restart every running pi (e.g. after a credential change); busy sessions restart after their run. */
  restartRunning(modelsOnly = false): void {
    for (const c of this.controllers.values()) {
      if (c.currentDriver === "none" || (modelsOnly && !c.needsModelsRestart())) continue;
      c.markConfigChanged();
      void c.applyRuntimeChanges(false).catch((err) => log.warn("restart failed", err));
    }
  }

  /**
   * Recreate running containers whose effective config changed: restrictions now (awaited; rejects
   * when a container could not be confirmed stopped), everything else when idle.
   */
  async applyContainerConfigToRunning(): Promise<void> {
    const ctx = this.ctx();
    const ops = [...this.controllers.values()].filter((c) => c.meta.runtime === "container").flatMap((c) => this.reconcileContainer(ctx, c));
    await settleRevocations(ops);
  }

  /** Share the background scan across chat switches, including while it is in flight. */
  async chatEstimates() {
    const store = this.store;
    if (!store || this.switching) return [];
    const current = () => store === this.store && !this.switching;
    if (!this.estimates || (this.estimates.expires !== undefined && performance.now() >= this.estimates.expires)) {
      this.estimates = { fits: profileFits(store, current) };
    }
    const request = this.estimates;
    try {
      const fits = await request.fits;
      request.expires ??= performance.now() + CHAT_ESTIMATE_REFRESH_MS;
      return current() && request === this.estimates ? fits : [];
    } catch (error) {
      if (request === this.estimates) this.estimates = undefined;
      throw error;
    }
  }

  private readonly metrics = new MetricsService();
  metricsReport(query: MetricsQuery) {
    if (this.switching || !this.store) throw Error("Profile unavailable.");
    return this.metrics.query(this.profileDir, query);
  }
}
