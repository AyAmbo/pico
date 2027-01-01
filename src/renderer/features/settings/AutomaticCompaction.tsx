import { useEffect, useState } from "react";
import { DEFAULT_COMPACTION, validTokens, type CompactionSettings, type CompactionSnapshot } from "@shared/compaction";
import { invoke } from "../../lib/api";
import { toast } from "../../stores/ui";
import { Spinner, Toggle } from "../../components/primitives";
import { SettingRow as Row } from "./SettingRow";
import "./settings.css";

interface Props {
  profileId: string;
  name: string;
  contextWindow?: number;
  onSaved?: () => void;
}

export function AutomaticCompaction({ profileId, name, contextWindow, onSaved }: Props) {
  const [snapshot, setSnapshot] = useState<CompactionSnapshot>();
  const [draft, setDraft] = useState<CompactionSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    invoke("profiles:compaction", { profileId }).then(
      (value) => active && setSnapshot(value),
      (err) => active && setError(err.message),
    );
    return () => {
      active = false;
    };
  }, [profileId]);
  if (!snapshot)
    return (
      <div className="card">
        <h3>Automatic compaction</h3>
        {error ? <p role="alert">{error}</p> : <Spinner />}
      </div>
    );
  const saved = snapshot.settings;
  const next = draft ?? saved;
  const dirty = next.enabled !== saved.enabled || next.reserveTokens !== saved.reserveTokens || next.keepRecentTokens !== saved.keepRecentTokens;
  const valid = validTokens(next.reserveTokens) && validTokens(next.keepRecentTokens);
  async function save() {
    if (!snapshot || !dirty || !valid || saving) return;
    setSaving(true);
    setError("");
    try {
      const { deferred } = await invoke("profiles:setCompaction", { profileId, settings: next });
      setSnapshot({ ...snapshot, settings: next });
      setDraft(undefined);
      if (deferred)
        toast(
          "warning",
          "Compaction settings saved",
          `${deferred} ${deferred === 1 ? "session will use them when it next starts" : "sessions will use them when they next start"}.`,
        );
      else toast("success", "Compaction settings saved");
      onSaved?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const tokens = (field: "reserveTokens" | "keepRecentTokens", title: string, desc: string) => (
    <Row title={title} desc={desc}>
      <input
        className="input sm"
        type="number"
        min={0}
        aria-label={title}
        aria-invalid={!validTokens(next[field])}
        disabled={saving}
        value={Number.isNaN(next[field]) ? "" : next[field]}
        onChange={(e) => setDraft({ ...next, [field]: e.currentTarget.valueAsNumber })}
      />
    </Row>
  );
  return (
    <div className="card compaction-settings">
      <Row
        title="Automatic compaction"
        desc={
          <>
            Applies to all sessions in <strong>{name}</strong>. Pi summarizes older messages as the context fills and can retry an oversized request once.
          </>
        }
      >
        <Toggle label="Automatic compaction" on={next.enabled} disabled={saving} onChange={(enabled) => setDraft({ ...next, enabled })} />
      </Row>
      <details open={!!contextWindow}>
        <summary>Token settings</summary>
        {tokens("reserveTokens", "Reserved tokens", "Start earlier by reserving more room for screenshots, tool output and replies.")}
        {tokens(
          "keepRecentTokens",
          "Recent tokens to keep",
          "Keep roughly this much recent conversation in full. Very small values may summarize your latest request.",
        )}
        <p className="sub">Keep the sum below your model’s context size. {snapshot.hasOverrides && "Model-specific values in settings.json take priority."}</p>
        <button className="btn sm" disabled={saving} onClick={() => setDraft(DEFAULT_COMPACTION)}>
          Restore compaction defaults
        </button>
      </details>
      {!valid && (
        <p className="banner danger" role="alert">
          Enter a whole number of zero or more for each token count.
        </p>
      )}
      {valid && contextWindow != null && next.reserveTokens + next.keepRecentTokens >= contextWindow && (
        <p className="banner" role="status">
          These defaults leave little room for a summary on the current model. Reduce one or both values.
        </p>
      )}
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}
      {dirty && (
        <div className="row wrap settings-actions">
          <button className="btn sm" disabled={saving} onClick={() => setDraft(undefined)}>
            Cancel
          </button>
          <button className="btn sm primary" disabled={!valid || saving} onClick={() => void save()}>
            Save compaction settings
          </button>
        </div>
      )}
    </div>
  );
}
