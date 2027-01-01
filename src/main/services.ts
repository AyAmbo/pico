// Composition root: wires all main-process services together.
import { app, BrowserWindow, dialog, Notification, powerMonitor, powerSaveBlocker, shell } from "electron";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { isInside } from "./core/safe-fs";
import type { IPty } from "node-pty";
import type { AppState, CommandResult, ContainerInfo, GroupFileScope, IpcEventChannel, IpcEvents } from "@shared/ipc";
import type { AppSettings, ContainerConfig, FileRoot, ManagedContainer, PodmanStatus, Profile, SessionMeta, TaskProgress } from "@shared/types";
import { type AppDirs, type DataRoot } from "./app/paths";
import { SettingsStore } from "./app/settings";
import { onBattery, TurnPower } from "./app/power";
import { logger } from "./core/log";
import { ImageService } from "./container/image";
import { detectLanSubnets } from "./container/network";
import { Podman } from "./container/podman";
import { ContainerOverview, managementTargets } from "./container/overview";
import { TemplateImages } from "./container/templates";
import { SoftwareService } from "./container/software";
import { ContainerRecovery } from "./container/recovery";
import { ContainerRuntime } from "./container/runtime";
import { FileService } from "./files/file-service";
import { PackageService } from "./pi/packages";
import { ProviderService } from "./pi/providers";
import { ResourceService } from "./pi/resources";
import { Sandbox } from "./pi/sandbox";
import { ensureCredentials, setConfiguredProvider, updateCredentials } from "./pi/credentials";
import { scopesFor } from "./policy/grant-approval";
import { assertContainedDir, copyDescriptorAtomic, copyPrivateFile, openNoFollow, readNoFollow } from "./core/safe-fs";
import { PiRuntime } from "./pi/runtime";
import { PiUpdater } from "./pi/updater";
import { PolicyService } from "./policy/policy-service";
import { ProfileService } from "./profiles/profile-service";
import { containerName, networkName } from "./sessions/launch";
import { Stashes } from "./sessions/stashes";
import { groupRoot, sessionPaths } from "./sessions/layout";
import { SessionStore } from "./sessions/session-store";
import { SideChats } from "./sessions/side-chat";
import { SessionService } from "./sessions/session-service";

const log = logger("services");

export class Services {
  private readonly accelerationAtLaunch: boolean;
  private readonly power: TurnPower;
  readonly podman = new Podman();
  readonly images: ImageService;
  readonly containers: ContainerRuntime;
  private readonly recovery: ContainerRecovery;
  readonly templates: TemplateImages;
  private readonly containerOverview = new ContainerOverview(this.podman);
  readonly runtime: PiRuntime;
  readonly updater: PiUpdater;
  readonly resources: ResourceService;
  readonly sandbox: Sandbox;
  /** Profile activation is serialized: overlapping switches complete in order. */
  private profileOps: Promise<unknown> = Promise.resolve();
  readonly policy = new PolicyService();
  readonly profiles: ProfileService;
  readonly sessions: SessionService;
  readonly side: SideChats;
  readonly files = new FileService();
  readonly packages: PackageService;
  readonly providers: ProviderService;
  /** Labels this installation's containers so another portable copy is never touched. */
  readonly ownerTag: string;
  private podmanCache: PodmanStatus | null = null;
  private starting = true;
  private closing = false;
  private loginPty: IPty | null = null;
  window: BrowserWindow | null = null;
  /** Re-applies the interface size to the window (set once the window exists). */
  applyZoom: (() => void) | null = null;

