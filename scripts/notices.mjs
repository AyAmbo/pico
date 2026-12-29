// Preserve notices for dependencies folded into JS bundles and the offline pi seed. The native installer ships its own notices.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const notices = new Map();
for (const root of [".", join("build", "pi-seed", read("package.json").pico.piVersion)]) {
  for (const dir of Object.keys(read(join(root, "package-lock.json")).packages)) {
    if (!dir) continue;
    const folder = join(root, dir);
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) continue; // Optional packages for other platforms.
    const pkg = read(manifest);
    const label = pkg.name + " " + pkg.version;
    if (notices.has(label)) continue;
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice|copyright)([-.].*)?$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    const text = files.map((file) => readFileSync(join(folder, file), "utf8").trim()).join("\n\n");
    notices.set(label, [label, String(pkg.license ?? "See package distribution"), text].join("\n"));
  }
}
mkdirSync("build", { recursive: true });
writeFileSync(
  "build/THIRD_PARTY_NOTICES.txt",
  [
    "pico uses the following third-party software, including build tools. Each component retains its own license.",
    "Electron and Chromium notices accompany the executable. This file includes package-level license and notice files where supplied.",
    readFileSync("LICENSE", "utf8"),
    ...Array.from(notices.keys())
      .sort()
      .map((name) => notices.get(name)),
  ].join("\n\n----------------------------------------\n\n") + "\n",
);
console.log("Collected notices for", notices.size, "packages.");
