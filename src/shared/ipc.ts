// Single source of truth for renderer <-> main communication.
import type { HistoryBatch } from "./history-transfer";
import type { RemovedSkill, SkillAction, SkillReview } from "./skills";
import type { CompactionSettings, CompactionSnapshot } from "./compaction";
import type { CatalogModel, ModelDraft, ModelSnapshot, ProbeRequest, ProbeResult } from "./model-config";
import type { LinearFit } from "./metrics";
import type { TemplateDraft, ContainerTemplate, TemplateCatalog, SoftwareInfo } from "./templates";
import type { McpServer, McpStatus, McpChange } from "./mcp";
import type {
  AppSettings,
  ChatImageContent,
  ContainerConfig,
  ContainerState,
  ContainerUsage,
  ManagedContainer,
  PortForwardStatus,
  CreateSessionInput,
  ExtensionUiRequest,
  ExtensionUiResponse,
  FileNode,
  FileRoot,
  ImageContent,
  Inventory,
  LiveState,
  MetricRecord,
  PackageInfo,
  PiCommand,
  PiMessage,
  ModelAccess,
  TaskRequest,
  TaskReport,
  PiModel,
  PodmanStatus,
  Policy,
  PolicyOverride,
  Profile,
  SessionSummary,
  TaskProgress,
  Toast,
} from "./types";

export interface AppInfo {
  version: string;
  dataDir: string;
  dataDirWritable: boolean;
  portable: boolean;
  platform: string;
  accelerationAtLaunch: boolean;
  gpuDisabledByFlag: boolean;
}

export interface RuntimeInfo {
  activeVersion: string | null;
  installedVersions: string[];
  latestVersion?: string | null;
  source: "managed" | "custom" | "missing";
  piPath: string | null;
}

export interface AppState {
  info: AppInfo;
  settings: AppSettings;
  profiles: Profile[];
  unavailableProfiles?: string[];
  activeProfile: Profile | null;
  /** Empty list means the entire startup inventory is unknown. */
  unverifiedContainers?: string[];
  podman: PodmanStatus;
  runtime: RuntimeInfo;
}

export interface SessionSnapshot {
  historyToken?: string;
  reusedHistory?: boolean;
  summary: SessionSummary;
  draft?: string;
  entries: HistoryBatch;
  /** Transcript files in the session (newest first) */
  transcripts: string[];
  live: LiveState;
  /** Streaming state (assistant message currently being generated, running tools) */
  stream: StreamState | null;
  /** Messages already finished live but not yet read back from the transcript */
  pending: PiMessage[];
  pendingUi: ExtensionUiRequest[];
  metrics: MetricRecord[];
  epoch: string;
  seq: number;
}

export interface StreamState {
  /** Stable Pi timestamp shared by the partial, pending and saved message. */
  messageTs?: number;
  /** Partial assistant content blocks */
  content: StreamBlock[];
  startedAt: number;
  firstTokenAt: number | null;
  thinkingAt?: number;
  lastActivity?: number;
  runningTools: { activeStart?: number; id: string; name: string; args: unknown; partial?: string; startedAt?: number; updatedAt?: number }[];
}

/** Input still being generated. The tool has not run or requested approval yet. */
export interface ToolDraft {
  path?: string;
  preview?: string;
  received: number;
}

export type StreamBlock =
  { type: "text"; text: string } | { type: "thinking"; thinking: string } | { type: "toolCall"; id: string; name: string; argsText: string; draft?: ToolDraft };

export type SessionEventPayload =
  | { kind: "entries"; entries: HistoryBatch; reset: boolean; historyToken?: string }
  | { kind: "stream"; stream: StreamState | null; pending: PiMessage[] }
  | { kind: "live"; live: Partial<LiveState> }
  | { kind: "ui"; request: ExtensionUiRequest }
  | { kind: "uiClosed"; requestId: string }
  | { kind: "notice"; level: "info" | "warning" | "error"; message: string }
  | { kind: "bash"; requestId: string; delta: string; done?: { exitCode: number | null; cancelled: boolean } }
  | { kind: "metric"; record: MetricRecord }
  | { kind: "metricsReset" }
  | { kind: "transcripts"; transcripts: string[]; active: string | null }
  | { kind: "sideProgress"; progress: import("./collaboration").SideProgress }
  | { kind: "sideOpen"; text: string }
  | { kind: "editorText"; text: string };