  constructor(
    readonly root: DataRoot,
    readonly dirs: AppDirs,
    readonly resourcesDir: string,
    readonly settings: SettingsStore,
    private readonly gpuDisabledByFlag: boolean,
  ) {
    this.accelerationAtLaunch = settings.get().hardwareAcceleration && !gpuDisabledByFlag;
    this.ownerTag = createHash("sha256").update(root.dir).digest("hex").slice(0, 12);
    this.images = new ImageService(this.podman, join(resourcesDir, "container"));
    this.templates = new TemplateImages(this.podman, this.images, dirs.tmp, (p) => this.send("task:progress", p));
    this.containers = new ContainerRuntime(
      this.podman,
      this.ownerTag,
      resourcesDir,
      (name, status) => {
        const session = Array.from(this.sessions.runningControllers()).find((c) => c.launchPlan()?.containerName === name);
        this.toast(
          status.warning || status.source === "fallback" ? "warning" : "info",
          status.warning ? "Check WireGuard DNS" : status.source === "fallback" ? "Switched to backup DNS" : "Primary DNS restored",
          status.warning ?? status.active.join(", "),
          session?.meta.id,
        );
      },
      async (name, reason) => {
        const session = this.sessions
          .list()
          .find((s) => this.sessions.activeProfile && containerName(this.ownerTag, this.sessions.activeProfile.id, s.id) === name);
        const result = await dialog.showMessageBox({
          type: "warning",
          buttons: ["Keep container", "Replace container"],
          defaultId: 0,
          cancelId: 0,
          message: "Replace the container for " + (session?.title ?? name) + "?",
          detail:
            reason +
            " Replacement permanently removes manually installed programs and files outside persistent folders. The workspace and linked folders stay intact. Choose Keep to copy your work first.",
        });
        return result.response === 1;
      },
    );
    this.recovery = new ContainerRecovery(this.ownerTag, this.podman, this.containers);
    this.runtime = new PiRuntime({
      runtimeDir: dirs.runtime,
      binDir: dirs.runtimeBin,
      resourcesDir,
      execPath: process.execPath,
      customPiPath: () => this.settings.get().customPiPath,
    });
    this.sandbox = new Sandbox(
      this.podman,
      this.images,
      this.runtime,
      resourcesDir,
      () => this.settings.get().allowHostSessions,
      () => this.podman.networkBackend(this.settings.get().networkBackend),
      (p) => {
        this.send("task:progress", p);
        if (p.id === "image-build" && p.state === "done" && this.podmanCache && !this.podmanCache.imageReady) {
          this.podmanCache.imageReady = true;
          void this.broadcastState();
        }
      },
      dirs.tmp,
    );
    this.updater = new PiUpdater(
      this.runtime,
      this.podman,
      () => this.sandbox.ensureImage(),
      () => this.settings.get().networkBackend,
    );
    this.resources = new ResourceService(this.sandbox);
    this.profiles = new ProfileService(dirs.profiles, (profiles) => this.onProfilesChanged(profiles));
    this.packages = new PackageService(this.sandbox, this.resources);
    this.providers = new ProviderService(this.sandbox, () => this.runtime.packageDir());
    this.sessions = new SessionService({
      podman: this.podman,
      sandbox: this.sandbox,
      ownerTag: this.ownerTag,
      unverified: (name) => this.recovery.unknown(name),
      containers: this.containers,
      templates: this.templates,
      offlineModels: (dir) => this.providers.offline(dir),
      software: new SoftwareService(this.podman, this.ownerTag),
      images: this.images,
      runtime: this.runtime,
      resources: this.resources,
      policy: this.policy,
      settings: () => this.settings.get(),
      execPath: process.execPath,
      emit: (sessionId, epoch, seq, events) => this.send("session:event", { sessionId, epoch, seq, events }),
      emitTerminal: (sessionId, viewId, data) => this.send("terminal:data", { sessionId, viewId, data }),
      sessionsChanged: (list) => {
        this.updatePower();
        this.send("sessions:changed", list);
      },
      progress: (p) => this.send("task:progress", p),
      notify: (kind, meta, message, visible) => this.notify(kind, meta, message, visible),
      chooseFolder: async (write) => {
        const r = await dialog.showOpenDialog({ title: "Grant " + (write ? "read and write" : "read-only") + " access", properties: ["openDirectory"] });
        return r.canceled ? undefined : r.filePaths[0];
      },
      trash: this.trash,
    });
    this.side = new SideChats(this.sessions, this.podman, this.ownerTag, (id) => this.fileRoots(id));
    this.power = new TurnPower(
      powerSaveBlocker,
      () => onBattery(() => powerMonitor.isOnBatteryPower()),
      () => {
        for (const controller of this.sessions.runningControllers()) controller.afterWake();
        this.refreshWindow();
      },
      () => this.toast("warning", "Could not update sleep prevention", "Check your desktop power settings."),
    );
  }

