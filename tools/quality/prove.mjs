// Run exactly the same scenario and assertion against two packaged versions.
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join, resolve } from "node:path";

export function outcome(result, assertion) {
  if (result.error || result.signal) return "inconclusive";
  const hits = result.stdout.split("\n").filter((line) => line.startsWith("PICO_ASSERT " + assertion + " "));
  if (hits.length !== 1) return "inconclusive";
  if (hits[0].endsWith(" pass") && result.status === 0) return "pass";
  if (hits[0].endsWith(" fail") && result.status === 1) return "fail";
  return "inconclusive";
}

function prove() {
  const [suite, assertion, before, after] = process.argv.slice(2);
  if (!suite || !assertion || !/^[a-z0-9-]+$/.test(suite) || !/^[a-z0-9-]+$/.test(assertion) || !after)
    throw Error("Expected <desktop suite> <assertion> <previous.AppImage> <candidate.AppImage>");
  const test = join(import.meta.dirname, "../e2e", suite + ".mjs");
  accessSync(test);
  for (const image of [before, after]) accessSync(image, constants.X_OK);
  const runs = [before, after].map((image) => {
    const result = spawnSync(process.execPath, [test, resolve(image)], { encoding: "utf8", timeout: 300000 });
    process.stdout.write(result.stdout ?? "");
    const verdict = outcome(result, assertion);
    if (verdict === "inconclusive") console.error(result.error ?? result.stderr);
    return verdict;
  });
  const proven = runs[0] === "fail" && runs[1] === "pass";
  console.log(proven ? "Proven" : "Not proven", assertion, runs.join(" → "));
  process.exitCode = proven ? 0 : runs.includes("inconclusive") ? 2 : 1;
}

if (import.meta.main) {
  try {
    prove();
  } catch (error) {
    console.error("Inconclusive.", error.message);
    process.exitCode = 2;
  }
}
