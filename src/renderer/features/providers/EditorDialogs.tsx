import { useState } from "react";
import { Braces, Copy, Plus, Server } from "lucide-react";
import {
  formatted,
  parseModels,
  parseObject,
  redacted,
  validateLimits,
  type ModelConfig,
  type ProviderConfig,
  type ModelDefault,
  type ModelSnapshot,
} from "@shared/model-config";
import { Modal, Spinner } from "../../components/primitives";
import { copyText } from "../../lib/api";
import { useApp } from "../../stores/app";
import {
  catalogChoices,
  configWarnings,
  copySettings,
  differences,
  matchesModel,
  replaceProvider,
  uniqueId,
  type Change,
  type Inventory,
  type Row,
} from "./editor";

const presets = [
  ["LM Studio", "lmstudio", 1234],
  ["vLLM", "vllm", 8000],
  ["Ollama", "ollama", 11434],
  ["Custom endpoint", "custom", 0],
] as const;
export function AddProvider({
  inventory,
  ids,
  select,
  onClose,
}: {
  inventory?: Inventory;
  ids: string[];
  select: (id: string, cfg?: ProviderConfig) => void;
  onClose: () => void;
}) {
  const [query, filter] = useState("");
  const choices = catalogChoices(inventory).filter((p) => (p.id + " " + p.name).toLowerCase().includes(query.toLowerCase()));
  return (
    <Modal title="Add provider" onClose={onClose} className="provider-dialog">
      <div className="model-grid">
        {presets.map(([label, id, port]) => (
          <button
            key={id}
            className="btn"
            onClick={() =>
              select(uniqueId(id, ids), {
                api: "openai-completions",
                ...(port ? { baseUrl: "http://host.containers.internal:" + port + "/v1", apiKey: "local" } : {}),
                models: [],
              })
            }
          >
            <Server size={15} />
            {label}
          </button>
        ))}
      </div>
      <p className="model-hint">Local presets use a placeholder key and the Podman host address. Check the port and authentication for your server.</p>
      <h3>Pi providers</h3>
      <input
        type="search"
        className="input"
        placeholder="Search provider catalog"
        aria-label="Search provider catalog"
        value={query}
        onChange={(ev) => filter(ev.target.value)}
      />
      {!inventory ? (
        <Spinner />
      ) : (
        <div className="model-options">
          {choices.map((p) => (
            <button className="provider-option" key={p.id} onClick={() => select(p.id)}>
              <b>{p.name}</b>
              <small>{p.id}</small>
            </button>
          ))}
          {!choices.length && <p>No matching providers.</p>}
        </div>
      )}
    </Modal>
  );
}

