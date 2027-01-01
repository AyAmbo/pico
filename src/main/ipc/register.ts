import { normalizePair } from "@shared/appearance";
import { MAX_LINKS_PER_CHECK } from "@shared/review";
import { SkillLibrary } from "../pi/skill-library";
import { McpLibrary, sanitizeStatus } from "../pi/mcp";
import { probeModels } from "../pi/model-probe";
import { readCompaction, saveCompaction } from "../pi/agent-settings";
import { withProfileSettingsLock } from "../pi/credentials";
import { fields, stringValue, parseModels } from "@shared/model-config";
import { TemplateStore, readTemplateFile } from "../container/templates";
import { parseDraft } from "@shared/templates";
import { writeAtomic, writeJson } from "../core/json-store";
import { isTcpPort } from "@shared/ports";
import { dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { answerExternalLink, requestExternalLink } from "../app/external-links";
import type { WindowManager } from "../app/window-manager";
import { existsSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { isInside } from "../core/safe-fs";
import { IPC_REQUEST_CHANNELS, type CommandResult, type FileScope, type IpcPayload, type IpcRequestChannel, type IpcResult } from "@shared/ipc";
import type { ExtensionUiResponse, ImageContent } from "@shared/types";
import { importWireGuard, listWireGuard } from "../container/wireguard";
import { logger } from "../core/log";
import { isPiVersion } from "../pi/runtime";
import type { Services } from "../services";

import { checkout } from "../files/checkout";
const log = logger("ipc");

type Handlers = { [C in IpcRequestChannel]: (payload: IpcPayload<C>, e: IpcMainInvokeEvent) => Promise<IpcResult<C>> | IpcResult<C> };

// ---------------------------------------------------------------- tiny validators

function str(v: unknown, name: string, max = 100_000): string {
  if (typeof v !== "string" || v.length > max) throw new Error(`Invalid ${name}`);
  return v;
}
/** Identifiers that may become a path component or a podman name: no dots, slashes or colons. */
function id(v: unknown, name = "id"): string {
  const s = str(v, name, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s)) throw new Error(`Invalid ${name}`);
  return s;
}
/** Free-form tokens (provider ids like "llama.cpp", thinking levels): never used as paths. */
function token(v: unknown, name: string): string {
  const s = str(v, name, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(s) || s.includes("..")) throw new Error(`Invalid ${name}`);
  return s;
}
function version(v: unknown): string {
  if (!isPiVersion(v)) throw new Error("Invalid version");
  return v;
}
function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid payload");
  return v as Record<string, unknown>;
}
function images(v: unknown, resolve: (ref: string) => ImageContent): ImageContent[] | undefined {
  if (v == null) return undefined;
  if (!Array.isArray(v) || v.length > 20) throw new Error("Invalid images");
  return v.map((i) => {
    const raw = obj(i);
    const o = raw.ref == null ? raw : resolve(id(raw.ref, "image reference"));
    const data = str(o.data, "image", 30_000_000);
    const mimeType = str(o.mimeType, "mime", 100);
    if (!data || /[^A-Za-z0-9+/=]/.test(data) || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)) throw new Error("Invalid image attachment.");
    return { type: "image", data, mimeType };
  });
}