export interface SessionEvent {
  sessionId: string;
  /** Identifies the controller instance; a new epoch means "resnapshot". */
  epoch: string;
  seq: number;
  events: SessionEventPayload[];
}

export interface PromptInput {
  sessionId: string;
  text: string;
  images?: ChatImageContent[];
  /** When the agent is busy: steer (default) or follow-up */
  delivery?: "steer" | "followUp";
}

export interface PermissionTree {
  inventory: Inventory;
  defaults: Policy;
  override: PolicyOverride | null;
  effective: Policy;
}

export interface MetricsQuery {
  provider?: string;
  sinceMs?: number;
}

export interface CommandResult {
  ok: boolean;
  message?: string;
}

/** request channel -> [payload, result] */
export type GroupFileScope = { profileId: string; groupId: string };
export type FileScope = { sessionId: string } | GroupFileScope;

export interface IpcRequests {
  "pico:get": [void, import("./collaboration").CollaborationSnapshot];
  "pico:delivery": [{ profileId: string; sessionId: string; deliveryId: string; change: import("./collaboration").DeliveryChange }, void];
  "pico:change": [{ profileId: string; change: import("./collaboration").PicoChange }, import("./collaboration").CollaborationSnapshot];
  "pico:reminder": [{ sessionId: string | null; profileId: string }, string];
  "pico:preview": [{ sessionId: string | null; profileId: string }, string];
  "side:activity": [{ sessionId: string; sample?: boolean }, import("./collaboration").Activity];
  "side:chat": [{ sessionId: string; profileId: string; action: import("./collaboration").SideAction }, import("./collaboration").SideResult];
  "app:state": [void, AppState];
  "app:uiReady": [void, { profileId: string | null; sessionId: string | null } | null];
  "app:recoverWindow": [void, void];
  "app:setSettings": [Partial<AppSettings>, AppSettings];
  "app:openExternal": [{ url: string }, void];
  "app:answerExternalLink": [{ id: string; open: boolean }, void];
  "app:revealPath": [{ path: string }, void];
  "app:pickDirectory": [{ title?: string }, string | null];
  "app:pickFiles": [{ title?: string }, string[]];
  "app:refreshPodman": [void, PodmanStatus];
  "app:buildImage": [void, CommandResult];

  "profiles:create": [{ name: string; color?: string }, Profile];
  "profiles:rename": [{ id: string; name: string; color?: string }, Profile];
  "profiles:duplicate": [{ id: string }, Profile];
  "profiles:delete": [{ id: string; permanent?: boolean }, void];
  "profiles:activate": [{ id: string }, AppState];
  "profiles:import": [{ path: string }, Profile];
  "profiles:reveal": [{ id: string }, void];
  "profiles:compaction": [{ profileId: string }, CompactionSnapshot];
  "profiles:setCompaction": [{ profileId: string; settings: CompactionSettings }, { deferred: number }];

  "sessions:list": [void, SessionSummary[]];
  "tasks:list": [{ sessionId: string }, TaskReport[]];
  "tasks:start": [TaskRequest, TaskReport];
  "sessions:create": [CreateSessionInput, SessionSummary];
  "sessions:search": [{ query: string }, { id: string; snippet: string }[]];
  "sessions:import": [{ path: string }, SessionSummary];

