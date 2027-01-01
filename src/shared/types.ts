// Domain types shared by main, preload, renderer and the bridge tests.
// Keep this file free of Node/DOM imports.

export type ThemeMode = "light" | "dark" | "system";
export type NetworkBackend = "auto" | "pasta" | "slirp4netns" | "bridge";

export interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  appearance: import("./appearance").Appearance;
  bindings: import("./appearance").Bindings;
  delivery: "steer" | "followUp";
  persistStashes: boolean;
  hardwareAcceleration: boolean;
  /** 0 = pure white, 1 = lightest allowed grey */
  lightShade: number;
  /** 0 = pure black, 1 = darkest allowed grey */
  darkShade: number;
  /** UI zoom factor (0.8 – 2) */
  uiScale: number;
  /** Chat text size in px */
  chatFontSize: number;
  activeProfileId: string | null;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  archivedExpanded: boolean;
  sessionStartup: "on-demand" | "on-open";
  /** Opt-ins belong to this installation, outside imported profile folders. */
  cleanupByProfile: Record<string, import("./cleanup").CleanupSettings>;
  /** Allow sessions without container isolation */
  allowHostSessions: boolean;
  /** Desktop notification when a background session finishes or needs input */
  notifyOnFinish: boolean;
  chatDisplay: import("./turns").ChatDisplay;
  keepAwake: "ac" | "always" | "off";
  networkBackend: NetworkBackend;
  /** Optional absolute path of a pi CLI to use instead of the managed runtime */
  customPiPath: string | null;
  window: WindowState;
}

export interface Profile {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  /** Folder name below pico-data/profiles (runtime only, not persisted in profile.json) */
  folder: string;
}

export type SessionStatus =
  "unknown" | "stopped" | "starting" | "idle" | "running" | "compacting" | "waiting" | "paused" | "finished" | "interrupted" | "error";

export type RuntimeKind = "container" | "host";
export type Driver = "shared" | "none";

// ---------------------------------------------------------------- policy

export type Decision = "allow" | "ask" | "deny";
export type AccessMode = "ro" | "rw";

export interface Grant {
  id: string;
  /** Absolute host path */
  hostPath: string;
  mode: AccessMode;
  /** Mount name below /grants inside the container */
  name: string;
  /** HMAC approval bound to this machine, scope and canonical path; otherwise the grant is inactive */
  approval?: string;
  /** Scope the approval is valid for ("p:<profile>" or "s:<profile>/<session>") */
  scope?: string;
  /** Real path the grant resolved to when approved */
  canonical?: string;
  /** Computed by the main process for display (never trusted from disk) */
  active?: boolean;
  addedAt: string;
}

export interface Policy {
  /** MCP server switches keyed by the immutable library entry ID. */
  mcp?: Record<string, boolean>;
  /** Tool decisions keyed by tool name ("*" = fallback for unknown tools) */
  tools: Record<string, Decision>;
  /** Extension enablement keyed by extension id */
  extensions: Record<string, boolean>;
  /** Skill enablement keyed by skill id */
  skills: Record<string, boolean>;
  /** Prompt-template enablement keyed by template id */
  prompts: Record<string, boolean>;
  grants: Grant[];
  workspaceMode: AccessMode;
  /** Load AGENTS.md / CLAUDE.md context files */
  contextFiles: boolean;
}

/** Sparse per-session override. `null` values are never stored (removing a key = inherit). */
export interface PolicyOverride {
  mcp?: Record<string, boolean>;
  tools?: Record<string, Decision>;
  extensions?: Record<string, boolean>;
  skills?: Record<string, boolean>;
  prompts?: Record<string, boolean>;
  grantsAdded?: Grant[];
  grantsRemoved?: string[];
  /** Mode changes of inherited (profile default) grants, signed like grants */
  grantModes?: Record<string, { mode: AccessMode; approval: string; scope: string; canonical: string }>;
  workspaceMode?: AccessMode;
  contextFiles?: boolean;
}

/** What the bridge reads at runtime (written by pico, mounted read-only). */
export interface BridgePolicyFile {
  pico?: { tools: string[]; reminder: string; instructions: string; basePrompt?: string; shareInstructions?: boolean; guidePages?: string[] };
  version: 1;
  tools: Record<string, Decision>;
  /** Path rules in the coordinate system of the pi process (container or host paths) */
  paths: { path: string; mode: AccessMode }[];
  /** Paths pi tools must never touch (credentials, policy) */
  denyPaths: string[];
  /** Skill names that are disabled (the bridge blocks their /skill: commands in the TUI) */
  disabledSkills: string[];
  updatedAt: string;
}