  // ------------------------------------------------------------------ lifecycle

  async init(): Promise<void> {
    powerMonitor.on("suspend", this.power.suspend);
    powerMonitor.on("resume", this.power.resume);
    for (const p of this.profiles.list()) {
      try {
        ensureCredentials(this.profiles.dir(p));
      } catch (err) {
        log.warn(`credentials layout for ${p.name}`, err);
      }
    }
    // Enumerate this installation's containers directly. A slow podman info
    // must not delay the window or skip cleanup. Keep launches behind init().
    const cleanup = this.recovery.check();
    void this.podmanStatus(false)
      .then(() => {
        if (!this.starting && !this.closing) return this.broadcastState();
      })
      .catch((err) => log.warn("Podman status failed", err));
    this.runtime.writeShims();
    await this.updater.cleanInterrupted().catch((err) => log.warn("Could not clean interrupted pi update", err));
    try {
      await this.runtime.seedIfNeeded();
    } catch (err) {
      log.error("seeding pi failed", err);
    }
    await cleanup;
    if (this.closing) return;
    let profiles = this.profiles.list();
    if (!profiles.length) {
      this.profiles.create("Default");
      profiles = this.profiles.list();
    }
    const s = this.settings.get();
    const active = profiles.find((p) => p.id === s.activeProfileId) ?? profiles[0] ?? null;
    if (active && active.id !== s.activeProfileId) this.settings.update({ activeProfileId: active.id });
    await this.sessions.setProfile(active, active ? this.profiles.dir(active) : "");
    this.profiles.watch();
    this.starting = false;
  }

  async refreshPodman(): Promise<PodmanStatus> {
    const [status] = await Promise.all([this.podmanStatus(true), this.recovery.check()]);
    this.send("sessions:changed", this.sessions.list());
    await this.broadcastState();
    return status;
  }

  private updatePower() {
    this.power.update(
      [...this.sessions.runningControllers()].some((c) => c.hasActiveWork),
      this.settings.get().keepAwake,
    );
  }

  refreshWindow() {
    const win = this.window;
    if (!win || win.isDestroyed() || win.webContents.isCrashed()) return;
    for (const controller of this.sessions.runningControllers()) controller.refreshView();
    win.webContents.invalidate();
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    powerMonitor.off("suspend", this.power.suspend);
    powerMonitor.off("resume", this.power.resume);
    this.power.dispose();
    this.containers.dispose();
    this.loginPty?.kill();
    this.profiles.dispose();
    await Promise.all([this.sessions.shutdown(), this.updater.shutdown().catch((err) => log.warn("Stopping pi update failed", err))]);
  }

  send<E extends IpcEventChannel>(channel: E, payload: IpcEvents[E]): void {
    const w = this.window;
    if (!w || w.isDestroyed() || w.webContents.isDestroyed() || w.webContents.isCrashed()) return;
    try {
      w.webContents.send(channel, payload);
    } catch (error) {
      // The render frame can disappear between the check and send. A fresh
      // window takes a new snapshot, so a failed delivery must not tear down pi.
      log.warn(`Could not deliver ${channel} to the window`, (error as Error).name);
    }
  }

  trash = async (path: string): Promise<void> => {
    await shell.trashItem(path);
  };

  // ------------------------------------------------------------------ app state

  activeProfile(): Profile | null {
    const id = this.settings.get().activeProfileId;
    return (id && this.profiles.get(id)) || null;
  }

  async appState(): Promise<AppState> {
    return {
      info: {
        version: app.getVersion(),
        dataDir: this.root.dir,
        dataDirWritable: this.root.writable,
        portable: this.root.portable,
        platform: `${process.platform}-${process.arch}`,
        accelerationAtLaunch: this.accelerationAtLaunch,
        gpuDisabledByFlag: this.gpuDisabledByFlag,
      },
      settings: this.settings.get(),
      profiles: this.profiles.list(),
      unavailableProfiles: this.profiles.unavailable,
      activeProfile: this.activeProfile(),
      unverifiedContainers: this.recovery.warning,
      podman: this.podmanCache ?? { checking: true, available: false, imageReady: false },
      runtime: this.runtime.info(),
    };
  }

