import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, ExternalLink, File, FileText, Folder, FolderPlus, HardDrive, Lock, RefreshCw, Trash2, Upload } from "lucide-react";
import type { FileNode, FileRoot, SessionSummary } from "@shared/types";
import { formatBytes, relativeTime } from "@shared/format";
import { call, invoke, pathForFile } from "../../lib/api";
import { confirmDialog, promptDialog } from "../../components/dialogs";
import { Empty, Spinner } from "../../components/primitives";
import { toast } from "../../stores/ui";
import "./files.css";

export function FilesView({ session }: { session: SessionSummary }) {
  const sid = session.id;
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [root, setRoot] = useState("workspace");
  const [rel, setRel] = useState("");
  const [nodes, setNodes] = useState<FileNode[] | null>(null);
  const [preview, setPreview] = useState<{ node: FileNode; text: string | null; binary: boolean; truncated: boolean; size: number } | null>(null);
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
            setPreview(null);
          }
        })
        .catch(() => setRoots([]));
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [sid, session.policyOverride]);

  const load = useCallback(async () => {
    setNodes(null);
    try {
      setNodes(await invoke("files:list", { sessionId: sid, rootId: root, rel }));
    } catch (err) {
      toast("error", "Cannot list folder", (err as Error).message);
      setNodes([]);
    }
  }, [sid, root, rel]);

  useEffect(() => {
    void load();
    setPreview(null);
  }, [load]);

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
    try {
      const r = await invoke("files:read", { sessionId: sid, rootId: root, rel: n.rel });
      setPreview({ node: n, ...r });
    } catch (err) {
      toast("error", "Cannot open file", (err as Error).message);
    }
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
        <button className="icon-btn" title="Refresh" aria-label="Refresh" onClick={() => void load()}>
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
                className={`file-row${preview?.node.rel === n.rel ? " active" : ""}`}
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
        {preview && (
          <div className="files-preview">
            <div className="row">
              <b className="ellipsis grow">{preview.node.name}</b>
              <span className="muted">{formatBytes(preview.size)}</span>
              <button className="btn xs" onClick={() => void call("files:saveAs", { sessionId: sid, rootId: root, rel: preview.node.rel }, "Save failed")}>
                <Download size={13} /> Save as…
              </button>
            </div>
            {preview.binary ? <div className="muted">Binary file — open it with “Open folder”.</div> : <pre>{preview.text}</pre>}
            {preview.truncated && <div className="muted">Preview truncated.</div>}
          </div>
        )}
      </div>
    </div>
  );
}