  "session:open": [{ sessionId: string; historyToken?: string }, SessionSnapshot];
  "session:draft": [
    { sessionId: string; profileId: string } & ({ text: string; images?: boolean } | { area: "files" | "side" | "edits"; dirty: boolean }),
    void,
  ];
  "session:image": [{ sessionId: string; ref: string }, ImageContent];
  "session:close": [{ sessionId: string }, void];
  "session:update": [{ sessionId: string; patch: { title?: string; pinned?: boolean; archived?: boolean } }, SessionSummary];
  "session:delete": [{ sessionId: string; permanent?: boolean }, void];
  "session:start": [{ sessionId: string }, void];
  "session:recoverBranch": [{ sessionId: string }, CommandResult];
  "session:releaseHold": [{ sessionId: string }, void];
  "session:stop": [{ sessionId: string }, void];
  "session:prompt": [PromptInput, { disposition: string }];
  "session:abort": [{ sessionId: string; wakeId?: string }, { restored: string[] }];
  "session:pause": [{ sessionId: string }, void];
  "session:resume": [{ sessionId: string }, void];
  "session:bash": [{ sessionId: string; command: string; excludeFromContext: boolean; requestId: string }, { exitCode: number | null; output: string }];
  "session:uiResponse": [{ sessionId: string; requestId: string; response: ExtensionUiResponse }, void];
  "session:mcp": [{ sessionId: string }, string[]];
  "mcp:list": [{ profileId: string }, McpServer[]];
  "mcp:change": [{ profileId: string; action: McpChange }, McpServer[]];
  "mcp:export": [{ profileId: string; id: string }, boolean];
  "mcp:status": [{ profileId: string; sessionId: string; reconnect?: string }, McpStatus | null];
  "session:instructions": [{ sessionId: string; draft: { basePrompt: string; instructions: string } }, { text?: string; last?: string; layers?: string[] }];
  "session:modelAccess": [{ sessionId: string; access: ModelAccess }, void];
  "session:models": [{ sessionId: string; approvedOnly?: boolean }, PiModel[]];
  "session:setModel": [{ sessionId: string; provider: string; modelId: string }, void];
  "session:cycleModel": [{ sessionId: string }, void];
  "session:setThinking": [{ sessionId: string; level: string }, void];
  "session:cycleThinking": [{ sessionId: string }, void];
  "session:commands": [{ sessionId: string; /** start pi if it is not running (default false) */ start?: boolean }, PiCommand[]];
  "session:compact": [{ sessionId: string; instructions?: string }, CommandResult];
  "session:setAutoCompaction": [{ sessionId: string; enabled: boolean }, void];
  "session:branch": [{ sessionId: string; entryId: string }, { editorText: string | null }];
  "session:trim": [{ sessionId: string; entryId: string }, void];
  "session:fork": [{ sessionId: string; entryId: string; position: "before" | "at" }, SessionSummary | null];
  "session:clone": [{ sessionId: string }, SessionSummary | null];
  "session:exportHtml": [{ sessionId: string }, string];
  "session:exportJsonl": [{ sessionId: string }, string];
  "session:reload": [{ sessionId: string }, CommandResult];
  "session:stats": [{ sessionId: string }, Partial<LiveState>];
  "session:switchTranscript": [{ sessionId: string; transcript: string }, void];
  "session:queueItem": [{ sessionId: string; key: string; previous: string; text: string | null }, void];
  "session:stashes": [{ profileId: string; sessionId: string; items?: string[] }, string[]];
  "session:clearQueue": [{ sessionId: string }, { restored: string[] }];
  "session:terminalCommand": [{ sessionId: string; text: string }, CommandResult];
  "session:restartRuntime": [{ sessionId: string }, CommandResult];
  "session:approveHost": [{ sessionId: string }, SessionSummary];
  "session:applyMounts": [{ sessionId: string; interrupt: boolean }, CommandResult];
  "session:setPortForward": [{ sessionId: string; containerPort: number; hostPort?: number | null }, void];
  "containers:list": [void, ManagedContainer[]];
  "containers:manage": [{ containerId: string; action: "stop" | "delete" }, void];
  "session:containerInfo": [{ sessionId: string }, ContainerInfo];

  "terminal:input": [{ sessionId: string; viewId: string; data: string }, void];
  "terminal:visible": [{ sessionId: string; viewId: string; visible: boolean }, void];
  "sessions:restartRunning": [void, void];
  "terminal:resize": [{ sessionId: string; viewId: string; cols: number; rows: number }, void];