export function JsonEditor({
  text,
  provider,
  onClose,
  onApply,
}: {
  text: string;
  provider?: string;
  onClose: () => void;
  onApply: (doc: ModelConfig) => void;
}) {
  const [draft, setDraft] = useState(text);
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState("");
  let safe = "";
  try {
    safe = formatted(redacted(parseObject(draft)));
  } catch {
    /* Never render a broken document unmasked by default. */
  }
  function apply(format: boolean) {
    try {
      if (format) {
        setDraft(formatted(parseObject(draft)));
        setError("");
        return;
      }
      const doc = provider ? parseModels(formatted({ providers: { [provider]: parseObject(draft) } })) : parseModels(draft);
      validateLimits(doc);
      onApply(doc);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal
      wide
      className="provider-dialog"
      title={provider ? provider + " · JSON" : "models.json"}
      icon={<Braces size={16} />}
      onClose={onClose}
      footer={
        <>
          <button className="btn sm" disabled={!safe} onClick={() => void copyText(safe)}>
            <Copy size={14} />
            Copy redacted
          </button>
          {!edit ? (
            <button className="btn sm" onClick={() => setEdit(true)}>
              Reveal &amp; edit
            </button>
          ) : (
            <>
              <button className="btn sm" onClick={() => apply(true)}>
                Format
              </button>
              <button className="btn sm primary" onClick={() => apply(false)}>
                Apply to draft
              </button>
            </>
          )}
        </>
      }
    >
      <p className="model-hint">
        {edit ? "Secrets are visible. Changes go to the draft for review." : "Keys and headers are masked. Check for private details before sharing."}
      </p>
      <textarea
        className="textarea mono model-json"
        rows={17}
        aria-label="models.json"
        spellCheck={false}
        readOnly={!edit}
        value={edit ? draft : safe || "This file needs repair. Reveal the original to edit it."}
        onChange={(ev) => {
          setDraft(ev.target.value);
          setError("");
        }}
      />
      {error && (
        <div role="alert" className="warn-text">
          {error}
        </div>
      )}
    </Modal>
  );
}

function Changes({ changes }: { changes: Change[] }) {
  const [more, setMore] = useState(false);
  return (
    <div className="model-diff">
      {changes.slice(0, more ? undefined : 60).map((change, i) => (
        <div key={i}>
          <small>{change.path}</small>
          <div>
            <span>{change.from}</span> → <b>{change.to}</b>
          </div>
        </div>
      ))}
      {changes.length > 60 && !more && (
        <button className="btn sm" onClick={() => setMore(true)}>
          Show all {changes.length} changes
        </button>
      )}
    </div>
  );
}
export function Bulk({
  provider,
  source,
  rows,
  done,
  onClose,
}: {
  provider: ProviderConfig;
  source: Row;
  rows: Row[];
  done: (p: ProviderConfig) => void;
  onClose: () => void;
}) {
  const [ids, setIds] = useState<string[]>([]),
    [keys, setKeys] = useState<string[]>([]);
  const [query, filter] = useState("");
  const matching = rows.filter((r) => r.key !== source.key && r.type === source.type && matchesModel(r, query.toLowerCase()));
  const choices = { cost: "Base prices", input: "Input types", reasoning: "Reasoning", contextWindow: "Context window", maxTokens: "Max output" };
  const sample = { ...source.base, ...source.value };
  const updated = copySettings(
    provider,
    rows.filter((r) => ids.includes(r.key)),
    source,
    keys,
  );
  const diff = differences(provider, updated, "Models");
  function check(k: string, label: string, list: string[], set: (v: string[]) => void) {
    return (
      <label key={k} className="model-check">
        <input type="checkbox" checked={list.includes(k)} onChange={(ev) => set(ev.target.checked ? [...list, k] : list.filter((x) => x !== k))} />
        {label}
      </label>
    );
  }
  return (
    <Modal
      className="provider-dialog"
      title={"Copy from " + source.id}
      onClose={onClose}
      footer={
        <>
          <button className="btn sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn sm primary" disabled={!diff.length} onClick={() => done(updated)}>
            Apply to draft ({ids.length})
          </button>
        </>
      }
    >
      <div className="model-grid">
        {Object.entries(choices)
          .filter(([k]) => sample[k] !== undefined)
          .map(([k, label]) => check(k, label, keys, setKeys))}
      </div>
      <p className="model-hint">Choose fields and destination models in this provider. Tiered rates and credentials stay separate.</p>
      <input className="input" type="search" placeholder="Filter destination models" value={query} onChange={(ev) => filter(ev.target.value)} />
      <div className="model-options">{matching.map((r) => check(r.key, r.id, ids, setIds))}</div>
      <Changes changes={diff} />
    </Modal>
  );
}

function compare(snapshot: ModelSnapshot, doc: ModelConfig, def: ModelDefault) {
  let before: ModelConfig;
  try {
    before = parseModels(snapshot.text);
  } catch {
    return [{ path: "models.json", from: "Unreadable", to: "Repaired" }];
  }
  return [...differences(before, doc), ...differences(snapshot.defaultModel, def, "New sessions")];
}

export function Review({
  doc,
  original,
  selection,
  inventory,
  onClose,
  save,
  busy,
  conflict,
  reload,
}: {
  doc: ModelConfig;
  original: ModelSnapshot;
  selection: ModelDefault;
  inventory?: Inventory;
  onClose: () => void;
  save: (restart: boolean) => void;
  busy: boolean;
  conflict?: ModelSnapshot;
  reload: () => void;
}) {
  const [restart, setRestart] = useState(false);
  const sessions = useApp((s) => s.sessions);
  const running = sessions.filter((s) => s.driver !== "none");
  const changes = compare(conflict ?? original, doc, selection);
  if (!changes.length) changes.push({ path: "models.json", from: "Original formatting", to: "Formatted JSON" });
  const modelEdits = changes.some((c) => !c.path.startsWith("New sessions"));
  const warnings = configWarnings(doc, inventory);
  if (
    selection &&
    inventory &&
    !doc.providers[selection.provider]?.models?.some((m) => m.id === selection.model && (!m.type || m.type === "chat")) &&
    !inventory.catalog.some((m) => m.provider === selection.provider && m.type === "chat" && m.id === selection.model) &&
    !inventory.available?.some((m) => m.provider === selection.provider && m.id === selection.model)
  )
    warnings.push("The default model for new sessions is missing. Check the selection before saving.");
  const used = sessions.filter((s) => s.model && changes.some((c) => c.path.startsWith("providers / " + s.model!.split("/")[0] + " / ")));
  if (/"\s*:\s*"!/.test(JSON.stringify(doc))) warnings.push("A command-backed value can run code in pi. Only use trusted commands.");
  return (
    <Modal
      title={conflict ? "File changed outside pico" : "Review changes"}
      onClose={() => {
        if (!busy) onClose();
      }}
      className="provider-dialog"
      wide
      footer={
        <>
          <button className="btn sm" disabled={busy} onClick={onClose}>
            Back to draft
          </button>
          {conflict ? (
            <button className="btn sm" onClick={reload}>
              Load disk version
            </button>
          ) : (
            <button className="btn primary sm" disabled={busy} onClick={() => save(restart)}>
              {busy ? <Spinner /> : null}Save changes
            </button>
          )}
        </>
      }
    >
      {conflict && (
        <div className="banner warn">
          The changes below compare your draft with the latest file. Save is blocked to protect external edits. Loading the disk version discards your draft.
        </div>
      )}
      {warnings.map((w, i) => (
        <div key={i} className="banner warn">
          {w}
        </div>
      ))}
      <Changes changes={changes} />
      {used.length > 0 && (
        <p className="model-hint">
          Sessions using edited providers · {used.map((s) => s.title).join(", ")}. Renaming or removing IDs can affect their saved selections.
        </p>
      )}
      {running.length > 0 && (
        <div className="model-impact">
          <strong>Active sessions ({running.length})</strong>
          <p>{running.map((s) => s.title).join(", ")}</p>
          <p className="model-hint">
            Network restrictions apply immediately and may interrupt work. A network change can replace the container. Other model changes take effect when pi
            restarts.
          </p>
          {modelEdits && (
            <label className="model-check">
              <input type="checkbox" checked={restart} onChange={(ev) => setRestart(ev.target.checked)} />
              Restart pi when each session is idle
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}