  async broadcastState(): Promise<void> {
    this.send("app:state", await this.appState());
  }

  readonly stashes = new Stashes();
  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const allowed: (keyof AppSettings)[] = [
      "theme",
      "appearance",
      "bindings",
      "delivery",
      "persistStashes",
      "hardwareAcceleration",
      "lightShade",
      "darkShade",
      "uiScale",
      "chatFontSize",
      "sidebarCollapsed",
      "sidebarWidth",
      "archivedExpanded",
      "sessionStartup",
      "allowHostSessions",
      "notifyOnFinish",
      "keepAwake",
      "chatDisplay",
      "networkBackend",
      "customPiPath",
    ];
    const clean: Partial<AppSettings> = {};
    for (const k of allowed) if (k in patch) (clean as Record<string, unknown>)[k] = patch[k];
    if (patch.cleanupByProfile) {
      const id = this.activeProfile()?.id;
      if (!id || !Object.hasOwn(patch.cleanupByProfile, id)) throw Error("Profile changed. Reopen Sessions settings.");
      clean.cleanupByProfile = { ...this.settings.get().cleanupByProfile, [id]: patch.cleanupByProfile[id]! };
    }
    if (typeof clean.persistStashes === "boolean" && clean.persistStashes !== this.settings.get().persistStashes) {
      for (const profile of this.profiles.list()) {
        const dir = this.profiles.dir(profile);
        this.stashes.setPersistent(
          dir,
          new SessionStore(dir).list().map((s) => s.id),
          clean.persistStashes,
        );
      }
    }
    const next = this.settings.update(clean);
    if (clean.cleanupByProfile) this.sessions.scheduleCleanup(0);
    if ("keepAwake" in clean) this.updatePower();
    if ("uiScale" in clean) this.applyZoom?.();
    void this.broadcastState();
    return next;
  }

  private onProfilesChanged(profiles: Profile[]): void {
    // Creating the first profile in init() also triggers this callback.
    if (this.starting || this.closing) return;
    const active = this.settings.get().activeProfileId;
    if (active && !profiles.some((p) => p.id === active)) {
      // The active profile folder was moved out of pico-data — fall back to another one
      // (through the same serialized path as a user-initiated switch).
      const next = profiles[0] ?? null;
      this.toast("warning", "Active profile unavailable", "Open Profiles to check missing or unreadable folders.");
      if (next) void this.activateProfile(next.id).catch((err) => log.warn("fallback profile failed", err));
      else {
        void this.queueProfileChange(async () => {
          await this.sessions.setProfile(null, "");
          this.settings.update({ activeProfileId: null });
          await this.broadcastState();
        }).catch((err) => log.warn("could not detach missing profile", err));
      }
      return;
    }
    // Same profile, renamed folder: rebind the session service to the new location.
    const cur = active ? profiles.find((p) => p.id === active) : undefined;
    if (cur && this.profiles.dir(cur) !== this.sessions.activeProfileDir) {
      void this.activateProfile(cur.id).catch((err) => log.warn("rebinding renamed profile failed", err));
      return;
    }
    void this.broadcastState();
  }

  private queueProfileChange<T>(change: () => Promise<T>): Promise<T> {
    const run = this.profileOps.then(change);
    this.profileOps = run.catch(() => undefined);
    return run;
  }

  activateProfile(id: string): Promise<AppState> {
    return this.queueProfileChange(() => this.activateProfileNow(id));
  }

  private async activateProfileNow(id: string): Promise<AppState> {
    const profile = this.profiles.require(id);
    const dir = this.profiles.dir(profile);
    ensureCredentials(dir);
    await this.sessions.setProfile(profile, dir);
    this.settings.update({ activeProfileId: profile.id });
    const state = await this.appState();
    this.send("app:state", state);
    return state;
  }

  duplicateProfile(id: string): Profile {
    const src = this.profiles.require(id);
    const copy = this.profiles.duplicate(id);
    // The copy is a new trust domain: move approvals of folder grants to it (user-initiated).
    this.sessions.rescopeCopiedProfile(this.profiles.dir(copy), src.id, copy.id);
    return copy;
  }

  deleteProfile(id: string, permanent = false): Promise<void> {
    // Prevent a concurrent profile switch from starting a worker after the inventory check.
    return this.queueProfileChange(async () => {
      if (this.profiles.list().length <= 1) throw new Error("You need at least one profile.");
      const wasActive = this.settings.get().activeProfileId === id;
      if (wasActive) {
        const other = this.profiles.list().find((p) => p.id !== id);
        if (other) await this.activateProfileNow(other.id);
      }
      const store = new SessionStore(this.profiles.dir(this.profiles.require(id)));
      let targets: ReturnType<typeof managementTargets> = [];
      if (store.list().some((m) => m.runtime === "container") || (await this.podman.locate())) {
        const ctrs = await this.podman.listContainers(["pico.profile=" + id, "pico.root=" + this.ownerTag]);
        targets = managementTargets(ctrs);
        for (const c of targets) await this.containers.stop(c.name, c.id);
      }
      await this.profiles.delete(id, this.trash, permanent);
      this.sessions.forgetDrafts(id);
      const cleanupByProfile = { ...this.settings.get().cleanupByProfile };
      if (Object.hasOwn(cleanupByProfile, id)) {
        delete cleanupByProfile[id];
        this.settings.update({ cleanupByProfile });
        await this.broadcastState();
      }
      const results = await Promise.allSettled(targets.map((c) => this.containers.remove(c.name, c.id)));
      if (results.some((r) => r.status === "rejected")) throw new Error("Profile removed. Retry remaining deletions in Containers.");
    });
  }

  // ------------------------------------------------------------------ podman / image

  async podmanStatus(force: boolean): Promise<PodmanStatus> {
    const info = await this.podman.info(force);
    let imageReady = false;
    let networkBackend: PodmanStatus["networkBackend"];
    if (info.available) {
      imageReady = await this.images.ready();
      networkBackend = await this.podman.networkBackend(this.settings.get().networkBackend);
    }
    this.podmanCache = { ...info, imageReady, imageTag: this.images.tag(), networkBackend };
    return this.podmanCache;
  }

  async buildImage(): Promise<CommandResult> {
    const net = await this.podman.networkBackend(this.settings.get().networkBackend);
    const result = await this.runTask("image-build", "Building the pico container image", async (logLine) => {
      const r = await this.images.build(net, logLine);
      return { ok: r.ok, message: r.ok ? "Image ready" : r.log.slice(-1500) };
    });
    await this.podmanStatus(true);
    void this.broadcastState();
    return result;
  }

  detectLan(): string[] {
    return detectLanSubnets();
  }

  async setContainerDefaults(patch: Partial<ContainerConfig>): Promise<ContainerConfig> {
    const next = this.policy.setContainerDefaults(this.sessions.activeProfileDir, patch);
    await this.sessions.applyContainerConfigToRunning();
    return next;
  }

  async listContainers(): Promise<ManagedContainer[]> {
    const all = (await this.podman.listContainers(`pico.root=${this.ownerTag}`)).filter((row) => row.labels["pico.root"] === this.ownerTag);
    const rows = managementTargets(all);
    const helpers = new Map(
      all
        .filter((c) => c.labels["pico.network-for"] && c.name === networkName(c.labels["pico.network-for"]))
        .map((c) => [c.labels["pico.network-for"], c.state]),
    );
    const [stats, networks] = await Promise.all([
      this.podman.statsFor(rows.filter((row) => row.state === "running").map((row) => row.id)),
      this.containerOverview.networks(rows),
    ]);
    const profiles = new Map(this.profiles.list().map((profile) => [profile.id, profile]));
    const stores = new Map<string, SessionStore>();
    return rows.map((row) => {
      const profile = profiles.get(row.labels["pico.profile"] ?? "");
      const sessionId = row.labels["pico.session"];
      let session: SessionMeta | null = null;
      if (profile && sessionId && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId) && row.name === containerName(this.ownerTag, profile.id, sessionId)) {
        const store = stores.get(profile.id) ?? new SessionStore(this.profiles.dir(profile));
        stores.set(profile.id, store);
        session = store.get(sessionId);
      }
      const { id, name, state, image, startedAt, createdAt, publishedPorts } = row;
      const forwards = session?.portForwards ?? [];
      return {
        id,
        name,
        state,
        helperState: helpers.get(name),
        image,
        startedAt,
        createdAt,
        publishedPorts,
        profile: profile ? { id: profile.id, name: profile.name } : null,
        session: session ? { id: session.id, title: session.title } : null,
        usage: stats.get(id),
        ...networks.get(id),
        portForwards:
          state === "running" || state === "paused" ? this.containers.portStatuses(name, forwards) : forwards.map((port) => ({ ...port, boundPort: null })),
      };
    });
  }

  async manageContainer(id: string, action: "stop" | "delete"): Promise<void> {
    const rows = managementTargets(await this.podman.listContainers(`pico.root=${this.ownerTag}`));
    const row = rows.find((entry) => entry.id === id && entry.labels["pico.root"] === this.ownerTag);
    if (!row) throw new Error("This container is no longer available. Refresh the list to see current containers.");
    await this.sessions.manageContainer(row, action);
  }

  async containerInfo(sessionId: string): Promise<ContainerInfo> {
    const c = this.sessions.controller(sessionId);
    const profile = this.activeProfile();
    const name = containerName(this.ownerTag, profile?.id ?? "p", sessionId);
    const effectiveConfig = this.policy.containerEffective(this.sessions.activeProfileDir, c.meta);
    const appliedNetwork = c.appliedContainer()?.network ?? null;
    const pending = !!c.meta.pendingMountChange;
    if (c.meta.runtime !== "container")
      return { name: "(host)", state: "missing", mounts: [], network: "host", effectiveConfig, appliedNetwork: null, pending: false, portForwards: [] };
    const st = await this.podman.state(name);
    const [stats, mounts] =
      st.state === "running"
        ? await Promise.all([this.podman.stats(name), this.podman.inspectMounts(name)])
        : [undefined, await this.podman.inspectMounts(name)];
    const running = st.owner === this.ownerTag && (st.state === "running" || st.state === "paused");
    const portForwards = running ? this.containers.portStatuses(name, c.meta.portForwards) : c.meta.portForwards.map((port) => ({ ...port, boundPort: null }));
    return {
      name,
      dnsStatus: running ? this.containers.dnsStatus(name) : undefined,
      state: st.state,
      image: st.image,
      stats,
      mounts,
      network: effectiveConfig.network,
      effectiveConfig,
      appliedNetwork,
      pending,
      portForwards,
    };
  }

  // ------------------------------------------------------------------ tasks & notices

  async runTask<T extends CommandResult>(id: string, title: string, fn: (log: (line: string) => void) => Promise<T>): Promise<T> {
    const base: TaskProgress = { id, title, state: "running" };
    let tail = "";
    this.send("task:progress", base);
    try {
      const r = await fn((line) => {
        tail = (tail + line).slice(-6000);
        this.send("task:progress", { ...base, log: tail });
      });
      this.send("task:progress", { ...base, state: r.ok ? "done" : "error", message: r.message?.slice(-600), log: tail });
      return r;
    } catch (err) {
      const message = (err as Error).message;
      this.send("task:progress", { ...base, state: "error", message, log: tail });
      return { ok: false, message } as T;
    }
  }

  toast(kind: "info" | "success" | "warning" | "error", title: string, message?: string, sessionId?: string): void {
    this.send("toast", { id: `${Date.now()}-${Math.random()}`, kind, title, message, sessionId });
  }

  private notify(kind: "finished" | "waiting" | "error" | "activity", meta: SessionMeta, message: string, visible = false): void {
    const focused = this.window?.isFocused() ?? false;
    if (kind === "activity" || (kind !== "finished" && !(visible && focused)))
      this.toast(kind === "error" ? "error" : kind === "activity" ? "info" : "warning", meta.title, kind === "waiting" ? "Needs your input" : message, meta.id);
    if (!focused && this.settings.get().notifyOnFinish && Notification.isSupported()) {
      const title =
        kind === "activity" ? meta.title : kind === "finished" ? `✓ ${meta.title}` : kind === "waiting" ? `⏸ ${meta.title} needs input` : `⚠ ${meta.title}`;
      const n = new Notification({
        title,
        body: kind === "waiting" ? message.replace(/^pico:approval .*/, "Tool approval requested") : message,
        silent: kind === "finished",
      });
      n.on("click", () => {
        this.window?.show();
        this.window?.focus();
        this.send("menu:command", { command: `open-session:${meta.id}` });
      });
      n.show();
    }
  }

  // ------------------------------------------------------------------ files

  fileRoots(sessionId: string | GroupFileScope, meta?: SessionMeta): FileRoot[] {
    if (typeof sessionId !== "string") {
      // The user can browse the group's own folder even with no active members.
      const data = this.sessions.access?.store.data;
      if (!data || data.profileId !== sessionId.profileId || !data.groups.find((g) => g.id === sessionId.groupId)?.workspace)
        throw Error("Shared workspace no longer available.");
      return [groupRoot(this.sessions.activeProfileDir, sessionId.groupId, "rw")];
    }
    meta ??= this.sessions.controller(sessionId).meta;
    const policy = this.policy.effective(this.sessions.activeProfileDir, meta);
    const pid = this.activeProfile()?.id ?? "";
    const ws = sessionPaths(this.sessions.activeProfileDir, sessionId).workspace;
    if (existsSync(ws)) assertContainedDir(ws, this.sessions.activeProfileDir);
    const roots = this.files.roots(policy, ws, meta.runtime === "container", scopesFor(pid, sessionId));
    const shared = this.sessions.access?.sharedRoot(meta);
    if (shared) roots.splice(1, 0, shared);
    return roots;
  }

  dataDirReal(): string {
    return realpathSync(this.root.dir);
  }

  /** Files copied into a workspace must be real, absolute paths outside pico's own data. */
  validateUploadSource(path: string): string {
    if (!isAbsolute(path) || !existsSync(path)) throw new Error(`Not an existing file: ${path}`);
    const real = realpathSync(path);
    // Neither inside pico's data folder nor a folder that contains it (credentials of all profiles).
    if (isInside(real, this.root.dir) || isInside(realpathSync(this.root.dir), real))
      throw new Error("pico's own data folder (or a folder containing it) cannot be copied into a session.");
    return real;
  }

  async saveFileAs(root: FileRoot, rel: string, draft?: string): Promise<string> {
    // Take a verified descriptor first; the dialog can stay open for a long time.
    // An unsaved draft can still be exported if the original was deleted.
    const src = draft === undefined ? await this.files.openForCopy(root, rel) : undefined;
    try {
      const win = this.window;
      const opts = { defaultPath: join(app.getPath("downloads"), src?.name ?? basename(rel)) };
      const r = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts));
      if (r.canceled || !r.filePath) return "";
      await copyDescriptorAtomic(src?.fd ?? { text: draft! }, r.filePath, draft !== undefined);
      return r.filePath;
    } finally {
      src?.close();
    }
  }

  async fileRoot(sessionId: string | GroupFileScope, rootId: string): Promise<FileRoot> {
    const root = this.fileRoots(sessionId).find((r) => r.id === rootId);
    if (!root) throw new Error("Unknown or inactive file root");
    if (!existsSync(root.hostPath)) mkdirSync(root.hostPath, { recursive: true });
    return root;
  }

  // ------------------------------------------------------------------ export

  async exportSession(sessionId: string, kind: "html" | "jsonl"): Promise<string> {
    const profileDir = this.sessions.activeProfileDir;
    const c = this.sessions.controller(sessionId);
    const file = c.transcriptFile();
    const fd = file ? openNoFollow(file) : null;
    if (fd === null) throw new Error("Nothing to export yet");
    try {
      const safe = c.meta.title.replace(/[^\w.-]+/g, "_").slice(0, 60) || "session";
      const win = this.window;
      const opts = { defaultPath: join(app.getPath("downloads"), `${safe}.${kind}`), filters: [{ name: kind.toUpperCase(), extensions: [kind] }] };
      const r = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts));
      if (r.canceled || !r.filePath) return "";
      if (kind === "jsonl") {
        await copyDescriptorAtomic(fd, r.filePath, true);
        return r.filePath;
      }
      // HTML export is done by pi (which loads profile extensions) — in the sandbox.
      const work = this.sandbox.tempDir("export");
      try {
        await copyDescriptorAtomic(fd, join(work, "session.jsonl"), true);
        const res = await this.sandbox.pi(profileDir, ["--export", "/pico/work/session.jsonl", "/pico/work/session.html"], {
          workDir: work,
          timeoutMs: 120_000,
        });
        if (res.code !== 0) throw new Error(`Export failed: ${(res.stderr || res.stdout).slice(-400)}`);
        await copyPrivateFile(join(work, "session.html"), r.filePath);
      } finally {
        this.sandbox.cleanup(work);
      }
      return r.filePath;
    } finally {
      closeSync(fd);
    }
  }

  // ------------------------------------------------------------------ pi runtime

  async updateRuntime(version?: string): Promise<CommandResult> {
    const target = version ?? (await this.runtime.latestVersion(true));
    if (!target) return { ok: false, message: "Could not determine the latest pi version (offline?)." };
    if (this.updater.busy) return { ok: false, message: "A pi update is already running." };
    const r = await this.runTask("pi-update", `Installing pi ${target}`, async (logLine) => {
      await this.updater.install(target, logLine);
      return {
        ok: true,
        message:
          this.runtime.info().source === "custom"
            ? `Installed pi ${target}. Your custom pi path still takes precedence.`
            : `pi ${target} is active. Running sessions keep their version until restarted.`,
      };
    });
    void this.broadcastState();
    return r;
  }

  // ------------------------------------------------------------------ provider login terminal

  /**
   * Provider sign-in runs pi on the host (browser OAuth), but against a fresh, empty agent dir:
   * the profile's credentials are session-writable and may contain shell-backed values, so the
   * host process never reads them. The new credential is merged into the profile afterwards.
   */
  async startLoginTerminal(provider: string): Promise<CommandResult> {
    const profileDir = this.sessions.activeProfileDir;
    ensureCredentials(profileDir);
    const cli = this.runtime.cliPath();
    if (!cli) return { ok: false, message: "pi runtime missing" };
    this.loginPty?.kill();
    const tmpAgent = this.sandbox.tempDir("login");
    writeFileSync(join(tmpAgent, "auth.json"), "{}\n", { mode: 0o600 });
    const pty = await import("node-pty");
    const term = pty.spawn(process.execPath, [cli, "auth", "login", provider], {
      name: "xterm-256color",
      cols: 100,
      rows: 24,
      cwd: tmpAgent,
      env: this.runtime.nodeEnv({ PI_CODING_AGENT_DIR: tmpAgent, TERM: "xterm-256color", PI_SKIP_VERSION_CHECK: "1" }) as Record<string, string>,
    });
    this.loginPty = term;
    term.onData((d) => this.send("login:data", { data: d }));
    term.onExit(({ exitCode }) => {
      if (this.loginPty === term) this.loginPty = null;
      let error: string | undefined;
      let merged = false;
      try {
        const text = readNoFollow(join(tmpAgent, "auth.json"), { maxBytes: 1024 * 1024 })?.data.toString("utf8") ?? "{}";
        const got = JSON.parse(text) as Record<string, unknown>;
        if (exitCode === 0 && got && typeof got === "object" && Object.keys(got).length) {
          void updateCredentials(profileDir, (cur) => ({ ...cur, ...got }))
            .then(() => {
              for (const k of Object.keys(got)) setConfiguredProvider(profileDir, k, true);
              this.sessions.restartRunning();
              this.send("login:exit", { code: exitCode });
            })
            .catch((err: Error) => this.send("login:exit", { code: 1, error: `Signed in, but saving the credentials failed: ${err.message}` }));
          merged = true;
        }
      } catch (err) {
        log.warn("could not merge login credentials", err);
        error = `Signed in, but saving the credentials failed: ${(err as Error).message}`;
      } finally {
        this.sandbox.cleanup(tmpAgent);
      }
      if (!merged) this.send("login:exit", { code: error ? 1 : exitCode, error });
    });
    return { ok: true };
  }

  loginWrite(data: string): void {
    this.loginPty?.write(data);
  }

  loginResize(cols: number, rows: number): void {
    try {
      this.loginPty?.resize(Math.max(20, cols | 0), Math.max(5, rows | 0));
    } catch {
      /* closed */
    }
  }

  loginClose(): void {
    this.loginPty?.kill();
    this.loginPty = null;
  }
}
