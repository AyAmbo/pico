import { createHash } from "node:crypto";
import type { FileService } from "./file-service";
import type { FileRoot } from "@shared/types";

// A bounded snapshot of tracked files in a conventional checkout. Never execute
// git or project-defined filters, follow gitdir pointers, or write an index.
export async function checkout(files: FileService, root: FileRoot) {
  const head = await files.bytes(root, ".git/HEAD", 4096).catch(() => null);
  if (!head) return null;
  const branch = head
    .toString()
    .trim()
    .replace(/^ref: refs\/heads\//, "");
  const result = { branch: branch.slice(0, 160), changed: [] as string[], checked: 0, partial: true };
  const index = await files.bytes(root, ".git/index", 8 * 1024 * 1024).catch(() => null);
  if (!index || index.length < 32 || index.toString("ascii", 0, 4) !== "DIRC" || ![2, 3].includes(index.readUInt32BE(4))) return result;
  const count = index.readUInt32BE(8);
  let pos = 12,
    total = 0;
  for (let i = 0; i < Math.min(count, 2000); i++) {
    if (pos + 62 >= index.length || total >= 24 * 1024 * 1024 || result.changed.length >= 100) return result;
    const flags = index.readUInt16BE(pos + 60),
      start = pos + (flags & 0x4000 ? 64 : 62),
      end = index.indexOf(0, start);
    if (end <= start || end - start > 4000) return result;
    const name = index.toString("utf8", start, end),
      hash = index.toString("hex", pos + 40, pos + 60);
    const regular = (index.readUInt32BE(pos + 24) & 0xf000) === 0x8000;
    pos += Math.ceil((end + 1 - pos) / 8) * 8;
    if (!regular || name.startsWith("/") || name.split("/").includes("..")) continue;
    try {
      const buf = await files.bytes(root, name, 2 * 1024 * 1024);
      total += buf.length;
      const live = createHash("sha1")
        .update("blob " + buf.length + "\0")
        .update(buf)
        .digest("hex");
      if (hash !== live) result.changed.push(name);
      result.checked++;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        result.changed.push(name);
        result.checked++;
      }
    }
  }
  result.partial = result.checked !== count;
  return result;
}
