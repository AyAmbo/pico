import { useCallback, useEffect, useState } from "react";
import { ArrowUpCircle, BookOpen, Download, FolderOpen, Package, Puzzle, RefreshCw, Shield, Trash2 } from "lucide-react";
import type { PackageInfo } from "@shared/types";
import type { PermissionTree } from "@shared/ipc";
import { call, invoke } from "../../lib/api";
import { clickWebLink } from "../../lib/web-links";
import { useUi } from "../../stores/ui";
import { Empty, Modal, Spinner } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { SidebarToggle } from "../sidebar/Sidebar";
import { Markdown } from "../chat/Markdown";
import "./extensions.css";

export function ExtensionsPage() {
  const navigate = useUi((u) => u.navigate);
  const [pkgs, setPkgs] = useState<PackageInfo[] | null>(null);
  const [tree, setTree] = useState<PermissionTree | null>(null);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [readme, setReadme] = useState<{ name: string; text: string | null } | null>(null);

  const load = useCallback(async (checkUpdates = false) => {
    try {
      setPkgs(await invoke("packages:list", { checkUpdates }));
    } catch {
      setPkgs([]);
    }
    void invoke("policy:get", { sessionId: null }).then(setTree);
  }, []);

  useEffect(() => {
    void load(true);
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
      void load(true);
    }
  };

  const install = (location: string, key: "install" | "folder") => {
    const s = location.trim();
    if (!s || busy !== null) return;
    void run(key, async () => {
      const r = await call("packages:install", { source: s }, "Install failed");
      if (r?.ok && key === "install") setSource("");
    });
  };

  const builtins = tree?.inventory.extensions.filter((e) => e.origin === "builtin") ?? [];
  const topLevel = tree?.inventory.extensions.filter((e) => e.origin === "top-level") ?? [];
  const updates = (pkgs ?? []).filter((p) => p.latestVersion && p.installedVersion && p.latestVersion !== p.installedVersion);

  return (
    <>
      <div className="page-head">
        <SidebarToggle />
        <Puzzle size={18} className="accent-text" />
        <h1 className="grow">Extensions</h1>
        <button className="btn sm" onClick={() => void load(true)}>
          <RefreshCw size={14} /> Check for updates
        </button>
        <button
          className="btn sm primary"
          disabled={!pkgs?.length || busy !== null}
          onClick={() => void run("update-all", () => call("packages:update", {}, "Update failed"))}
        >
          <ArrowUpCircle size={14} /> Update all{updates.length ? ` (${updates.length})` : ""}
        </button>
      </div>
      <div className="page">
        <div className="page-inner">
          <div className="card">
            <h3>Install a pi package</h3>
            <p className="sub">
              Packages bundle extensions, skills, prompt templates and themes. Use <code>npm:name</code>, <code>git:github.com/user/repo</code>, an https URL or
              a local path. Installs only affect the active profile.
            </p>
            <p className="sub">
              Have a skill ZIP or SKILL.md?{" "}
              <button className="btn sm" onClick={() => navigate({ kind: "page", page: "settings", section: "skills" })}>
                Open Skills
              </button>{" "}
              <button className="btn sm" onClick={() => navigate({ kind: "page", page: "settings", section: "mcp" })}>
                Open MCP servers
              </button>
            </p>
            <div className="row wrap">
              <input
                className="input grow package-source"
                placeholder="npm:@scope/pi-package or /path/to/extension"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && install(source, "install")}
                aria-label="Package source"
              />
              <button className="btn primary" disabled={!source.trim() || busy !== null} onClick={() => install(source, "install")}>
                {busy === "install" ? <Spinner /> : <Download size={15} />} Install
              </button>
              <button
                className="btn"
                disabled={busy !== null}
                onClick={async () => {
                  const folder = await call("app:pickDirectory", { title: "Select a local Pi extension folder" }, "Could not open folder picker");
                  if (folder) install(folder, "folder");
                }}
              >
                {busy === "folder" ? <Spinner /> : <FolderOpen size={15} />} Install from folder…
              </button>
            </div>
            <p className="sub" style={{ margin: "10px 0 0" }}>
              Pico copies local packages into the profile. Reinstall after editing the source folder, then restart pi in any running session that should use the
              changes.
            </p>
            <p className="sub" style={{ margin: "10px 0 0" }}>
              Browse packages at{" "}
              <a href="https://pi.dev/packages" onClick={clickWebLink}>
                pi.dev/packages
              </a>
              .
            </p>
          </div>

          <div className="section-title">Installed packages</div>
          {!pkgs ? (
            <Spinner />
          ) : !pkgs.length ? (
            <Empty icon={<Package size={28} />} title="No packages installed in this profile" />
          ) : (
            <div className="ext-list">
              {pkgs.map((p) => {
                const hasUpdate = p.latestVersion && p.installedVersion && p.latestVersion !== p.installedVersion;
                return (
                  <div key={p.source} className="ext-card">
                    <div className="ext-icon">
                      <Package size={18} />
                    </div>
                    <div className="grow">
                      <div className="row wrap">
                        <b className="ellipsis">{p.name}</b>
                        {p.installedVersion && <span className="pill">v{p.installedVersion}</span>}
                        {p.pinned && (
                          <span className="pill" title="Install another version to change the pin">
                            Pinned
                          </span>
                        )}
                        {hasUpdate && <span className="pill accent">update: v{p.latestVersion}</span>}
                        {!p.installedPath && <span className="pill warn">not installed</span>}
                        <span className="pill">{p.kind}</span>
                      </div>
                      <div className="ext-src mono ellipsis">{p.source}</div>
                      {p.description && <div className="ext-desc">{p.description}</div>}
                    </div>
                    <div className="ext-actions">
                      <button
                        className="icon-btn"
                        title="Read me"
                        aria-label="Read me"
                        onClick={async () => setReadme({ name: p.name, text: await invoke("packages:readme", { source: p.source }).catch(() => null) })}
                      >
                        <BookOpen size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        title="Permissions"
                        aria-label="Permissions"
                        onClick={() => navigate({ kind: "page", page: "settings", section: "permissions" })}
                      >
                        <Shield size={16} />
                      </button>
                      {p.kind !== "local" && !p.pinned && (
                        <button
                          className="btn sm"
                          disabled={busy !== null}
                          onClick={() => void run(`u:${p.source}`, () => call("packages:update", { source: p.source }, "Update failed"))}
                        >
                          {busy === `u:${p.source}` ? <Spinner /> : <ArrowUpCircle size={14} />} Update
                        </button>
                      )}
                      <button
                        className="icon-btn"
                        title="Remove"
                        aria-label="Remove"
                        disabled={busy !== null}
                        onClick={async () => {
                          if (
                            await confirmDialog({
                              title: `Remove ${p.name}?`,
                              message: "The package and its settings entry are removed from this profile.",
                              confirmLabel: "Remove",
                              danger: true,
                            })
                          )
                            void run(`r:${p.source}`, () => call("packages:remove", { source: p.source }, "Remove failed"));
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {topLevel.length > 0 && (
            <>
              <div className="section-title">Local extensions (agent folder)</div>
              <div className="ext-list">
                {topLevel.map((e) => (
                  <div key={e.id} className="ext-card">
                    <div className="ext-icon">
                      <Puzzle size={18} />
                    </div>
                    <div className="grow">
                      <b>{e.label}</b>
                      <div className="ext-src mono ellipsis">{e.path}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="section-title">Built into pi</div>
          <div className="ext-list">
            {builtins.map((e) => (
              <div key={e.id} className="ext-card">
                <div className="ext-icon">
                  <Puzzle size={18} />
                </div>
                <div className="grow">
                  <b>{e.label}</b>
                  <div className="ext-src mono">{e.id}</div>
                </div>
              </div>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 12.5 }}>
            Enable or disable extensions — and the individual tools they provide — under Settings → Permissions (defaults) or per session in its Permissions
            tab.
          </p>
        </div>
      </div>
      {readme && (
        <Modal title={readme.name} wide onClose={() => setReadme(null)}>
          {readme.text ? <Markdown text={readme.text} /> : <div className="muted">No README found.</div>}
        </Modal>
      )}
    </>
  );
}