// ---------------------------------------------------------------- container

export type NetworkMode = "full" | "lan" | "lan-allowlist" | "wireguard";

export interface WireGuardProfile {
  allowedIPs: string[];
  listenPort?: number;
  id: string;
  name: string;
  dns: string[];
  defaultDns: boolean;
  ipv6: boolean;
}

export interface PortForward {
  containerPort: number;
  /** null requests a free port on the host. */
  hostPort: number | null;
}

export interface PortForwardStatus extends PortForward {
  boundPort: number | null;
  error?: string;
}

export interface ContainerConfig {
  network: NetworkMode;
  wireGuardProfileId: string | null;
  wireGuardRoutes: import("./vpn-routes").VpnRoute[];
  wireGuardDns: import("./wireguard").DnsSettings;
  /** TCP ports reachable directly on Podman's host while WireGuard is active. */
  wireGuardHostPorts: number[];
  /** Allow private LAN subnets outside the tunnel. */
  wireGuardLan: boolean;
  /** CIDRs reachable in LAN modes. Empty = auto-detect from host interfaces */
  lanSubnets: string[];
  /** Hostnames reachable in lan-allowlist mode */
  allowedHosts: string[];
  /** In lan-allowlist mode, also allow the hosts of configured model providers */
  allowProviderHosts: boolean;
  /**
   * LAN modes: let the container use its DNS resolver. Off, pico resolves the allowed hosts and
   * model endpoints itself and the container cannot look anything up (a resolver may forward
   * lookups to the internet).
   */
  lanDns: boolean;
  cpus: number | null;
  memoryMb: number | null;
  pidsLimit: number | null;
  env: Record<string, string>;
  /** Stop the container after N idle minutes (0 = never) */
  idleStopMinutes: number;
}

export type ContainerState = "missing" | "created" | "running" | "paused" | "exited" | "unknown";

export interface ContainerUsage {
  cpuPercent: number | null;
  memUsage: string;
  memPercent: number | null;
  pids: number | null;
  blockIo: string;
}

export interface ContainerTraffic {
  received: number;
  sent: number;
  receivedPerSecond: number | null;
  sentPerSecond: number | null;
}

export interface PublishedPort {
  host: string;
  hostPort: number;
  containerPort: number;
  protocol: string;
  count: number;
}

export interface ManagedContainer {
  helperState?: ContainerState;
  id: string;
  name: string;
  state: ContainerState;
  image: string;
  createdAt: number;
  startedAt: number;
  profile: { id: string; name: string } | null;
  session: { id: string; title: string } | null;
  usage?: ContainerUsage;
  traffic?: ContainerTraffic;
  listeningTcp?: number[];
  publishedPorts: PublishedPort[];
  portForwards: PortForwardStatus[];
}

export interface PodmanStatus {
  checking?: boolean;
  available: boolean;
  version?: string;
  rootless?: boolean;
  error?: string;
  imageReady: boolean;
  imageTag?: string;
  networkBackend?: Exclude<NetworkBackend, "auto">;
}

// ---------------------------------------------------------------- sessions

export type ModelAccess = { mode: "current" | "selected" | "all"; additional: string[] };
export interface SessionMeta {
  /** Desktop-authorized primary model. The transcript is written by the worker. */
  modelPrimary?: string;
  modelAccess?: ModelAccess;
  id: string;
  title: string;
  titleIsAuto: boolean;
  createdAt: string;
  updatedAt: string;
  /** Work outside the transcript and deliberate session changes count toward cleanup. */
  lastUsedAt?: string;
  cleanupUncertain?: boolean;
  /** Passive visits have their own clock and never extend the cleanup interval. */
  lastViewedAt?: string;
  archived: boolean;
  pinned: boolean;
  runtime: RuntimeKind;
  parentId?: string;
  /** Transcript file name (inside the session's pi/ dir) that is active */
  activeTranscript?: string;
  /** Selection for the next start. Pi only persists a fresh session after the first message. */
  initialSelection?: { provider: string; modelId: string; thinkingLevel?: string };
  /** Set when the session finished while not being viewed */
  unread: boolean;
  policyOverride: PolicyOverride;
  containerOverride: Partial<ContainerConfig>;
  /** Absent on pre-template sessions. Pinned recipes survive library changes. */
  template?: import("./templates").ContainerTemplate;
  templateInvalid?: boolean;
  rememberedApt?: string[];
  legacyModels?: { stamp: string; endpoints: string };
  portForwards: PortForward[];
  /** Last known leaf entry (branch position) of the active transcript */
  leafId?: string | null;
  /** Pi deliberately selected a position earlier than the last record on disk. */
  restoreExactLeaf?: boolean;
  /** Grants changed but container not yet recreated */
  pendingMountChange?: boolean;
  /** Host sessions: per-computer approval (HMAC with the machine key, see grant-approval) */
  hostApproval?: string;
  lastPreview?: string;
  model?: string;
}

