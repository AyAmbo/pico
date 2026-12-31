import { useEffect, useState } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import {
  effectivePico,
  localActions,
  offRule,
  peerActions,
  type LocalAction,
  type Rule,
  type PeerAction,
  type PeerTarget,
  type PicoSettings,
} from "@shared/collaboration";
import type { Decision, PiModel } from "@shared/types";
import { Segmented, Toggle } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { useApp } from "../../stores/app";
import { useCollaboration, changePico } from "../../stores/collaboration";
import { call } from "../../lib/api";

const choices = [
  { value: "deny", label: "Off" },
  { value: "ask", label: "Ask", className: "ask" },
  { value: "allow", label: "Allow", className: "allow" },
] as { value: Decision; label: string; className?: string }[];
type Key = keyof PicoSettings;
type Props = { sessionId: string | null; filter: string; only: boolean };
function DefaultModel({ value, set }: { value: string; set: (value: string) => void }) {
  const [models, setModels] = useState<PiModel[]>([]);
  return (
    <select
      className="select"
      aria-label="Default side model"
      value={value}
      onFocus={() => {
        if (!models.length) void call("providers:models", undefined).then((v) => v && setModels(v));
      }}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">Same as parent</option>
      <option value="diagnostics">Diagnostics only</option>
      {value && value !== "diagnostics" && !models.some((m) => m.provider + "/" + m.id === value) && <option value={value}>{value}</option>}
      {models.map((m) => (
        <option key={m.provider + "/" + m.id} value={m.provider + "/" + m.id}>
          {m.provider}/{m.id}
        </option>
      ))}
    </select>
  );
}
function PromptPreview({ sessionId, profileId, settings }: { sessionId: string | null; profileId: string; settings: PicoSettings }) {
  const [show, setShow] = useState(false),
    [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!show) return;
    let alive = true;
    void call("pico:preview", { profileId, sessionId }).then((text) => {
      if (alive) setPreview(text);
    });
    return () => {
      alive = false;
    };
  }, [show, sessionId, profileId, JSON.stringify(settings)]);
  return (
    <details className="pico-note" onToggle={(e) => setShow(e.currentTarget.open)}>
      <summary>Preview additional instructions</summary>
      {show && (
        <>
          {!sessionId && <div>Example for a new container using the default template.</div>}
          <pre>{preview ?? "Loading…"}</pre>
          {preview ? <span>About {Math.ceil(preview.length / 4)} tokens, excluding tools</span> : preview === "" ? "No additional instructions." : null}
        </>
      )}
    </details>
  );
}
export function PicoPermissions({ sessionId, filter, only }: Props) {
  const p = useCollaboration((s) => s.data),
    sessions = useApp((s) => s.sessions);
  const [scope, setScope] = useState<PeerTarget>("same");
  const [showLog, setLog] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setOpen({});
    setLog(false);
  }, [sessionId]);
  if (!p) return <div className="muted">Loading profile…</div>;
  const v = sessionId ? effectivePico(p, sessionId) : p.defaults;
  const changes = sessionId ? p.overrides[sessionId] : null;
  const patch = async (patch: Partial<PicoSettings>, reset?: Key[]) => changePico({ kind: "policy", sessionId, patch, reset });
  const visible = (key: Key, title: string) => (!only || changes?.[key] !== undefined) && (!filter || (key + " " + title).toLowerCase().includes(filter));
  const reset = (k: Key) =>
    changes?.[k] !== undefined ? (
      <button className="icon-btn sm" title="Reset to profile default" aria-label={"Reset " + k} onClick={() => void patch({}, [k])}>
        <RotateCcw size={13} />
      </button>
    ) : null;
  const row = (k: Key, title: string, control: React.ReactNode, desc?: string) =>
    visible(k, title + " " + (desc ?? "")) ? (
      <div key={k} className={"perm-row" + (changes?.[k] !== undefined ? " over" : "")}>
        <div className="perm-label">
          <span>{title}</span>
          {desc && <span className="perm-desc">{desc}</span>}
        </div>
        {reset(k)}
        {control}
      </div>
    ) : null;
  const toggle = (k: "guide" | "reminder" | "paused" | "disabled" | "includeNetwork" | "includeResources" | "includeSoftware", title: string, desc?: string) =>
    row(k, title, <Toggle label={title} on={v[k]} onChange={(b) => void patch({ [k]: b })} />, desc);
  const allow = async (k: LocalAction, b: Decision) => {
    if (
      b === "allow" &&
      k !== "info" &&
      !(await confirmDialog({
        title: "Allow " + localActions[k] + "?",
        message: "The agent can change this setting without prompting. Changes can affect access, cost or running software.",
        confirmLabel: "Allow",
      }))
    )
      return;
    await patch({ [k]: b });
  };
  const decision = (k: LocalAction) =>
    row(
      k,
      localActions[k],
      k === "folder" ? (
        <Toggle label={localActions[k]} on={v[k] !== "deny"} onChange={(b) => void patch({ folder: b ? "ask" : "deny" })} />
      ) : (
        <Segmented label={localActions[k]} size="sm" value={v[k]} options={choices} onChange={(b) => void allow(k, b)} />
      ),
      k === "folder" ? "You always select the folder." : k === "info" ? "Expose pico_info for live environment details." : undefined,
    );
  const labels = new Map<string, string>([
    ["same", "Current group"],
    ["all", "Entire profile"],
    ...p.groups.map((g) => ["group:" + g.id, "Group · " + g.name] as [string, string]),
    ...sessions.filter((s) => s.id !== sessionId && !s.archived).map((s) => ["session:" + s.id, "Session · " + s.title] as [string, string]),
  ]);
  const target = (r: Rule) => labels.get(r.target) ?? "Unavailable · " + r.target;
  const setRule = async (r: Rule, k: PeerAction, d: Decision) => {
    if (
      d === "allow" &&
      k === "manage" &&
      !(await confirmDialog({
        title: "Allow changes to other sessions?",
        message:
          "This agent can select a different model provider, reasoning level or idle timeout for " + target(r) + ". Future prompts may go to another provider.",
        confirmLabel: "Allow changes",
      }))
    )
      return;
    await patch({
      rules: v.rules.map((x) => (x.target === r.target ? { ...x, [k]: d, ...(k === "send" && d === "deny" ? { steer: "deny" as const } : {}) } : x)),
    });
  };
  const options = [...labels].filter(([key]) => !v.rules.some((r) => r.target === key));
  const selected = options.some(([k]) => k === scope) ? scope : (options[0]?.[0] as PeerTarget);
  const budget = (k: "exchanges" | "tokenBudget" | "costBudget", label: string) =>
    row(
      k,
      label,
      <input
        key={v[k]}
        type="number"
        aria-label={label}
        className="input sm pico-number"
        defaultValue={v[k]}
        min={k === "exchanges" ? 1 : 0}
        step={k === "costBudget" ? 0.01 : 1}
        onBlur={(e) => {
          if (e.target.value && e.target.validity.valid && Number(e.target.value) !== v[k]) void patch({ [k]: Number(e.target.value) });
        }}
      />,
    );
  const section = (name: string, summary: string, body: React.ReactNode) => {
    const expanded = !!open[name] || !!filter || only;
    return (
      <section className="perm-section pico-section">
        <button className="pico-heading" aria-expanded={expanded} onClick={() => setOpen({ ...open, [name]: !expanded })}>
          <ChevronRight size={15} />
          <strong>{name}</strong>
          <span className="muted">{summary}</span>
        </button>
        {expanded && <div>{body}</div>}
      </section>
    );
  };
  const local = (Object.keys(localActions) as LocalAction[]).filter((k) => k !== "info");
  const count = local.filter((k) => v[k] !== "deny").length;
  const logs = p.audit.filter((e) => !sessionId || e.from === sessionId || e.to === sessionId);
  const describe = (id: string) => sessions.find((s) => s.id === id)?.title ?? id;
  return (
    <>
      {p.untrusted && <div className="banner warn">Pico access is off because this profile’s permissions were not verified on this computer.</div>}
      {(v.disabled || visible("disabled", "Pause all Pico access")) && (
        <div className="perm-row">
          <div className="perm-label">
            <span>Pause all Pico access</span>
            <span className="perm-desc">Suspend agent tools, guidance and messages while keeping the settings below.</span>
          </div>
          {reset("disabled")}
          <Toggle label="Pause all Pico access" on={v.disabled} onChange={(disabled) => void patch({ disabled })} />
        </div>
      )}
      {!v.disabled && (
        <>
          {section(
            "Agent awareness",
            v.guide || v.info !== "deny" ? "Enabled" : "Off",
            <>
              {toggle("guide", "Read-only session guide", "Storage, tools and help. In containers, use read on /pico/policy/info/README.md.")}
              {v.guide && (
                <>
                  {toggle("reminder", "Short reminder", "Include a link and storage advice with each run.")}
                  {toggle("includeSoftware", "Include configured software", "Template packages and remembered APT packages.")}
                  {toggle("includeNetwork", "Include network mode")}
                  {toggle("includeResources", "Include resource limits and idle timeout")}
                  {!only && !filter && <PromptPreview sessionId={sessionId} profileId={p.profileId} settings={v} />}
                </>
              )}
              {decision("info")}
            </>,
          )}
          {section("Manage this session", count ? count + " enabled" : "Off", local.map(decision))}
          {section(
            "Other sessions",
            v.paused ? "Paused" : v.rules.length ? (v.rules.length === 1 ? "1 rule" : v.rules.length + " rules") : "Off",
            <>
              {visible("rules", "discover read communicate send manage steer steering other sessions groups " + v.rules.map(target).join(" ")) && (
                <>
                  <div className="pico-note">
                    Outgoing access only. The first matching scope wins in this order — individual session, named group, current group, entire profile. All
                    other access is off. Pico asks before sending across different environments or to an agent with extra access.{" "}
                    {sessionId && "Editing this list replaces the profile rules for this session."} {reset("rules")}
                  </div>
                  {v.rules.map((r) => (
                    <details key={r.target} className="pico-rule" open={v.rules.length === 1 || !!filter || !!only || r.target === scope}>
                      <summary>
                        <strong>{target(r)}</strong> · {Object.keys(peerActions).filter((k) => r[k as PeerAction] !== "deny").length} enabled
                      </summary>
                      <div className="row wrap">
                        <span className="muted grow">Outgoing access</span>
                        <button className="btn xs" onClick={() => void patch({ rules: v.rules.filter((x) => x !== r) })}>
                          Remove
                        </button>
                      </div>
                      {(Object.keys(peerActions) as PeerAction[])
                        .filter((k) => k !== "steer" || r.send !== "deny")
                        .map((k) => (
                          <div className="perm-row" key={k}>
                            <div className="perm-label">
                              <span>{peerActions[k]}</span>
                              {k === "send" && (
                                <span className="perm-desc">
                                  {r.send === "deny"
                                    ? "Enable follow-ups to configure optional steering."
                                    : "Send follow-ups after the recipient finishes working."}
                                </span>
                              )}
                              {k === "steer" && (
                                <span className="perm-desc">Send urgent corrections before the next model step. Running tools finish first.</span>
                              )}
                            </div>
                            <Segmented
                              size="sm"
                              label={peerActions[k] + " · " + target(r)}
                              value={r[k]}
                              options={choices}
                              onChange={(d) => void setRule(r, k, d)}
                            />
                          </div>
                        ))}
                    </details>
                  ))}
                  {selected && (
                    <div className="row wrap pico-add">
                      <select className="select grow" aria-label="Access scope" value={selected} onChange={(e) => setScope(e.target.value as PeerTarget)}>
                        {options.map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <button
                        className="btn sm"
                        onClick={() => {
                          setScope(selected);
                          void patch({ rules: [...v.rules, offRule(selected)] });
                        }}
                      >
                        Add rule
                      </button>
                    </div>
                  )}
                </>
              )}
              {toggle("paused", "Pause messaging", "Pause incoming and outgoing messages without stopping the agent.")}
              {row(
                "loop",
                "Exchange limit",
                <Segmented
                  size="sm"
                  label="Exchange limit"
                  value={v.loop}
                  options={[
                    { value: "off", label: "Off" },
                    { value: "warn", label: "Warn" },
                    { value: "pause", label: "Pause" },
                  ]}
                  onChange={(loop) => void patch({ loop })}
                />,
              )}
              {v.loop !== "off" && budget("exchanges", "Messages before " + (v.loop === "warn" ? "warning" : "pause"))}
              {budget("tokenBudget", "Token budget")}
              {budget("costBudget", "Cost budget (USD)")}
              <div className="pico-note">
                Zero disables a budget. Limits check reported usage since the first outgoing message in this app run. They pause new messages only.
              </div>
              {sessionId && (v.paused || (!only && !filter)) && (
                <button className="btn sm" onClick={() => void changePico({ kind: "resume", sessionId })}>
                  Resume & reset counters
                </button>
              )}
            </>,
          )}
        </>
      )}
      {row(
        "sideModel",
        "Side chat",
        <DefaultModel value={v.sideModel} set={(sideModel) => void patch({ sideModel })} />,
        "Only starts when you ask a side question.",
      )}
      {!!logs.length && !only && !filter && (
        <>
          <button className="btn sm" onClick={() => setLog(!showLog)}>
            {showLog ? "Hide" : "Show"} activity · {logs.length}
          </button>
          {showLog && (
            <div className="pico-log">
              {logs.map((l, i) => (
                <div key={i}>
                  {new Date(l.at).toLocaleString()} · <b>{describe(l.from)}</b>
                  {l.to && l.to !== l.from ? " → " + describe(l.to) : ""} · {l.action}
                  {l.approval === "once" ? " · Approved once" : l.approval === "auto" ? " · Automatic" : ""}
                  <div className="muted">{l.detail}</div>
                  {l.to && l.undoIdle && logs.find((e) => e.to === l.to && e.action === "idle") === l && (
                    <button className="btn xs" onClick={() => void changePico({ kind: "undoIdle", at: l.at, sessionId: l.to! })}>
                      Restore {l.undoIdle.from} min timeout
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