  "files:roots": [FileScope, FileRoot[]];
  "files:references": [FileScope & { profileId: string; paths: string[] }, (Omit<import("./review").FileTarget, "line"> | null)[]];
  "files:list": [FileScope & { rootId: string; rel: string }, FileNode[]];
  "files:edit": [FileScope & { rootId: string; rel: string; previous: string; text: string }, void];
  "files:checkout": [
    FileScope & { rootId: string },
    { git: { branch: string; changed: string[]; checked: number; partial: boolean } | null; writers: string[] },
  ];
  "files:read": [FileScope & { rootId: string; rel: string }, { text: string | null; size: number; binary: boolean; truncated: boolean; image?: string }];
  "files:upload": [FileScope & { rootId: string; rel: string; sources: string[] }, CommandResult & { names?: string[] }];
  "files:delete": [FileScope & { rootId: string; rel: string }, CommandResult];
  "files:mkdir": [FileScope & { rootId: string; rel: string }, CommandResult];
  "files:reveal": [FileScope & { rootId: string; rel: string }, void];
  "files:saveAs": [FileScope & { rootId: string; rel: string; draft?: string }, string];
  "files:complete": [{ sessionId: string; prefix: string }, string[]];

  "grants:add": [{ sessionId: string | null; hostPath: string; mode: "ro" | "rw" }, PermissionTree];
  "grants:update": [{ sessionId: string | null; grantId: string; mode?: "ro" | "rw"; reapprove?: boolean }, PermissionTree];
  "grants:remove": [{ sessionId: string | null; grantId: string }, PermissionTree];

  "skills:pick": [{ profileId: string; folder: boolean }, SkillReview | null];
  "skills:removed": [{ profileId: string }, RemovedSkill[]];
  "skills:export": [{ profileId: string; ids: string[] }, boolean];
  "skills:read": [{ profileId: string; name: string }, { id: string; name: string; text: string; group: string }];
  "skills:change": [{ profileId: string; sessionId: string | null; action: SkillAction }, PermissionTree & { undoGroup?: string; removedKeys?: string[] }];
  "skills:discard": [void, void];
  "policy:get": [{ sessionId: string | null }, PermissionTree];
  "policy:edit": [{ sessionId: string | null; edit: import("./policy").PermissionEdit }, PermissionTree];
  "policy:setDefault": [{ patch: Partial<Policy> }, PermissionTree];
  "policy:setOverride": [{ sessionId: string; override: PolicyOverride }, PermissionTree];
  "policy:rescan": [void, Inventory];

  "templates:list": [void, TemplateCatalog];
  "templates:save": [{ draft: TemplateDraft; change?: { id: string; version: number } }, ContainerTemplate];
  "templates:default": [{ id: string }, void];
  "templates:delete": [{ id: string }, void];
  "templates:import": [{ path: string }, TemplateDraft];
  "theme:export": [{ pair: import("./appearance").ThemePair }, boolean];
  "templates:export": [{ id: string }, boolean];
  "templates:build": [{ id: string; version: number } | { sessionId: string }, CommandResult];
  "session:template": [{ sessionId: string; id: string; version: number }, CommandResult];
  "session:software": [{ sessionId: string }, SoftwareInfo];
  "session:rememberApt": [{ sessionId: string; packages: string[] }, CommandResult];
  "session:restoreApt": [{ sessionId: string }, CommandResult];
  "session:clearToolCache": [{ sessionId: string }, CommandResult];
  "container:getDefaults": [void, ContainerConfig];
  "container:setDefaults": [{ patch: Partial<ContainerConfig> }, ContainerConfig];
  "container:setOverride": [{ sessionId: string; override: Partial<ContainerConfig> }, ContainerConfig];
  "container:testWireGuard": [{ sessionId: string }, import("./wireguard").ConnectionReport];
  "container:listWireGuard": [void, import("./types").WireGuardProfile[]];
  "container:importWireGuard": [{ path: string }, import("./types").WireGuardProfile];
  "container:detectLan": [void, string[]];