export interface SessionSummary extends SessionMeta {
  idleHold?: { until: number; pid?: number };
  /** false for a host session not approved on this computer (e.g. from an imported profile) */
  hostApproved: boolean;
  status: SessionStatus;
  /** Includes work outside a main turn, such as a side chat or an idle hold. */
  workInProgress?: boolean;
  shellActive?: boolean;
  restarting?: boolean;
  driver: Driver;
  statusDetail?: string;
  branchRecoveryAvailable?: boolean;
  modelsRestartRequired?: boolean;
  wakeIssue?: { id: string; kind: "quiet" | "unresponsive" };
}

export interface TaskRequest {
  sessionId: string;
  target?: string;
  text: string;
  copyWorkspace: boolean;
  folders: { id: string; hostPath: string; mode: AccessMode }[];
  model?: { provider: string; modelId: string };
  thinking?: string;
  instructions?: string;
  inheritInstructions: boolean;
  archive: boolean;
}
export interface TaskReport {
  id: string;
  target: string;
  temporary: boolean;
  title: string;
  status: "running" | "completed" | "interrupted" | "failed";
  createdAt: number;
  finishedAt?: number;
  result?: string;
}

export interface CreateSessionInput {
  like?: {
    id: string;
    model: boolean;
    template: boolean;
    network: boolean;
    tools: boolean;
    resources?: boolean;
    folders: { id: string; hostPath: string; mode: AccessMode }[];
  };
  templateId?: string;
  title?: string;
  runtime?: RuntimeKind;
  /** Initial prompt sent right after start */
  prompt?: string;
}

// ---------------------------------------------------------------- pi data

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens?: number;
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total: number };
}

export interface TextContent {
  type: "text";
  text: string;
}
export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  redacted?: boolean;
}
export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}
/** Stored transcript images have an opaque, session-local lookup key.
 * The full bytes are requested only for a visible image or a resend. */
export type ChatImageContent = ImageContent | { type: "image"; mimeType: string; ref: string };
export interface ToolCallContent {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export type ContentBlock = TextContent | ThinkingContent | ChatImageContent | ToolCallContent;

export interface PiMessage {
  role: "user" | "assistant" | "toolResult" | "system" | "custom" | "bashExecution" | string;
  content?: string | ContentBlock[];
  timestamp?: number;
  // assistant
  provider?: string;
  model?: string;
  usage?: Usage;
  stopReason?: string;
  errorMessage?: string;
  thinkingLevel?: string;
  // toolResult
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: unknown;
  durationMs?: number;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number;
  excludeFromContext?: boolean;
  // custom
  customType?: string;
  display?: boolean;
  [key: string]: unknown;
}

export interface SessionEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: PiMessage;
  // model_change
  provider?: string;
  modelId?: string;
  // thinking_level_change
  thinkingLevel?: string;
  // compaction / branch_summary
  summary?: string;
  tokensBefore?: number;
  fromId?: string;
  // custom_message
  customType?: string;
  content?: string | ContentBlock[];
  display?: boolean;
  // label
  targetId?: string;
  label?: string;
  // session_info
  name?: string;
  [key: string]: unknown;
}

