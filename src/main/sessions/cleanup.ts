import type { CleanupSettings } from "@shared/cleanup";
import type { SessionMeta } from "@shared/types";
import type { PodmanContainer } from "../container/podman";
import { containerName, networkName } from "./launch";

const HOUR = 60 * 60 * 1000;

/** Both clocks run from activity. Archiving must never restart the deletion clock. */
export function cleanupDue(meta: SessionMeta, options: CleanupSettings, now: number) {
  const last = Math.max(Date.parse(meta.createdAt), Date.parse(meta.updatedAt), Date.parse(meta.lastUsedAt ?? meta.updatedAt));
  if (meta.cleanupUncertain || meta.pinned || !(last > 0) || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(meta.id)) return;
  const archive = options.autoArchive && !meta.archived && last <= now - options.archiveHours * HOUR;
  const cutoff = now - options.deleteDays * 24 * HOUR;
  const remove = options.autoDelete && meta.runtime === "container" && !meta.templateInvalid && last <= cutoff;
  if (archive || remove) return { archive, remove, cutoff };
}

/** Missing workers can be archived. A running or ambiguous pair is left alone. */
export function stoppedPair(rows: Map<string, PodmanContainer>, owner: string, profileId: string, sessionId: string) {
  const name = containerName(owner, profileId, sessionId);
  const worker = rows.get(name);
  const helper = rows.get(networkName(name));
  for (const row of [worker, helper]) {
    if (!row) continue;
    if (
      row.labels["pico.root"] !== owner ||
      row.labels["pico.profile"] !== profileId ||
      row.labels["pico.session"] !== sessionId ||
      (row.state !== "exited" && row.state !== "created")
    )
      return;
  }
  if (worker?.labels["pico.network-for"] || (helper && (!worker || helper.labels["pico.network-for"] !== name))) return;
  return { worker, helper };
}
