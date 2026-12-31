export interface SkillPreview {
  name: string;
  description: string;
  text: string;
  files: string[];
  group?: string;
}

export interface SkillReview {
  token: string;
  skills: SkillPreview[];
}

export interface RemovedSkill {
  key: string;
  name: string;
  group: string;
  removedAt: number;
}

export type SkillAction =
  | { kind: "import"; token: string; names: string[]; group: string; enable: boolean; restoreGroups?: boolean }
  | { kind: "set"; ids: string[]; enable: boolean | null }
  | { kind: "edit"; name: string; original: string; text: string; group: string; id?: string; originalGroup?: string }
  | { kind: "remove"; name: string; original: string; id?: string }
  | { kind: "removeMany"; ids: string[] }
  | { kind: "restore"; keys: string[] }
  | { kind: "undoGroup"; token: string }
  | { kind: "states"; values: Record<string, boolean | null> }
  | { kind: "move"; ids: string[]; group: string }
  | { kind: "group"; from?: string; path: string }
  | { kind: "dissolve"; path: string };

// Group paths are labels only. They never become filesystem or archive paths.
export function groupPath(value: string) {
  if (typeof value !== "string" || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) throw Error("Choose a shorter group path without control characters.");
  if (!value.trim()) return "";
  const parts = value.split("/").map((part) => part.trim());
  if (parts[0]?.toLowerCase() === "ungrouped") throw Error("Leave the group blank for ungrouped skills.");
  if (parts.some((part) => !part || part === "." || part === ".." || part.length > 60))
    throw Error("Use 1–60 characters per group name and separate levels with /.");
  return parts.join("/");
}
export const groupParent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const groupTitle = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const inGroup = (path: string, parent: string) => path === parent || (parent !== "" && path.startsWith(parent + "/"));
export const groupLabel = (path: string) => (path ? path.split("/").join("  ›  ") : "Ungrouped");
