export interface CleanupSettings {
  autoArchive: boolean;
  archiveHours: number;
  autoDelete: boolean;
  deleteDays: number;
}

export const DEFAULT_CLEANUP: CleanupSettings = { autoArchive: false, archiveHours: 42, autoDelete: false, deleteDays: 14 };

export function validInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 99999;
}

/** A missing or malformed interval must never enable a destructive default. */
export function cleanupSettings(value: Partial<CleanupSettings> | undefined): CleanupSettings {
  return {
    autoArchive: value?.autoArchive === true && validInterval(value.archiveHours),
    archiveHours: validInterval(value?.archiveHours) ? value.archiveHours : DEFAULT_CLEANUP.archiveHours,
    autoDelete: value?.autoDelete === true && validInterval(value.deleteDays),
    deleteDays: validInterval(value?.deleteDays) ? value.deleteDays : DEFAULT_CLEANUP.deleteDays,
  };
}