  "packages:list": [{ checkUpdates?: boolean }, PackageInfo[]];
  "packages:install": [{ source: string }, CommandResult];
  "packages:update": [{ source?: string }, CommandResult];
  "packages:remove": [{ source: string }, CommandResult];
  "packages:readme": [{ source: string }, string | null];

  "runtime:check": [void, RuntimeInfo];
  "runtime:update": [{ version?: string }, CommandResult];
  "runtime:activate": [{ version: string }, RuntimeInfo];
  "runtime:changelog": [void, string];

  "providers:list": [void, ProviderInfo[]];
  "providers:setApiKey": [{ profileId: string; provider: string; apiKey: string | null }, ProviderInfo[]];
  "providers:loginTerminal": [{ profileId: string; provider: string }, CommandResult];
  "providers:models": [void, PiModel[]];
  "providers:inventory": [{ profileId: string }, { providers: ProviderInfo[]; available: PiModel[] | null; catalog: CatalogModel[] }];
  "providers:config": [{ profileId: string }, ModelSnapshot];
  "providers:backup": [{ profileId: string }, ModelDraft];
  "providers:validate": [{ profileId: string; text: string }, void];
  "providers:save": [{ profileId: string; revision: string; restart: boolean; reformat: boolean } & ModelDraft, ModelSnapshot];
  "providers:probe": [ProbeRequest, ProbeResult];

  "metrics:estimates": [void, [string, LinearFit][]];
  "metrics:query": [MetricsQuery, import("./metrics-report").MetricsReport];

  "login:write": [{ data: string }, void];
  "login:resize": [{ cols: number; rows: number }, void];
  "login:close": [void, void];
}

export interface ContainerInfo {
  name: string;
  state: ContainerState;
  image?: string;
  stats?: ContainerUsage;
  mounts: { source: string; destination: string; mode: string }[];
  network: string;
  effectiveConfig: ContainerConfig;
  portForwards: PortForwardStatus[];
  /** Network mode of the running container (null when none is applied yet) */
  appliedNetwork: string | null;
  dnsStatus?: import("./wireguard").DnsStatus;
  /** Desired config not yet applied */
  pending: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  hasStoredKey: boolean;
  authKind: "api_key" | "oauth" | "none";
  envVar?: string;
  modelCount: number;
}

/** event channel -> payload */
export interface IpcEvents {
  "app:state": AppState;
  "app:externalLink": { id: string; url: string };
  "sessions:changed": SessionSummary[];
  "session:event": SessionEvent;
  "terminal:data": { sessionId: string; viewId: string; data: string };
  "login:data": { data: string };
  "login:exit": { code: number | null; error?: string };
  "task:progress": TaskProgress;
  toast: Toast;
  "menu:command": { command: string };
}

export type IpcRequestChannel = keyof IpcRequests;
export type IpcEventChannel = keyof IpcEvents;
export type IpcPayload<C extends IpcRequestChannel> = IpcRequests[C][0];
export type IpcResult<C extends IpcRequestChannel> = IpcRequests[C][1];

