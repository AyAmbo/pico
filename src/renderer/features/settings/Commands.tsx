import { useEffect, useState } from "react";
import { binding, chord, commands, commandIds, validKey, type Command } from "@shared/appearance";
import { useUi, toast } from "../../stores/ui";
import { useApp, useSettings } from "../../stores/app";
import { chooseView, newSession } from "../../lib/session-setup";
import { Modal } from "../../components/primitives";
import { HOTKEYS } from "../chat/ChatModals";
import { useSideJobs, showJob } from "../session/SideChat";
import { Gallery } from "./Themes";

export const openCommands = () => window.dispatchEvent(new Event("pico-commands"));
const section = (id: Command) => ["files", "chat", "access", "permissions", "container", "terminal"].includes(id);
function run(id: Command) {
  const ui = useUi.getState(),
    app = useApp.getState(),
    s = app.state!.settings,
    route = ui.route;
  const update = app.updateSettings;
  switch (id) {
    case "new":
      void newSession();
      break;
    case "sidebar":
      void update({ sidebarCollapsed: !s.sidebarCollapsed });
      break;
    case "search":
      if (s.sidebarCollapsed) void update({ sidebarCollapsed: false });
      ui.focusSearch();
      break;
    case "cycle":
      void update({ theme: s.theme === "dark" ? "light" : s.theme === "light" ? "system" : "dark" });
      break;
    case "zoomIn":
    case "zoomOut":
    case "resetZoom":
      void update({ uiScale: id === "resetZoom" ? 1 : Math.max(0.75, Math.min(2, Math.round((s.uiScale + (id === "zoomIn" ? 0.1 : -0.1)) * 100) / 100)) });
      break;
    case "next": {
      const list = app.sessions;
      const i = list.findIndex((x) => route.kind === "session" && route.id === x.id);
      const jobs = useSideJobs.getState().jobs;
      const next = [...list.slice(i + 1), ...list.slice(0, i + 1)].find((x) => x.status === "waiting" || jobs[x.id] === "approval");
      if (next && jobs[next.id] === "approval") return showJob(next.id);
      if (!next) return toast("info", "No pending approvals");
      ui.navigate({ kind: "session", id: next.id });
      chooseView(next.id, "chat");
      break;
    }
    case "chat":
    case "files":
    case "permissions":
    case "access":
    case "container":
    case "terminal":
      if (route.kind === "session") {
        if (id === "terminal" || id === "chat") chooseView(route.id, id === "terminal" && ui.viewMode[route.id] !== "terminal" ? "terminal" : "chat");
        else ui.setSessionTab(route.id, id);
      }
      break;
    case "settings":
    case "shortcuts":
    case "providers":
    case "skills":
    case "mcp":
    case "templates":
      ui.navigate({ kind: "page", page: "settings", section: id === "settings" ? "appearance" : id });
      break;
    case "containers":
    case "metrics":
    case "extensions":
    case "profiles":
      ui.navigate({ kind: "page", page: id });
      break;
  }
}
export function Commands() {
  const [modal, show] = useState<"commands" | "theme">();
  const [query, search] = useState("");
  const [index, select] = useState(0);
  const settings = useSettings()!;
  const route = useUi((s) => s.route.kind);
  const items = commandIds.filter(
    (id) => (route === "session" || !section(id)) && (commands[id][0] + " " + binding(id, settings.bindings)).toLowerCase().includes(query.toLowerCase()),
  );
  useEffect(() => {
    if (modal === "commands" && items[index]) document.getElementById("action-" + items[index])?.scrollIntoView({ block: "nearest" });
  }, [query, modal, index]);
  function execute(id: Command) {
    if (id === "palette") {
      search("");
      select(0);
      show("commands");
    } else if (id === "theme") show("theme");
    else {
      show(undefined);
      run(id);
    }
  }
  useEffect(() => {
    const open = () => execute("palette");
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.isComposing) return;
      const key = chord(e);
      if (!key) return;
      const id = commandIds.find((id) => binding(id, useApp.getState().state!.settings.bindings) === key);
      if (!id || (section(id) && useUi.getState().route.kind !== "session")) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat || id.startsWith("zoom")) execute(id);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pico-commands", open);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pico-commands", open);
    };
  }, []);
  if (!modal) return null;
  return (
    <Modal title={modal === "commands" ? "Commands" : "Choose theme"} onClose={() => show(undefined)}>
      {modal === "theme" ? (
        <>
          <div className="row wrap">
            {(["light", "dark", "system"] as const).map((theme) => (
              <button
                key={theme}
                className={"btn " + (theme === settings.theme ? "primary" : "")}
                onClick={() => void useApp.getState().updateSettings({ theme })}
              >
                {theme}
              </button>
            ))}
          </div>
          <Gallery />
        </>
      ) : (
        <>
          <input
            className="input"
            style={{ width: "100%", marginBottom: 8 }}
            data-initial-focus
            placeholder="Search commands"
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls="command-list"
            aria-activedescendant={items[index] ? "action-" + items[index] : undefined}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && items[index]) {
                e.preventDefault();
                execute(items[index]);
              }
              if (items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                const n = (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                select(n);
                document.getElementById("action-" + items[n])?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
          <div id="command-list" role="listbox" aria-label="Commands" style={{ maxHeight: "48vh", overflow: "auto" }}>
            {items.map((id, i) => (
              <button
                id={"action-" + id}
                role="option"
                aria-selected={i === index}
                className="menu-item"
                key={id}
                style={{ width: "100%", background: i === index ? "var(--accent-soft)" : undefined }}
                onClick={() => execute(id)}
              >
                <span className="grow">{commands[id][0]}</span>
                {binding(id, settings.bindings) && <kbd>{binding(id, settings.bindings)}</kbd>}
              </button>
            ))}
            {!items.length && <p>No matching commands</p>}
          </div>
        </>
      )}
    </Modal>
  );
}
export function Shortcuts() {
  const settings = useSettings()!;
  const [q, setQ] = useState("");
  const [editing, edit] = useState<Command>();
  const [error, setError] = useState("");
  const matches = (a: string, b: string) => (a + " " + b).toLowerCase().includes(q.toLowerCase());
  return (
    <div className="card themes">
      <div className="row wrap">
        <input className="input grow" placeholder="Find a shortcut" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn sm" onClick={() => void useApp.getState().updateSettings({ bindings: {} })}>
          Restore defaults
        </button>
      </div>
      {commandIds.map((id) => {
        const key = binding(id, settings.bindings),
          label = commands[id][0];
        return (
          matches(label, key) && (
            <div className="row wrap" key={id} style={{ paddingBlock: 6 }}>
              <span className="grow">{label}</span>
              <button
                aria-label={"Change shortcut for " + label}
                className="btn sm"
                onClick={() => {
                  edit(id);
                  setError("");
                }}
              >
                {key || "Assign"}
              </button>
            </div>
          )
        );
      })}
      <hr />
      {HOTKEYS.filter(([key, label]) => matches(key, label)).map(([key, label]) => (
        <p key={key}>
          <kbd>{key}</kbd> {label}
        </p>
      ))}
      {editing && (
        <Modal title={commands[editing][0]} onClose={() => edit(undefined)}>
          <input
            className="input"
            readOnly
            data-initial-focus
            placeholder="Press Ctrl and a key"
            onKeyDown={(e) => {
              if (e.key === "Escape" || e.key === "Tab" || ["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
              e.preventDefault();
              const key = chord(e);
              if (!validKey(key)) return setError("Use Ctrl with a letter or digit. Editing and recovery shortcuts are reserved.");
              const conflict = commandIds.find((x) => x !== editing && binding(x, settings.bindings) === key);
              if (conflict) return setError("Already used by " + commands[conflict][0]);
              void useApp.getState().updateSettings({ bindings: { ...settings.bindings, [editing]: key } });
              edit(undefined);
            }}
          />
          <p>Include Shift or Alt for more combinations. Esc cancels.</p>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </div>
  );
}