export interface PiModel {
  discovered?: boolean;
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface PiCommand {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill" | "builtin";
  sourceInfo?: { path?: string; source?: string; scope?: string; origin?: string; baseDir?: string };
}

export interface TreeNavigation {
  id: string;
  status: "ok" | "cancelled" | "failed";
}

export interface LiveState {
  clock?: import("./turns").TurnClock;
  turnBreaks?: import("./turns").TurnBreaks;
  terminalDialog?: boolean;
  model?: PiModel;
  thinkingLevel?: string;
  availableThinkingLevels?: string[];
  isStreaming: boolean;
  isCompacting: boolean;
  sessionFile?: string;
  sessionName?: string;
  autoCompactionEnabled?: boolean;
  queueIds?: { steering: string[]; followUp: string[] };
  steeringQueue: string[];
  followUpQueue: string[];
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
  cost?: number;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  statusEntries: Record<string, string>;
  widgets: Record<string, { lines: string[]; placement: "aboveEditor" | "belowEditor" }>;
  leafId?: string | null;
}

// ---------------------------------------------------------------- extension UI

export type ExtensionUiRequest =
  | { id: string; method: "select"; title: string; options: string[]; timeout?: number; message?: string }
  | { id: string; method: "confirm"; title: string; message?: string; timeout?: number }
  | { id: string; method: "input"; title: string; placeholder?: string; timeout?: number }
  | { id: string; method: "editor"; title: string; prefill?: string };

export type ExtensionUiResponse = { value: string } | { confirmed: boolean } | { cancelled: true };

// ---------------------------------------------------------------- inventory

export interface InventoryTool {
  name: string;
  mcpNamespace?: string;
  description?: string;
  extensionId: string; // "builtin" for core tools
}
export interface InventoryCommand {
  name: string;
  description?: string;
  extensionId: string;
}
export interface InventoryExtension {
  id: string;
  label: string;
  /** Host path of the extension entry point (or builtin:x) */
  path: string;
  source: string;
  origin: "package" | "top-level" | "builtin";
  enabledInPi: boolean;
}
export interface InventorySkill {
  /** Present on skills managed by pico, including the ungrouped empty string. */
  group?: string;
  id: string;
  name: string;
  path: string;
  description?: string;
  source: string;
  /** Default from pi's own configuration (pi config) */
  enabledInPi: boolean;
}
export interface InventoryPrompt {
  id: string;
  name: string;
  path: string;
  source: string;
  enabledInPi: boolean;
}
export interface Inventory {
  extensions: InventoryExtension[];
  tools: InventoryTool[];
  commands: InventoryCommand[];
  skills: InventorySkill[];
  skillGroups?: string[];
  prompts: InventoryPrompt[];
  scannedAt?: string;
}

// ---------------------------------------------------------------- packages

export interface PackageInfo {
  pinned?: boolean;
  source: string;
  name: string;
  kind: "npm" | "git" | "local";
  installedVersion?: string;
  latestVersion?: string;
  installedPath?: string;
  description?: string;
  filtered: boolean;
}

// ---------------------------------------------------------------- metrics

export interface AssistantMetric {
  priceKnown?: boolean;
  type: "assistant";
  /** Assistant message timestamp (ms) — joins with the transcript entry */
  messageTs: number;
  sessionId?: string;
  provider: string;
  model: string;
  requestStart: number;
  firstTokenAt: number | null;
  endAt: number;
  usage: Usage;
  stopReason?: string;
}

export interface ToolMetric {
  toolCallId?: string;
  type: "tool";
  toolName: string;
  durationMs: number;
  isError: boolean;
  at: number;
  sessionId?: string;
}

export type MetricRecord = AssistantMetric | ToolMetric;

export interface DerivedMetric {
  ttftMs: number | null;
  durationMs: number;
  outputTps: number | null;
  /** Tokens the model had to read before answering (uncached input + cache writes) */
  readTokens: number;
  /** Read (prompt-processing) speed: readTokens ÷ time to first token, in tokens per second */
  readTps: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

// ---------------------------------------------------------------- files

export interface FileNode {
  name: string;
  /** Path relative to the root it belongs to */
  rel: string;
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: number;
}

export interface FileRoot {
  id: string; // "workspace" | "shared-<groupId>" | grant id
  label: string;
  hostPath: string;
  agentPath: string;
  mode: AccessMode;
  /** A single-file grant */
  file?: boolean;
}

// ---------------------------------------------------------------- tasks

export interface TaskProgress {
  id: string;
  title: string;
  state: "running" | "done" | "error";
  message?: string;
  log?: string;
}

export interface Toast {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
  sessionId?: string;
}