/** Runtime allowlist (kept in sync with IpcRequests by the type below). */
export const IPC_REQUEST_CHANNELS = [
  "pico:get",
  "pico:delivery",
  "pico:change",
  "pico:reminder",
  "pico:preview",
  "side:activity",
  "side:chat",
  "app:state",
  "app:uiReady",
  "app:recoverWindow",
  "app:setSettings",
  "app:openExternal",
  "app:answerExternalLink",
  "app:revealPath",
  "app:pickDirectory",
  "app:pickFiles",
  "app:refreshPodman",
  "app:buildImage",
  "profiles:create",
  "profiles:rename",
  "profiles:duplicate",
  "profiles:delete",
  "profiles:activate",
  "profiles:import",
  "profiles:reveal",
  "profiles:compaction",
  "profiles:setCompaction",
  "sessions:list",
  "tasks:list",
  "tasks:start",
  "sessions:create",
  "sessions:search",
  "sessions:import",
  "session:open",
  "session:draft",
  "session:image",
  "session:close",
  "session:update",
  "session:delete",
  "session:start",
  "session:recoverBranch",
  "session:releaseHold",
  "session:stop",
  "session:prompt",
  "session:abort",
  "session:pause",
  "session:resume",
  "session:bash",
  "session:uiResponse",
  "session:mcp",
  "mcp:list",
  "mcp:change",
  "mcp:export",
  "mcp:status",
  "session:instructions",
  "session:modelAccess",
  "session:models",
  "session:setModel",
  "session:cycleModel",
  "session:setThinking",
  "session:cycleThinking",
  "session:commands",
  "session:compact",
  "session:setAutoCompaction",
  "session:branch",
  "session:trim",
  "session:fork",
  "session:clone",
  "session:exportHtml",
  "session:exportJsonl",
  "session:reload",
  "session:stats",
  "session:switchTranscript",
  "session:clearQueue",
  "session:queueItem",
  "session:stashes",
  "session:terminalCommand",
  "session:restartRuntime",
  "session:approveHost",
  "session:applyMounts",
  "session:setPortForward",
  "containers:list",
  "containers:manage",
  "session:containerInfo",
  "terminal:input",
  "terminal:visible",
  "sessions:restartRunning",
  "terminal:resize",
  "files:roots",
  "files:references",
  "files:list",
  "files:read",
  "files:edit",
  "files:checkout",
  "files:upload",
  "files:delete",
  "files:mkdir",
  "files:reveal",
  "files:saveAs",
  "files:complete",
  "grants:add",
  "grants:update",
  "grants:remove",
  "skills:pick",
  "skills:read",
  "skills:export",
  "skills:removed",
  "skills:change",
  "skills:discard",
  "policy:get",
  "policy:edit",
  "policy:setDefault",
  "policy:setOverride",
  "policy:rescan",
  "templates:list",
  "templates:save",
  "templates:default",
  "templates:delete",
  "templates:import",
  "theme:export",
  "templates:export",
  "templates:build",
  "session:template",
  "session:software",
  "session:rememberApt",
  "session:restoreApt",
  "session:clearToolCache",
  "container:getDefaults",
  "container:setDefaults",
  "container:setOverride",
  "container:detectLan",
  "container:testWireGuard",
  "container:listWireGuard",
  "container:importWireGuard",
  "packages:list",
  "packages:install",
  "packages:update",
  "packages:remove",
  "packages:readme",
  "runtime:check",
  "runtime:update",
  "runtime:activate",
  "runtime:changelog",
  "providers:list",
  "providers:setApiKey",
  "providers:loginTerminal",
  "providers:models",
  "providers:inventory",
  "providers:config",
  "providers:backup",
  "providers:validate",
  "providers:save",
  "providers:probe",
  "metrics:estimates",
  "metrics:query",
  "login:write",
  "login:resize",
  "login:close",
] as const satisfies readonly IpcRequestChannel[];

type MissingChannels = Exclude<IpcRequestChannel, (typeof IPC_REQUEST_CHANNELS)[number]>;
// Compile-time check: every request channel must be in the allowlist.
export const _allChannelsListed: MissingChannels extends never ? true : MissingChannels = true;

export const IPC_EVENT_CHANNELS = [
  "app:state",
  "app:externalLink",
  "sessions:changed",
  "session:event",
  "terminal:data",
  "login:data",
  "login:exit",
  "task:progress",
  "toast",
  "menu:command",
] as const satisfies readonly IpcEventChannel[];

export interface PicoApi {
  invoke<C extends IpcRequestChannel>(channel: C, payload: IpcPayload<C>): Promise<IpcResult<C>>;
  on<E extends IpcEventChannel>(channel: E, listener: (payload: IpcEvents[E]) => void): () => void;
  /** Current zoom after the desktop window's size limit is applied. */
  zoomFactor(): number;
  /** Absolute path of a File dropped/selected in the renderer */
  pathForFile(file: File): string;
}
