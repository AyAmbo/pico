import { Reader, Checkout, takeTarget, clearTarget } from "./Review";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, ExternalLink, File, FileText, Folder, FolderPlus, HardDrive, Lock, RefreshCw, Trash2, Upload } from "lucide-react";
import type { FileTarget } from "@shared/review";
import type { FileNode, FileRoot, SessionSummary } from "@shared/types";
import { formatBytes, relativeTime } from "@shared/format";
import { call, invoke, pathForFile } from "../../lib/api";
import { confirmDialog, promptDialog } from "../../components/dialogs";
import { Empty, Spinner } from "../../components/primitives";
import { toast } from "../../stores/ui";
import "./files.css";

function folderOf(target: FileTarget) {
  return target.kind === "dir" ? target.rel : target.rel.split("/").slice(0, -1).join("/");
}

export function FilesView({ session }: { session: SessionSummary }) {
  const sid = session.id;
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [target] = useState(() => takeTarget(sid));
  const [root, setRoot] = useState(target?.root.id ?? "workspace");
  const [rel, setRel] = useState(target ? folderOf(target) : "");
  const [nodes, setNodes] = useState<FileNode[] | null>(null);
  const [preview, setPreview] = useState<{ rel: string; name: string; line?: number }>();
  const [revision, refreshGit] = useState(0);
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
    const refresh = () =>
      void invoke("files:roots", { sessionId: sid })
        .then((r) => {
          setRoots((prev) => (JSON.stringify(prev) === JSON.stringify(r) ? prev : r));
          // The selected grant may have been removed — fall back to the workspace.
          if (!r.some((x) => x.id === rootRef.current)) {
            setRoot("workspace");
            setRel("");
            setPreview(undefined);
          }
        })
        .catch(() => setRoots([]));
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [sid, session.policyOverride]);

  const listing = useRef(0);
  const load = useCallback(async () => {
    const request = ++listing.current;
    setNodes(null);
    try {
      const rows = await invoke("files:list", { sessionId: sid, rootId: root, rel });
      if (request === listing.current) setNodes(rows);
    } catch {
      if (request !== listing.current) return;
      toast("error", "Cannot list folder", "The folder moved, was deleted or is no longer shared.");
      setNodes([]);
    }
  }, [sid, root, rel]);

  useEffect(() => {
    void load();
    const next = takeTarget(sid);
    setPreview(next?.kind === "file" ? { rel: next.rel, line: next.line, name: next.rel.split("/").pop() || next.root.label } : undefined);
    clearTarget(sid);
  }, [load, sid, linkTick]);

  // Refresh periodically while the agent works.
  useEffect(() => {
    if (session.status !== "running") return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [session.status, load]);

  const current = roots.find((r) => r.id === root);
  const writable = current?.mode === "rw" && !current.file;
  const crumbs = rel ? rel.split("/") : [];

  const open = async (n: FileNode) => {
    if (n.kind === "dir") {
      setRel(n.rel);
      return;
    }
    setPreview({ rel: n.rel, name: n.name });
  };

  const upload = async (sources: string[]) => {
    if (!sources.length) return;
    const r = await call("files:upload", { sessionId: sid, rootId: root, rel, sources }, "Upload failed");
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
        <span className="grow" />
        <button
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh"
          onClick={() => {
            void load();
            refreshGit((n) => n + 1);
          }}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="btn sm"
          disabled={!writable}
          onClick={async () => {
            const name = await promptDialog({ title: "New folder", placeholder: "folder name", confirmLabel: "Create" });
            if (name?.trim()) {
              await call("files:mkdir", { sessionId: sid, rootId: root, rel: rel ? `${rel}/${name.trim()}` : name.trim() }, "Could not create folder");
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
            const files = await invoke("app:pickFiles", { title: "Add files to the workspace" });
            void upload(files);
          }}
        >
          <Upload size={14} /> Add files
        </button>
        <button className="btn sm" onClick={() => void invoke("files:reveal", { sessionId: sid, rootId: root, rel })}>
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
      {current && <Checkout key={root} id={sid} rootId={root} tick={revision} />}
      <div className="files-main">
        <div className="files-list">
          {!nodes ? (
            <div className="empty">
              <Spinner />
            </div>
          ) : !nodes.length ? (
            <Empty icon={<Folder size={28} />} title="Empty folder">
              {writable && <span>Drop files here to copy them into the workspace.</span>}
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
                      if (
                        await confirmDialog({ title: `Delete ${n.name}?`, message: "It will be deleted permanently.", confirmLabel: "Delete", danger: true })
                      ) {
                        await call("files:delete", { sessionId: sid, rootId: root, rel: n.rel }, "Delete failed");
                        void load();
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
            <div className="row">
              <b className="ellipsis grow">{preview.name}</b>
              <button className="btn xs" onClick={() => setPreview(undefined)}>
                Close
              </button>
              <button className="btn xs" onClick={() => void call("files:saveAs", { sessionId: sid, rootId: root, rel: preview.rel }, "Save failed")}>
                <Download size={13} /> Save as…
              </button>
            </div>
            <Reader
              key={root + ":" + preview.rel + ":" + linkTick}
              id={sid}
              root={current}
              rel={preview.rel}
              line={preview.line}
              editable
              close={() => setPreview(undefined)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
