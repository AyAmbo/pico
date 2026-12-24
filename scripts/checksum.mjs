import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const artifact = "pico-" + version + "-x86_64.AppImage";
const hash = createHash("sha256");
for await (const chunk of createReadStream(join("dist", artifact))) hash.update(chunk);
writeFileSync(join("dist", artifact + ".sha256"), hash.digest("hex") + "  " + artifact + "\n");
