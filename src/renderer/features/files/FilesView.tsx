import { Reader, Checkout, takeTarget, clearTarget, openInFiles } from "./Review";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Download, ExternalLink, File, FileText, Folder, FolderPlus, HardDrive, Lock, RefreshCw, Trash2, Upload } from "lucide-react";
import type { FileScope, GroupFileScope } from "@shared/ipc";
import { sharedWorkspace } from "@shared/collaboration";
import { useCollaboration } from "../../stores/collaboration";
import type { FileTarget } from "@shared/review";
import type { FileNode, FileRoot, SessionSummary } from "@shared/types";
import { formatBytes, relativeTime } from "@shared/format";
import { call, invoke, pathForFile } from "../../lib/api";
import { confirmDialog, promptDialog } from "../../components/dialogs";
import { Empty, Spinner } from "../../components/primitives";
import { toast } from "../../stores/ui";
import { discardDrafts, fileKey, fileScopeKey, useDraftSession, useFileDrafts } from "./file-drafts";
import "./files.css";

function folderOf(target: FileTarget) {
  return target.kind === "dir" ? target.rel : target.rel.split("/").slice(0, -1).join("/");
}

function UnsavedFiles({ id, roots }: { id: string; roots: FileRoot[] }) {
  const session = useDraftSession(id);
  const drafts = useFileDrafts();
  const available = [...drafts.values()].filter(
    (d) => d.session === session && roots.some((r) => r.id === d.root.id && r.hostPath === d.root.hostPath && r.mode === "rw"),
  );
  if (!available.length) return null;
  return (
    <select
      className="select sm unsaved-files"
      aria-label="Unsaved files"
      value=""
      onChange={(e) => {
        const draft = available[Number(e.target.value)];
        if (draft) openInFiles(id, { root: draft.root, rel: draft.rel, line: 1, kind: "file" });
      }}
    >
      <option value="" disabled>
        Unsaved ({available.length})
      </option>
      {available.map((d, i) => (
        <option key={i} value={i}>
          {d.root.agentPath}/{d.rel}
        </option>
      ))}
    </select>
  );
}

