import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolPathResolver } from "../shared/policy";

export const toolPathResolver: ToolPathResolver = {
  resolve(cwd, raw) {
    // Match Pi’s Linux tool path normalization before applying the permission rules.
    let path = raw.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").replace(/^@/, "");
    try {
      if (path === "~") path = homedir();
      else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
      else if (path.startsWith("file://")) path = fileURLToPath(path);
      return resolve(cwd, path);
    } catch {
      return null;
    }
  },

  canonical(path) {
    // Writes can create a file and its parents. Resolve the closest existing ancestor and
    // reject dangling links, which could route a new file outside the permitted directory.
    const suffix: string[] = [];
    let current = path;
    for (;;) {
      try {
        return join(realpathSync.native(current), ...suffix);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
        try {
          if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
        } catch {
          return null;
        }
        const parent = dirname(current);
        if (parent === current) return null;
        suffix.unshift(basename(current));
        current = parent;
      }
    }
  },
};
