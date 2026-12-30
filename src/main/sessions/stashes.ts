import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { possibleSecret } from "@shared/drafts";
import { readTextNoFollow, assertContainedDir } from "../core/safe-fs";
import { writeJson } from "../core/json-store";
import { sessionPaths } from "./layout";

const allowed = (item: unknown): item is string => typeof item === "string" && item.length <= 100000 && !possibleSecret(item);
export class Stashes {
  private memory = new Map<string, string[]>();
  readOrSave(profile: string, sessionId: string, persist: boolean, items?: string[]) {
    const dir = sessionPaths(profile, sessionId).dir,
      file = join(dir, "draft-stashes.json");
    assertContainedDir(dir, profile);
    if (items !== undefined) {
      if (!Array.isArray(items) || items.length > 10 || !items.every(allowed))
        throw Error("Stash up to 10 text drafts of 100,000 characters each. Remove possible credentials first.");
      if (persist && items.length) writeJson(file, items, 0o600);
      else if (persist) this.remove(file);
      this.memory.set(file, items);
    }
    if (!this.memory.has(file) && persist) {
      const saved = JSON.parse(readTextNoFollow(file) ?? "[]");
      if (Array.isArray(saved)) this.memory.set(file, saved.filter(allowed).slice(0, 10));
    }
    return this.memory.get(file) ?? [];
  }
  private remove(file: string) {
    try {
      unlinkSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  setPersistent(profile: string, ids: string[], enabled: boolean) {
    for (const id of ids) {
      const dir = sessionPaths(profile, id).dir,
        file = join(dir, "draft-stashes.json");
      if (enabled) {
        const items = this.memory.get(file);
        if (items?.length) this.readOrSave(profile, id, true, items);
      } else {
        this.readOrSave(profile, id, true);
        this.remove(file);
      }
    }
  }
}