export function FilesView({ session, group }: { session: SessionSummary; group?: never } | { session?: never; group: GroupFileScope }) {
  const source = useMemo<FileScope>(() => group ?? { sessionId: session!.id }, [group?.profileId, group?.groupId, session?.id]);
  const sid = fileScopeKey(source);
  const primary = group ? "shared-" + group.groupId : "workspace";
  const shared = useCollaboration((s) => (session && s.data ? JSON.stringify(sharedWorkspace(s.data, session)) : undefined));
  const scope = useDraftSession(sid);
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [target] = useState(() => takeTarget(sid));
  const [root, setRoot] = useState(target?.root.id ?? primary);
  const [rel, setRel] = useState(target ? folderOf(target) : "");
  const [nodes, setNodes] = useState<FileNode[] | null>(null);
  const [preview, setPreview] = useState<{ rel: string; name: string; line?: number }>();
  const [revision, refreshGit] = useState(0);
  const [readTick, refreshReader] = useState(0);
  const [linkTick, follow] = useState(0);
  useEffect(() => {
    function jump() {
      const dest = takeTarget(sid);
      if (!dest) return;
      setRoot(dest.root.id);
      setRel(folderOf(dest));
      follow((n) => n + 1);
    }
    window.addEventListener("pico-open-file", jump);
    return () => window.removeEventListener("pico-open-file", jump);
  }, [sid]);
  const [drag, setDrag] = useState(false);

  // Roots change with grants (session or inherited profile defaults): refresh on a short interval.
  const rootRef = useRef(root);
  rootRef.current = root;
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void invoke("files:roots", source)
        .then((r) => {
          if (!active) return;
          setRoots((prev) => (JSON.stringify(prev) === JSON.stringify(r) ? prev : r));
          // The selected grant may have been removed — fall back to the workspace.
          if (!r.some((x) => x.id === rootRef.current)) {
            setRoot(primary);
            setRel("");
            setPreview(undefined);
          }
        })
        .catch(() => {
          if (active) setRoots([]);
        });
    refresh();
    const t = setInterval(refresh, 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [source, primary, session?.policyOverride, shared]);

  const listing = useRef(0);
  const load = useCallback(async () => {
    const request = ++listing.current;
    try {
      const rows = await invoke("files:list", { ...source, rootId: root, rel });
      if (request === listing.current) setNodes(rows);
    } catch {
      if (request !== listing.current) return;
      toast("error", "Cannot list folder", "The folder moved, was deleted or is no longer shared.");
      setNodes([]);
    }
  }, [source, root, rel]);

  useEffect(() => {
    setNodes(null);
    void load();
    const next = takeTarget(sid);
    setPreview(next?.kind === "file" ? { rel: next.rel, line: next.line, name: next.rel.split("/").pop() || next.root.label } : undefined);
    clearTarget(sid);
  }, [load, sid, linkTick]);

  function refresh() {
    void load();
    refreshGit((n) => n + 1);
    refreshReader((n) => n + 1);
  }

  // Refresh periodically while the agent works.
  useEffect(() => {
    if (session?.status !== "running" && !root.startsWith("shared-")) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [session?.status, root, load]);

  const current = roots.find((r) => r.id === root);
  const buffer = useFileDrafts((m) => (current?.mode === "rw" && preview ? m.get(fileKey(scope, current, preview.rel)) : undefined));
  // Compare metadata from the listing instead of loading large images on
  // every poll. An unsaved buffer retains its own original text.
  const previous = useRef<FileNode | undefined>(undefined);
  useEffect(() => {
    if (!nodes || !current || !preview) {
      previous.current = undefined;
      return;
    }
    const node = nodes.find((n) => n.rel === preview.rel);
    const old = previous.current;
    previous.current = node;
    if (!old || old.rel !== preview.rel) return;
    if (!node && !useFileDrafts.getState().has(fileKey(scope, current, preview.rel))) setPreview(undefined);
    else if (!node || node.mtime !== old.mtime || node.size !== old.size) refreshReader((n) => n + 1);
  }, [nodes, current, preview, scope]);
  const writable = current?.mode === "rw" && !current.file;
  const crumbs = rel ? rel.split("/") : [];

  const open = async (n: FileNode) => {
    if (n.kind === "dir") {
      setRel(n.rel);
      return;
    }
    if (preview?.rel === n.rel) refreshReader((n) => n + 1);
    else setPreview({ rel: n.rel, name: n.name });
  };

  const upload = async (sources: string[]) => {
    if (!sources.length) return;
    const r = await call("files:upload", { ...source, rootId: root, rel, sources }, "Upload failed");
    if (r?.ok) {
      toast("success", `Copied ${sources.length} item(s)`);
      void load();
    }
  };

  return (
    <div
      className={`files${drag ? " drag" : ""}`}
      onDragOver={(e) => {
        if (writable && e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        void upload([...e.dataTransfer.files].map((f) => pathForFile(f)).filter(Boolean));
      }}
    >
      <div className="files-top">
        <div className="files-roots">
          {roots.map((r) => (
            <button
              key={r.id}
              className={`tab${r.id === root ? " on" : ""}`}
              onClick={() => (setRoot(r.id), setRel(""))}
              title={`${r.hostPath} → ${r.agentPath}`}
            >
              {r.id === "workspace" ? <HardDrive size={14} /> : <Folder size={14} />}
              {r.label}
              {r.mode === "ro" && <Lock size={12} />}
            </button>
          ))}
        </div>
        <UnsavedFiles id={sid} roots={roots} />
        <span className="grow" />
        <button className="icon-btn" title="Refresh" aria-label="Refresh" onClick={refresh}>
          <RefreshCw size={16} />
        </button>
        <button
          className="btn sm"
          disabled={!writable}
          onClick={async () => {
            const name = await promptDialog({ title: "New folder", placeholder: "folder name", confirmLabel: "Create" });
            if (name?.trim()) {
              await call("files:mkdir", { ...source, rootId: root, rel: rel ? `${rel}/${name.trim()}` : name.trim() }, "Could not create folder");
              void load();
            }
          }}
        >
          <FolderPlus size={14} /> Folder
        </button>
        <button
          className="btn sm"
          disabled={!writable}
          onClick={async () => {
            const files = await invoke("app:pickFiles", { title: "Add files to the current folder" });
            void upload(files);
          }}
        >
          <Upload size={14} /> Add files
        </button>
        <button className="btn sm" onClick={() => void invoke("files:reveal", { ...source, rootId: root, rel })}>
          <ExternalLink size={14} /> Open folder
        </button>
      </div>
      <div className="crumbs">
        <button onClick={() => setRel("")}>{current?.agentPath ?? "/"}</button>
        {crumbs.map((c, i) => (
          <span key={i} className="row" style={{ gap: 2 }}>
            <ChevronRight size={13} className="muted" />
            <button onClick={() => setRel(crumbs.slice(0, i + 1).join("/"))}>{c}</button>
          </span>
        ))}
      </div>
      {current && <Checkout key={root} source={source} rootId={root} tick={revision} />}
      <div className="files-main">
        <div className="files-list">
          {!nodes ? (
            <div className="empty">
              <Spinner />
            </div>
          ) : !nodes.length ? (
            <Empty icon={<Folder size={28} />} title="Empty folder">
              {writable && <span>Drop files here to copy them into this folder.</span>}
            </Empty>
          ) : (
            nodes.map((n) => (
              <div
                key={n.rel}
                className={`file-row${preview?.rel === n.rel ? " active" : ""}`}
                onClick={() => void open(n)}
                onKeyDown={(e) => e.key === "Enter" && void open(n)}
                role="button"
                tabIndex={0}
              >
                {n.kind === "dir" ? (
                  <Folder size={15} className="f-dir" />
                ) : /\.(md|txt|json|ts|js|py|rs|go|ya?ml|toml|sh|css|html)$/i.test(n.name) ? (
                  <FileText size={15} />
                ) : (
                  <File size={15} />
                )}
                <span className="ellipsis grow">{n.name}</span>
                <span className="muted f-size">{n.kind === "dir" ? "" : formatBytes(n.size)}</span>
                <span className="muted f-time">{n.mtime ? relativeTime(n.mtime) : ""}</span>
                {writable && (
                  <button
                    className="icon-btn sm f-del"
                    aria-label={`Delete ${n.name}`}
                    onClick={async (e) => {
                      e.stopPropagation();
                      const dirty = [...useFileDrafts.getState().values()].filter(
                        (d) =>
                          d.session === scope &&
                          d.root.id === root &&
                          d.root.hostPath === current?.hostPath &&
                          (d.rel === n.rel || d.rel.startsWith(n.rel + "/")),
                      );
                      const loss = dirty.length ? "This will permanently delete the item and discard its unsaved edits." : "It will be deleted permanently.";
                      const message = root.startsWith("shared-") ? "This affects everyone using the group workspace. " + loss : loss;
                      if (!(await confirmDialog({ title: `Delete ${n.name}?`, message, confirmLabel: "Delete", danger: true }))) return;
                      const deleted = await call("files:delete", { ...source, rootId: root, rel: n.rel }, "Delete failed");
                      if (deleted?.ok) {
                        discardDrafts(dirty);
                        setPreview((p) => (p?.rel === n.rel ? undefined : p));
                        refresh();
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
        {preview && current && (
          <div className="files-preview">
            <div className="row wrap">
              <b className="ellipsis grow" title={preview.name}>
                {preview.name}
              </b>
              <button className="icon-btn sm preview-refresh" aria-label="Refresh file" title="Refresh file" onClick={refresh}>
                <RefreshCw size={15} />
              </button>
              <button className="btn xs" onClick={() => setPreview(undefined)}>
                Close
              </button>
              {buffer && (
                <button
                  className="btn xs"
                  onClick={() => void call("files:saveAs", { ...source, rootId: root, rel: preview.rel, draft: buffer.text }, "Save failed")}
                >
                  Save draft as…
                </button>
              )}
              <button className="btn xs" onClick={() => void call("files:saveAs", { ...source, rootId: root, rel: preview.rel }, "Save failed")}>
                <Download size={13} /> {buffer ? "Download disk copy…" : "Save as…"}
              </button>
            </div>
            <Reader
              key={root + ":" + preview.rel + ":" + linkTick}
              source={source}
              root={current}
              rel={preview.rel}
              line={preview.line}
              editable
              refresh={readTick}
              onSaved={() => {
                void load();
                refreshGit((n) => n + 1);
              }}
              close={() => setPreview(undefined)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
