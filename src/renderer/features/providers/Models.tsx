import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Star } from "lucide-react";
import { type ModelEntry, stringValue, withoutSecrets, type ModelDefault, type ModelKind, type ProviderConfig } from "@shared/model-config";
import { confirmDialog } from "../../components/dialogs";
import { Modal } from "../../components/primitives";
import { Bulk } from "./EditorDialogs";
import { ModelForm } from "./ModelForm";
import { changeRow, matchesModel, modelTypes, newModel, uniqueId, type Row } from "./editor";

export function NewModel({ existing, done, onClose }: { existing: Row[]; done: (id: string, type: ModelKind) => void; onClose: () => void }) {
  const [type, setType] = useState<ModelKind>("chat"),
    [id, setId] = useState("");
  const duplicate = existing.some((r) => r.id === id.trim() && r.type === type);
  return (
    <Modal
      title="Add model"
      onClose={onClose}
      className="provider-dialog"
      footer={
        <>
          <button className="btn sm" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary sm" disabled={duplicate || !id.trim()} onClick={() => done(id.trim(), type)}>
            Add to draft
          </button>
        </>
      }
    >
      <label className="model-field">
        Type
        <select className="select" value={type} onChange={(ev) => setType(ev.target.value as ModelKind)}>
          {Object.entries(modelTypes).map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="model-field">
        Model ID
        <input
          className="input"
          data-initial-focus
          autoComplete="off"
          placeholder="ID expected by the server"
          value={id}
          onChange={(ev) => setId(ev.target.value)}
        />
      </label>
      <p className="model-hint">
        {duplicate
          ? "This ID already exists. Edit the existing model or its overrides."
          : type === "chat"
            ? "For a model that can read screenshots, choose Chat and enable image input."
            : "This type needs its own API and does not appear in the chat picker."}
      </p>
    </Modal>
  );
}

function stats(row: Row) {
  const values = { ...row.base, ...row.value };
  const format = (k: string) => (typeof values[k] === "number" ? values[k].toLocaleString("en-US") : null);
  const ctx = format("contextWindow"),
    out = format("maxTokens");
  return (
    [
      ctx && ctx + " context",
      out && out + " output",
      row.type !== "chat" && modelTypes[row.type],
      row.index === undefined && (Object.keys(row.value).length ? "Overrides" : "Catalog"),
    ]
      .filter(Boolean)
      .join(" · ") || "Pi defaults"
  );
}

type Props = {
  provider: string;
  p: ProviderConfig;
  rows: Row[];
  selection: ModelDefault;
  select: (d: ModelDefault) => void;
  update: (cfg: ProviderConfig) => void;
  query: string;
  expanded: string;
  expand: (key: string) => void;
  add: () => void;
  known: boolean;
  loading: boolean;
};
export function Models({ provider, p, rows, selection, select, update, query, expanded, expand, add, known, loading }: Props) {
  const [bulk, setBulk] = useState<Row>();
  const [count, setCount] = useState(40);
  const filtered = rows.filter((row) => matchesModel(row, query));
  const visible = filtered.slice(0, Math.max(count, filtered.findIndex((r) => r.key === expanded) + 1));
  useEffect(() => {
    if (expanded) document.querySelector(".model-entry.expanded")?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  function duplicate(row: Row) {
    const id = uniqueId(
      row.id + "-copy",
      rows.map((r) => r.id),
    );
    const inherited = { ...row.base };
    for (const k of ["provider", "available", "type", "id"]) delete inherited[k];
    const next: ModelEntry = { ...newModel(row.type, id), ...withoutSecrets(inherited), ...withoutSecrets(row.value), id };
    if (row.type === "chat" && next.api === p.api) delete next.api;
    const models = [...(p.models ?? []), next];
    update({ ...p, models });
    expand("model-" + (models.length - 1));
    setCount(Math.max(count, models.length));
  }
  return (
    <>
      {!visible.length && (
        <div className="provider-empty">
          {query ? (
            "No matching models."
          ) : (
            <>
              <p>{loading ? "Loading pi’s catalog…" : "Add a model or use Test connection & find models in Connection."}</p>
              <button className="btn sm" onClick={add}>
                <Plus size={14} />
                Add model
              </button>
            </>
          )}
        </div>
      )}
      {visible.map((row) => {
        const id = row.id,
          name = stringValue(row.value.name) || stringValue(row.base.name) || id;
        const open = expanded === row.key;
        const star = selection?.provider === provider && selection.model === id && row.type === "chat";
        const label = star ? "Clear default" : "Use " + id + " for new sessions";
        const canCopy = rows.some((r) => r.type === row.type && r.key !== row.key);
        return (
          <div key={row.key} className={"model-entry" + (open ? " expanded" : "")}>
            <div className="model-summary">
              {row.type === "chat" && (
                <button
                  className={"icon-btn" + (star ? " model-star" : "")}
                  disabled={!id}
                  aria-pressed={star}
                  title={label}
                  aria-label={label}
                  onClick={() => select(star ? null : { provider, model: id })}
                >
                  <Star size={16} fill={star ? "currentColor" : "none"} />
                </button>
              )}
              <button className="model-heading" aria-expanded={open} onClick={() => expand(open ? "" : row.key)}>
                <span className="grow">
                  <span className="model-name">
                    <b>{name || "Untitled model"}</b>
                    {id !== name && <code>{id}</code>}
                  </span>
                  <small>{stats(row)}</small>
                </span>
                {row.type === "chat" && known && (
                  <span
                    className={"availability" + (row.available ? " yes" : "")}
                    title={row.available ? "Available in pi" : "Not in pi’s current available list"}
                    aria-label={row.available ? "Available in pi" : "Not in available list"}
                  />
                )}
                {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            </div>
            {open && (
              <ModelForm
                row={row}
                provider={p}
                onDuplicate={() => duplicate(row)}
                onBulk={canCopy ? () => setBulk(row) : undefined}
                onChange={(v) => {
                  if (star && row.index !== undefined && v.id !== id) select({ provider, model: stringValue(v.id) });
                  update(changeRow(p, row, v));
                }}
                onDelete={async () => {
                  if (
                    row.index !== undefined &&
                    !(await confirmDialog({
                      title: "Remove model?",
                      message: "Remove " + id + " from the draft. Existing sessions keep their saved model IDs.",
                      danger: true,
                      confirmLabel: "Remove",
                    }))
                  )
                    return;
                  if (star && row.index !== undefined) select(null);
                  update(changeRow(p, row));
                  expand("");
                }}
              />
            )}
          </div>
        );
      })}
      {visible.length < filtered.length && (
        <button className="btn sm" onClick={() => setCount(visible.length + 40)}>
          More models ({filtered.length - visible.length})
        </button>
      )}
      {bulk && (
        <Bulk
          source={bulk}
          rows={rows}
          provider={p}
          onClose={() => setBulk(undefined)}
          done={(next) => {
            update(next);
            setBulk(undefined);
          }}
        />
      )}
    </>
  );
}