export function registerIpc(s: Services, windows: WindowManager, ready: Promise<void>): void {
  const getWindow = () => s.window;
  const sess = () => s.sessions;
  const profileDir = () => {
    const d = s.sessions.activeProfileDir;
    if (!d) throw new Error("No active profile");
    return d;
  };
  const copySession = async (sid: string, copy: () => ReturnType<Services["sessions"]["clone"]>) => {
    const profileId = sess().activeProfile?.id;
    const grants = sess().inheritedAccess(sid);
    if (grants.length) {
      const options = {
        type: "warning" as const,
        buttons: ["Cancel", "Copy session"],
        defaultId: 0,
        cancelId: 0,
        message: "Keep these permissions in the copy?",
        detail: "The workspace is copied. Linked folders still point to the originals. Changes there affect both sessions.\n\n" + grants.join("\n"),
      };
      const window = getWindow();
      const result = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
      if (result.response !== 1) return null;
      if (profileId !== sess().activeProfile?.id || JSON.stringify(grants) !== JSON.stringify(sess().inheritedAccess(sid)))
        throw Error("Session access changed. Review access and try again.");
    }
    return copy();
  };
  const library = new SkillLibrary();
  const checkedProfileDir = (profileId: string) => {
    if (sess().activeProfile?.id !== id(profileId, "profileId")) throw new Error("Active profile changed.");
    return profileDir();
  };
  const saveSettings = async <T>(profileId: string, save: (dir: string) => T) => {
    const dir = checkedProfileDir(profileId);
    const result = await withProfileSettingsLock(dir, () => {
      if (checkedProfileDir(profileId) !== dir) throw new Error("Active profile changed.");
      return save(dir);
    });
    checkedProfileDir(profileId);
    return result;
  };
  const access = (profileId?: string) => {
    const a = sess().access;
    if (!a || (profileId !== undefined && a.store.data.profileId !== profileId)) throw Error("Active profile changed.");
    return a;
  };
  const fileScope = (p: FileScope) => ("sessionId" in p ? id(p.sessionId) : { profileId: id(p.profileId), groupId: id(p.groupId) });
  const templates = () => new TemplateStore(profileDir());
  const task = (taskId: string, title: string, fn: (log: (line: string) => void) => Promise<CommandResult>) => s.runTask(taskId, title, fn);

  const h: Handlers = {
    "app:state": () => s.appState(),
    "app:uiReady": () => windows.ready(),
    "app:recoverWindow": () => {
      setImmediate(() => windows.recover());
    },
    "app:setSettings": (p) => s.updateSettings(obj(p)),
    "app:openExternal": (p, e) => {
      if (!requestExternalLink(e.sender, str(p.url, "url", 4000))) throw new Error("Use an HTTP or HTTPS link without embedded credentials.");
    },
    "app:answerExternalLink": (p, e) => answerExternalLink(e.sender, id(p.id), p.open),
    "app:revealPath": (p) => {
      const path = str(p.path, "path", 4000);
      if (existsSync(path)) shell.showItemInFolder(path);
    },
    "app:pickDirectory": async (p) => {
      const win = getWindow();
      const r = await (win
        ? dialog.showOpenDialog(win, { title: p?.title, properties: ["openDirectory", "createDirectory"] })
        : dialog.showOpenDialog({ properties: ["openDirectory"] }));
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    "app:pickFiles": async (p) => {
      const win = getWindow();
      const opts = { title: p?.title, properties: ["openFile", "multiSelections"] as ("openFile" | "multiSelections")[] };
      const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
      return r.canceled ? [] : r.filePaths;
    },
    "app:refreshPodman": () => s.refreshPodman(),
    "app:buildImage": () => s.buildImage(),

    "profiles:create": (p) => s.profiles.create(str(p.name, "name", 80), p.color ? str(p.color, "color", 20) : undefined),
    "profiles:rename": (p) => s.profiles.rename(id(p.id), str(p.name, "name", 80), p.color ? str(p.color, "color", 20) : undefined),
    "profiles:duplicate": (p) => s.duplicateProfile(id(p.id)),
    "profiles:delete": async (p) => s.deleteProfile(id(p.id), p.permanent === true),
    "profiles:activate": async (p) => s.activateProfile(id(p.id)),
    "profiles:import": (p) => s.profiles.importFolder(str(p.path, "path", 4000)),
    "profiles:reveal": (p) => {
      void shell.openPath(s.profiles.dir(id(p.id)));
    },
    "profiles:compaction": (p) => readCompaction(checkedProfileDir(p.profileId)),
    "profiles:setCompaction": async (p) => {
      const settings = await saveSettings(p.profileId, (dir) => saveCompaction(dir, p.settings));
      // Stopped sessions read the profile at launch. Never start, resume or
      // interrupt a session just to update a preference.
      const active = [...sess().runningControllers()].filter((c) => c.currentDriver === "shared" || c.status === "starting");
      const results = await Promise.allSettled(active.map((c) => c.activeCall("set_compaction_settings", { settings }, 5000)));
      return { deferred: results.filter((r) => r.status === "rejected").length };
    },

    "pico:get": () => access().snapshot(),
    "pico:delivery": (p) => access(id(p.profileId)).inbox.change(id(p.sessionId), str(p.deliveryId, "delivery ID", 64), p.change),
    "pico:reminder": (p) => access(id(p.profileId)).preview(p.sessionId ? id(p.sessionId) : null, true),
    "pico:preview": (p) => access(id(p.profileId)).preview(p.sessionId ? id(p.sessionId) : null),
    "pico:change": async (p) => {
      const current = access(id(p.profileId));
      await current.edit(p.change);
      if (current !== access(p.profileId)) throw Error("Active profile changed.");
      return current.snapshot();
    },
    "side:activity": (p) => s.side.activity(sess().controller(id(p.sessionId)), p.sample === true),
    "side:chat": (p) => {
      access(id(p.profileId));
      return s.side.act(sess().controller(id(p.sessionId)), p.action);
    },
    "sessions:list": () => sess().list(),
    "tasks:list": (p) => sess().tasks.list(sess().controller(id(p.sessionId))),
    "tasks:start": (p) =>
      sess().tasks.start({
        sessionId: id(p.sessionId),
        target: p.target ? id(p.target) : undefined,
        text: str(p.text, "task").trim(),
        archive: p.archive === true,
        copyWorkspace: p.copyWorkspace === true,
        model: p.model ? { provider: token(p.model.provider, "provider"), modelId: str(p.model.modelId, "model", 300) } : undefined,
        thinking: p.thinking ? token(p.thinking, "thinking") : undefined,
        inheritInstructions: p.inheritInstructions === true,
        instructions: p.instructions ? str(p.instructions, "instructions", Infinity) : undefined,
        folders: p.folders.map((f) => ({ id: id(f.id), hostPath: str(f.hostPath, "folder", 4000), mode: f.mode === "rw" ? "rw" : "ro" })),
      }),
    "sessions:create": (p) =>
      sess().create({
        like: p.like
          ? {
              id: id(p.like.id),
              model: p.like.model === true,
              template: p.like.template === true,
              network: p.like.network === true,
              tools: p.like.tools === true,
              folders: p.like.folders.map((f) => ({ id: id(f.id), hostPath: str(f.hostPath, "folder", 4000), mode: f.mode === "rw" ? "rw" : "ro" })),
            }
          : undefined,
        title: p.title ? str(p.title, "title", 200) : undefined,
        templateId: p.templateId == null ? undefined : id(p.templateId),
        runtime: p.runtime === "host" ? "host" : "container",
        prompt: p.prompt ? str(p.prompt, "prompt") : undefined,
      }),
    "sessions:search": (p) => sess().search(str(p.query, "query", 500)),
    "sessions:import": (p) => sess().importJsonl(str(p.path, "path", 4000)),

    "session:open": (p) => {
      const sid = id(p.sessionId);
      sess().setVisible(sid);
      return sess().controller(sid).open(p.historyToken);
    },
    "session:image": (p) => sess().controller(id(p.sessionId)).image(id(p.ref, "image reference")),
    "session:draft": (p) => {
      const profile = id(p.profileId),
        sid = id(p.sessionId);
      if ("text" in p) sess().setDraft(profile, sid, { text: str(p.text, "draft", 2_000_000), images: p.images === true });
      else if (p.area === "files" || p.area === "side" || p.area === "edits") sess().setDraft(profile, sid, { [p.area]: p.dirty === true });
    },
    "session:close": (p) => {
      sess().controller(id(p.sessionId)).close();
      sess().setVisible(null);
    },
    "session:update": (p) => sess().update(id(p.sessionId), obj(p.patch) as { title?: string; pinned?: boolean; archived?: boolean }),
    "session:delete": (p) => sess().delete(id(p.sessionId), p.permanent === true),
    "session:start": async (p) => {
      await sess().controller(id(p.sessionId)).ensureRpc();
    },
    "session:recoverBranch": async (p) => {
      await sess().controller(id(p.sessionId)).recoverBranch();
      return { ok: true };
    },
    "session:releaseHold": (p) => sess().controller(id(p.sessionId)).holdIdle(),
    "session:stop": (p) => sess().controller(id(p.sessionId)).stopRuntime(),
    "session:prompt": (p) => {
      const controller = sess().controller(id(p.sessionId));
      return controller.prompt(
        str(p.text, "text", 2_000_000),
        images(p.images, (ref) => controller.image(ref)),
        p.delivery === "followUp" ? "followUp" : "steer",
      );
    },
    "session:abort": (p) => sess().controller(id(p.sessionId)).abort(p.wakeId),
    "session:pause": (p) => sess().controller(id(p.sessionId)).pause(),
    "session:resume": (p) => sess().controller(id(p.sessionId)).resume(),
    "session:bash": async (p) => {
      const r = await sess()
        .controller(id(p.sessionId))
        .rpcCall<{ output: string; exitCode: number | null }>(
          "bash",
          { command: str(p.command, "command", 100_000), excludeFromContext: !!p.excludeFromContext, id: id(p.requestId) },
          0,
        );
      return { exitCode: r.exitCode, output: r.output };
    },
    "session:uiResponse": (p) =>
      sess()
        .controller(id(p.sessionId))
        .respondUi(str(p.requestId, "requestId", 200), obj(p.response) as ExtensionUiResponse),
    "mcp:list": (p) => new McpLibrary(checkedProfileDir(p.profileId)).list(),
    "mcp:change": async (p) => {
      const entries = new McpLibrary(checkedProfileDir(p.profileId)).change(p.action);
      await sess().mcpChanged();
      checkedProfileDir(p.profileId);
      return entries;
    },
    "mcp:export": async (p) => {
      const doc = new McpLibrary(checkedProfileDir(p.profileId)).export(id(p.id));
      const r = await dialog.showSaveDialog({
        title: "Export MCP server without credentials",
        defaultPath: Object.keys(doc.mcpServers)[0] + ".json",
        filters: [{ name: "MCP configuration", extensions: ["json"] }],
      });
      if (r.canceled || !r.filePath) return false;
      checkedProfileDir(p.profileId);
      writeJson(r.filePath, doc, 0o600);
      return true;
    },
    "mcp:status": async (p) => {
      checkedProfileDir(p.profileId);
      const c = sess().controller(id(p.sessionId));
      if (c.currentDriver === "none") return null;
      const reconnect = p.reconnect ? id(p.reconnect, "server") : undefined;
      return sanitizeStatus(await c.mcpStatus(reconnect));
    },
    "session:mcp": async (p) => {
      const c = sess().controller(id(p.sessionId));
      if (c.currentDriver === "none") return [];
      const tools = await c.activeCall<unknown>("get_mcp", {}, 5000);
      return Array.isArray(tools) ? tools.filter((x) => typeof x === "string" && x.length < 300 && x.startsWith("mcp__")).slice(0, 2000) : [];
    },
    "session:instructions": ({ sessionId, draft }) =>
      sess()
        .controller(id(sessionId))
        .instructionPreview({ basePrompt: str(draft.basePrompt, "base prompt", Infinity), instructions: str(draft.instructions, "instructions", Infinity) }),
    "session:modelAccess": ({ sessionId, access }) => {
      if (!access || !["current", "selected", "all"].includes(access.mode) || !Array.isArray(access.additional)) throw Error("Invalid model access");
      return sess()
        .controller(id(sessionId))
        .setModelAccess({ mode: access.mode, additional: [...new Set(access.additional.map((k) => str(k, "model", 520)))] });
    },
    "session:models": (p) =>
      sess()
        .controller(id(p.sessionId))
        .models(p.approvedOnly === true),
    "session:setModel": (p) =>
      sess()
        .controller(id(p.sessionId))
        .changeModel({ type: "set_model", provider: str(p.provider, "provider", 200), modelId: str(p.modelId, "modelId", 300) }),
    "session:cycleModel": (p) => sess().controller(id(p.sessionId)).changeModel({ type: "cycle_model" }),
    "session:setThinking": (p) =>
      sess()
        .controller(id(p.sessionId))
        .changeModel({ type: "set_thinking_level", level: token(p.level, "level") }),
    "session:cycleThinking": (p) => sess().controller(id(p.sessionId)).changeModel({ type: "cycle_thinking_level" }),
    "session:commands": (p) => sess().commands(id(p.sessionId), p.start === true),
    "session:compact": async (p) => {
      await sess()
        .controller(id(p.sessionId))
        .rpcCall("compact", p.instructions ? { customInstructions: str(p.instructions, "instructions", 20_000) } : {}, 15 * 60_000);
      return { ok: true };
    },
    "session:setAutoCompaction": async (p) => {
      await sess().controller(id(p.sessionId)).rpcCall("set_auto_compaction", { enabled: !!p.enabled });
    },
    "session:branch": (p) => sess().controller(id(p.sessionId)).branch(id(p.entryId, "entryId")),
    "session:trim": (p) => sess().controller(id(p.sessionId)).trim(id(p.entryId, "entryId")),
    "session:fork": (p) => copySession(id(p.sessionId), () => sess().fork(p.sessionId, id(p.entryId, "entryId"), p.position === "at" ? "at" : "before")),
    "session:clone": (p) => copySession(id(p.sessionId), () => sess().clone(p.sessionId)),
    "session:exportHtml": (p) => s.exportSession(id(p.sessionId), "html"),
    "session:exportJsonl": (p) => s.exportSession(id(p.sessionId), "jsonl"),
    "session:reload": async (p) => {
      await sess().controller(id(p.sessionId)).reload();
      return { ok: true };
    },
    "session:stats": (p) => sess().controller(id(p.sessionId)).refreshStats(),
    "session:switchTranscript": (p) =>
      sess()
        .controller(id(p.sessionId))
        .switchTranscript(str(p.transcript, "transcript", 300)),
    "session:queueItem": (p) =>
      sess()
        .controller(id(p.sessionId))
        .activeCall<void>("change_queued", {
          key: id(p.key),
          previous: str(p.previous, "previous", 2000000),
          text: p.text === null ? null : str(p.text, "text", 2000000),
        }),
    "session:stashes": (p) => {
      access(id(p.profileId));
      const sid = id(p.sessionId);
      sess().controller(sid);
      return s.stashes.readOrSave(sess().activeProfileDir, sid, s.settings.get().persistStashes, p.items);
    },
    "session:clearQueue": async (p) => {
      const q = await sess().controller(id(p.sessionId)).rpcCall<{ steering: string[]; followUp: string[] }>("clear_queue", {}, 10_000);
      return { restored: [...(q.steering ?? []), ...(q.followUp ?? [])] };
    },
    "session:terminalCommand": async (p) => {
      await sess()
        .controller(id(p.sessionId))
        .terminalCommand(str(p.text, "command", 10000));
      return { ok: true };
    },
    "session:approveHost": (p) => sess().approveHostSession(id(p.sessionId)),
    "session:restartRuntime": async (p) => {
      const c = sess().controller(id(p.sessionId));
      const ok = await c.restartRuntime(async () => {
        await s.podmanStatus(true);
        void s.broadcastState();
      });
      return { ok };
    },
    "session:applyMounts": async (p) => {
      await sess().controller(id(p.sessionId)).applyRuntimeChanges(!!p.interrupt);
      return { ok: true };
    },
    "session:setPortForward": (p) => {
      if (!isTcpPort(p.containerPort) || (p.hostPort != null && !isTcpPort(p.hostPort))) throw new Error("Enter a TCP port from 1 to 65535.");
      return sess().controller(id(p.sessionId)).setPortForward(p.containerPort, p.hostPort);
    },
    "containers:list": () => s.listContainers(),
    "containers:manage": (p) => {
      if (typeof p.containerId !== "string" || !/^[0-9a-f]{64}$/.test(p.containerId) || (p.action !== "stop" && p.action !== "delete")) {
        throw new Error("Invalid container operation.");
      }
      return s.manageContainer(p.containerId, p.action);
    },
    "session:containerInfo": (p) => s.containerInfo(id(p.sessionId)),

    "terminal:visible": (p) =>
      sess()
        .controller(id(p.sessionId))
        .showTerminal(id(p.viewId), p.visible === true),
    "sessions:restartRunning": () => sess().restartRunning(),
    "terminal:input": (p) =>
      sess()
        .controller(id(p.sessionId))
        .terminalInput(id(p.viewId), str(p.data, "data", 1000000)),
    "terminal:resize": (p) => sess().controller(id(p.sessionId)).terminalResize(id(p.viewId), Number(p.cols), Number(p.rows)),

    "files:roots": (p) => s.fileRoots(fileScope(p)),
    "files:references": async (p) => {
      const profile = checkedProfileDir(p.profileId);
      if (!Array.isArray(p.paths) || p.paths.length > MAX_LINKS_PER_CHECK) throw Error("Invalid file references.");
      const roots = s.fileRoots(fileScope(p));
      const links = await Promise.all(p.paths.map((path) => s.files.reference(roots, str(path, "path", 4000))));
      if (profile !== checkedProfileDir(p.profileId)) throw Error("Active profile changed.");
      return links;
    },
    "files:list": async (p) => s.files.list(await s.fileRoot(fileScope(p), id(p.rootId, "rootId")), str(p.rel, "rel", 4000)),
    "files:edit": async (p) => {
      const sid = fileScope(p),
        rid = id(p.rootId),
        root = await s.fileRoot(sid, rid),
        text = str(p.text, "text", 524288);
      if (text.includes("\0") || Buffer.byteLength(text) > 524288) throw Error("Choose a text file up to 512 KiB.");
      await s.files.replaceText(root, str(p.rel, "rel", 4000), text, str(p.previous, "previous", 524288), () => {
        if (!s.fileRoots(sid).some((r) => r.id === rid && r.hostPath === root.hostPath && r.mode === "rw")) throw Error("Folder access changed.");
      });
    },
    "files:checkout": async (p) => {
      const sid = fileScope(p),
        root = await s.fileRoot(sid, id(p.rootId));
      const writers: string[] = [];
      if (root.mode === "rw" && root.id !== "workspace")
        for (const other of s.sessions.list()) {
          if (other.id === sid) continue;
          try {
            if (
              s
                .fileRoots(other.id, other)
                .some(
                  (r) =>
                    r.mode === "rw" &&
                    (r.hostPath === root.hostPath || r.hostPath.startsWith(root.hostPath + "/") || root.hostPath.startsWith(r.hostPath + "/")),
                )
            )
              writers.push(other.title);
          } catch {
            /* inactive or unavailable session */
          }
        }
      return { git: root.file ? null : await checkout(s.files, root), writers };
    },
    "files:read": async (p) => s.files.read(await s.fileRoot(fileScope(p), id(p.rootId, "rootId")), str(p.rel, "rel", 4000), { previewImages: true }),
    "files:upload": async (p) => {
      if (!Array.isArray(p.sources)) throw new Error("Invalid sources");
      const names = await s.files.upload(
        await s.fileRoot(fileScope(p), id(p.rootId, "rootId")),
        str(p.rel, "rel", 4000),
        p.sources.map((x) => s.validateUploadSource(str(x, "source", 4000))),
        [s.dataDirReal()],
      );
      return { ok: true, names };
    },
    "files:delete": async (p) => {
      await s.files.remove(await s.fileRoot(fileScope(p), id(p.rootId, "rootId")), str(p.rel, "rel", 4000));
      return { ok: true };
    },
    "files:mkdir": async (p) => {
      await s.files.mkdir(await s.fileRoot(fileScope(p), id(p.rootId, "rootId")), str(p.rel, "rel", 4000));
      return { ok: true };
    },
    "files:saveAs": async (p) =>
      s.saveFileAs(
        await s.fileRoot(fileScope(p), id(p.rootId, "rootId")),
        str(p.rel, "rel", 4000),
        p.draft === undefined ? undefined : str(p.draft, "draft", 2_000_000),
      ),
    "files:reveal": async (p) => {
      const root = await s.fileRoot(fileScope(p), id(p.rootId, "rootId"));
      shell.showItemInFolder(await s.files.resolveInside(root, str(p.rel, "rel", 4000)));
    },
    "files:complete": async (p) => s.files.complete(s.fileRoots(id(p.sessionId)), str(p.prefix, "prefix", 500)),

    "grants:add": (p) => sess().addGrant(p.sessionId ? id(p.sessionId) : null, str(p.hostPath, "path", 4000), p.mode === "ro" ? "ro" : "rw"),
    "grants:update": (p) =>
      sess().updateGrant(p.sessionId ? id(p.sessionId) : null, id(p.grantId), {
        mode: p.mode === "ro" || p.mode === "rw" ? p.mode : undefined,
        reapprove: !!p.reapprove,
      }),
    "grants:remove": (p) => sess().removeGrant(p.sessionId ? id(p.sessionId) : null, id(p.grantId)),

    "skills:pick": async (p) => {
      const dir = checkedProfileDir(p.profileId);
      library.discard();
      const options: Electron.OpenDialogOptions = p.folder
        ? { title: "Choose a skill folder", properties: ["openDirectory"] }
        : { title: "Choose a skill ZIP or SKILL.md", properties: ["openFile"], filters: [{ name: "Pi skills", extensions: ["zip", "md"] }] };
      const win = getWindow();
      const r = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
      if (r.canceled || !r.filePaths[0]) return null;
      checkedProfileDir(p.profileId);
      return library.review(dir, r.filePaths[0]);
    },
    "skills:discard": () => library.discard(),
    "skills:read": (p) => library.read(checkedProfileDir(p.profileId), id(p.name)),
    "skills:removed": (p) => library.removed(checkedProfileDir(p.profileId)),
    "skills:export": async (p) => {
      const dir = checkedProfileDir(p.profileId);
      const options = { title: "Export selected skills", defaultPath: "pico-skills.zip", filters: [{ name: "Skill archive", extensions: ["zip"] }] };
      const win = getWindow();
      const { filePath, canceled } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options));
      if (canceled || !filePath) return false;
      if (dir !== checkedProfileDir(p.profileId)) throw Error("Active profile changed.");
      const zip = await library.exportZip(dir, p.ids);
      if (dir !== checkedProfileDir(p.profileId)) throw Error("Active profile changed.");
      if (isInside(realpathSync(dirname(filePath)), s.dataDirReal())) throw Error("Choose a destination outside pico’s data folder.");
      writeAtomic(filePath, zip, 0o600);
      return true;
    },
    "skills:change": async (p) => {
      const dir = checkedProfileDir(p.profileId),
        sessionId = p.sessionId ? id(p.sessionId) : null;
      const tree = sess().permissionTree(sessionId);
      const a = p.action;
      const installedNames = () => tree.inventory.skills.map((skill) => skill.name);
      if (a.kind === "group" || a.kind === "move" || a.kind === "dissolve" || a.kind === "undoGroup") {
        const undoGroup = a.kind === "undoGroup" ? library.undoGroup(dir, a.token) : library.organize(dir, a);
        s.resources.reloadSkills(dir);
        return { ...sess().permissionTree(sessionId), undoGroup: undoGroup || undefined };
      }
      if (a.kind === "restore") {
        await library.restore(dir, a.keys, installedNames());
        checkedProfileDir(p.profileId);
        s.resources.reloadSkills(dir);
        return sess().permissionTree(sessionId);
      }
      if (a.kind === "edit" || a.kind === "remove" || a.kind === "removeMany") {
        const removedKeys = a.kind === "removeMany" ? library.removeMany(dir, a.ids) : library.change(dir, a);
        if (a.kind === "edit" && a.original === a.text) s.resources.reloadSkills(dir);
        else sess().reloadSkills();
        return { ...sess().permissionTree(sessionId), removedKeys };
      }
      if (a.kind === "import") {
        library.install(dir, a, installedNames());
        sess().reloadSkills();
      } else if (a.kind !== "set" && a.kind !== "states") throw Error("Invalid skill action.");
      const next = sess().permissionTree(sessionId);
      if (a.kind === "import" && !a.enable) return next;
      const selected = a.kind === "import" ? a.names : a.kind === "states" ? Object.keys(a.values) : a.ids;
      if (!Array.isArray(selected)) throw Error("Invalid skill selection.");
      const wanted = new Set(selected);
      const keys = next.inventory.skills.filter((sk) => sk.group !== undefined && wanted.has(a.kind === "import" ? sk.name : sk.id)).map((sk) => sk.id);
      if (!keys.length || keys.length !== selected.length) throw Error("The skill library changed. Refresh and retry.");
      const policy = sessionId ? next.override : next.defaults;
      const skills = { ...policy?.skills };
      for (const key of keys) {
        const value = a.kind === "states" ? a.values[key] : a.enable;
        if (value === null) delete skills[key];
        else if (typeof value === "boolean") skills[key] = value;
        else throw Error("Invalid skill setting.");
      }
      return sessionId ? sess().setOverride(sessionId, { ...next.override, skills }) : sess().setDefaults({ skills });
    },
    "policy:get": (p) => sess().permissionTree(p.sessionId ? id(p.sessionId) : null),
    "policy:edit": (p) => sess().editPermission(p.sessionId === null ? null : id(p.sessionId), p.edit),
    "policy:setDefault": (p) => sess().setDefaults(obj(p.patch)),
    "policy:setOverride": (p) => sess().setOverride(id(p.sessionId), obj(p.override)),
    "policy:rescan": async () => {
      await s.resources.refresh(profileDir());
      return s.resources.inventory(profileDir());
    },

    "templates:list": () => s.templates.catalog(templates()),
    "templates:save": (p) => templates().save(p.draft, p.change ? { id: id(p.change.id), version: p.change.version } : undefined),
    "templates:default": (p) => templates().setDefault(id(p.id)),
    "templates:delete": (p) => templates().delete(id(p.id)),
    "templates:import": (p) => readTemplateFile(str(p.path, "template file", 4000)),
    "theme:export": async (p) => {
      const pair = normalizePair(p.pair);
      if (!pair) throw Error("Invalid theme.");
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: "Export pico theme",
        defaultPath: "pico-theme.json",
        filters: [{ name: "Pico theme", extensions: ["json"] }],
      });
      if (!filePath || canceled) return false;
      writeJson(filePath, pair, 0o600);
      return true;
    },
    "templates:export": async (p) => {
      const t = templates().get(id(p.id));
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: "Export container template",
        defaultPath: t.id + ".json",
        filters: [{ name: "Template recipe", extensions: ["json"] }],
      });
      if (canceled || !filePath) return false;
      writeJson(filePath, parseDraft(t), 0o600);
      return true;
    },
    "templates:build": async (p) => {
      const t = "sessionId" in p ? sess().controller(id(p.sessionId)).meta.template : templates().get(id(p.id));
      if (!t || ("version" in p && t.version !== p.version)) throw new Error("Please refresh the template list.");
      await sess().buildTemplate(t);
      return { ok: true };
    },
    "session:template": async (p) => {
      await sess().selectTemplate(id(p.sessionId), id(p.id), p.version);
      return { ok: true };
    },
    "session:software": (p) => sess().softwareInfo(id(p.sessionId)),
    "session:rememberApt": async (p) => {
      await sess().rememberApt(id(p.sessionId), p.packages);
      return { ok: true };
    },
    "session:restoreApt": (p) => sess().controller(id(p.sessionId)).retrySoftware(),
    "session:clearToolCache": async (p) => {
      await sess().clearToolCache(id(p.sessionId));
      return { ok: true };
    },

    "container:getDefaults": () => s.policy.containerDefaults(profileDir()),
    "container:setDefaults": (p) => s.setContainerDefaults(obj(p.patch)),
    "container:setOverride": (p) => sess().setContainerOverride(id(p.sessionId), obj(p.override)),
    "container:detectLan": () => s.detectLan(),
    "container:testWireGuard": async (p) => {
      const c = sess().controller(id(p.sessionId));
      const plan = c.launchPlan();
      if (!plan || c.meta.pendingMountChange || c.appliedContainer()?.network !== "wireguard")
        throw Error("Start this session with WireGuard and let pending changes finish before testing.");
      return s.containers.testWireGuard(plan);
    },
    "container:listWireGuard": () => listWireGuard(profileDir()),
    "container:importWireGuard": (p) => importWireGuard(profileDir(), str(p.path, "path", 4000)),

    "packages:list": (p) => s.packages.list(profileDir(), !!p?.checkUpdates),
    "packages:install": (p) => task("pkg-install", `Installing ${str(p.source, "source", 500)}`, (log) => s.packages.install(profileDir(), p.source, log)),
    "packages:update": (p) =>
      task("pkg-update", p.source ? `Updating ${p.source}` : "Updating all extensions", (log) =>
        s.packages.update(profileDir(), p.source ? str(p.source, "source", 500) : undefined, log),
      ),
    "packages:remove": (p) => task("pkg-remove", `Removing ${str(p.source, "source", 500)}`, (log) => s.packages.remove(profileDir(), p.source, log)),
    "packages:readme": async (p) => {
      const list = await s.packages.list(profileDir(), false);
      return s.packages.readme(profileDir(), list.find((x) => x.source === p.source)?.installedPath);
    },

    "runtime:check": async () => {
      await s.runtime.latestVersion(true);
      void s.broadcastState();
      return s.runtime.info();
    },
    "runtime:update": (p) => s.updateRuntime(p?.version ? version(p.version) : undefined),
    "runtime:activate": (p) => {
      if (s.updater.busy) throw new Error("Wait for the current pi update to finish.");
      s.runtime.activate(version(p.version));
      void s.broadcastState();
      return s.runtime.info();
    },
    "runtime:changelog": () => s.runtime.changelog(),

    "providers:list": () => s.providers.list(profileDir()),
    "providers:setApiKey": async (p) => {
      const dir = checkedProfileDir(p.profileId);
      await s.providers.setApiKey(dir, token(p.provider, "provider"), p.apiKey == null ? null : str(p.apiKey, "apiKey", 10_000));
      checkedProfileDir(p.profileId);
      // The provider list feeds the LAN allowlist: re-check container networks (restrictions apply now),
      // then restart running pi processes, which keep credentials in memory.
      try {
        await s.sessions.applyContainerConfigToRunning();
      } finally {
        s.sessions.restartRunning();
      }
      return s.providers.list(checkedProfileDir(p.profileId));
    },
    "providers:loginTerminal": (p) => {
      checkedProfileDir(p.profileId);
      return s.startLoginTerminal(token(p.provider, "provider"));
    },
    "providers:models": () => s.providers.models(profileDir()),
    "providers:inventory": (p) => s.providers.inventory(checkedProfileDir(p.profileId)),
    "providers:config": (p) => s.providers.files.snapshot(checkedProfileDir(p.profileId)),
    "providers:backup": (p) => s.providers.files.previous(checkedProfileDir(p.profileId)),
    "providers:validate": (p) => {
      checkedProfileDir(p.profileId);
      s.providers.files.validate(str(p.text, "models.json", 2_000_000));
    },
    "providers:save": async (p) => {
      const dir = checkedProfileDir(p.profileId);
      const selection = p.defaultModel;
      const defaultModel = selection === null ? null : { provider: token(selection.provider, "provider"), model: str(selection.model, "model", 300) };
      const changed = await saveSettings(p.profileId, (dir) =>
        s.providers.files.save(dir, str(p.revision, "revision"), { text: str(p.text, "models.json", 2_000_000), defaultModel }, p.reformat === true),
      );
      await s.sessions.applyContainerConfigToRunning();
      checkedProfileDir(p.profileId);
      if (changed && p.restart === true) s.sessions.restartRunning(true);
      return s.providers.files.snapshot(dir);
    },
    "providers:probe": async (p) => {
      const dir = checkedProfileDir(p.profileId);
      const c = sess().controller(id(p.sessionId));
      const worker = c.toolWorker();
      if (c.meta.runtime !== "container" || !worker || c.currentDriver === "none") throw new Error("Select an active container session first.");
      const provider = token(p.provider, "provider");
      const connection = obj(p.connection);
      if (JSON.stringify(connection).length > 100_000) throw new Error("Connection settings too large.");
      const saved = parseModels(s.providers.files.snapshot(dir).text);
      const result = await probeModels(
        s.podman,
        s.ownerTag,
        worker,
        { ...p, provider, connection, useStoredKey: p.useStoredKey === true },
        dir,
        stringValue(fields(saved?.providers?.[provider]).baseUrl),
      );
      checkedProfileDir(p.profileId);
      if (sess().controller(p.sessionId) !== c || c.toolWorker()?.name !== worker.name) throw new Error("The session stopped during the check.");
      return result;
    },

    "metrics:estimates": () => sess().chatEstimates(),
    "metrics:query": (p) =>
      sess().metricsReport({
        provider: typeof p?.provider === "string" ? p.provider : undefined,
        sinceMs: Number.isFinite(p?.sinceMs) ? p.sinceMs : undefined,
      }),

    "login:write": (p) => s.loginWrite(str(p.data, "data", 100_000)),
    "login:resize": (p) => s.loginResize(Number(p.cols), Number(p.rows)),
    "login:close": () => s.loginClose(),
  };

  for (const channel of IPC_REQUEST_CHANNELS) {
    const handler = h[channel] as (payload: unknown, e: IpcMainInvokeEvent) => unknown;
    ipcMain.handle(channel, async (e, payload) => {
      // The window can paint immediately. No session or profile operation
      // may race startup cleanup. Validate the sender after waiting in case it was replaced.
      if (channel !== "app:recoverWindow") await ready;
      const win = getWindow();
      if (!win || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) throw new Error("Unauthorized sender");
      try {
        return await handler(payload ?? {}, e);
      } catch (err) {
        log.warn(`${channel} failed: ${(err as Error).message}`);
        throw err;
      }
    });
  }
}
