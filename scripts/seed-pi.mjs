// Bundle a reproducible offline pi installation. Only the pinned version is shipped.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync, copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const root = resolve(scripts, "..");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const version = read(join(root, "package.json")).pico.piVersion;
const manifest = join(scripts, "pi-seed");
if (!/^\d+\.\d+\.\d+$/.test(version) || read(join(manifest, "package.json")).dependencies["@earendil-works/pi-coding-agent"] !== version) {
  throw new Error("Update the pi seed manifest and lockfile to match pico.piVersion.");
}
const seed = join(root, "build", "pi-seed");
const dest = join(seed, version);
rmSync(seed, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const file of ["package.json", "package-lock.json"]) copyFileSync(join(manifest, file), join(dest, file));
execFileSync("npm", ["ci", "--prefix", dest, "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev"], { stdio: "inherit" });
writeFileSync(
  join(seed, version + ".sha256"),
  createHash("sha256")
    .update(readFileSync(join(dest, "package-lock.json")))
    .digest("hex") + "\n",
);
// A single stream avoids a FUSE lookup for every file on first launch.
// Leave the unpacked seed in build/ for the dependency notices.
execFileSync("tar", ["-cf", join(seed, version + ".tar"), "-C", dest, "."], { env: { ...process.env, TAR_OPTIONS: "" } });
console.log(`Seeded pi ${version}`);
