import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function imageDigest(path) {
  return execFileSync("sha256sum", ["--zero", "--", path], { encoding: "utf8" }).slice(0, 64);
}

export const layouts = [
  { theme: "dark", width: 1280, height: 880, uiScale: 1 },
  { theme: "light", width: 940, height: 720, uiScale: 1 },
  { theme: "dark", width: 1200, height: 880, uiScale: 1.5 },
  { theme: "light", width: 1280, height: 900, uiScale: 2 },
];
export const screens = ["chat", "metrics", "settings", "session-options"];
export const screenNames = screens.flatMap((name) => layouts.map((l) => name + "-" + l.theme + "-" + l.uiScale * 100));

export function needsVisualReview({ width, height, changed }) {
  assert.ok(
    [width, height].every((v) => Number.isInteger(v) && v > 0),
    "Incomplete capture dimensions",
  );
  assert.ok(Number.isInteger(changed) && changed >= 0 && changed <= width * height, "Incomplete pixel comparison");
  return changed >= Math.max(60, width * height * 0.0001);
}

// Flag only a relative slowdown that also exceeds the absolute noise floor.
export const limits = { startupMs: 300, historyMs: 60, switchMs: 50, returnMs: 50, workingSetMiB: 64, chatNodes: 100 };
export const repetitions = 3;
export function performanceChanges(before, after) {
  function median(samples, key) {
    const values = samples.map((s) => s[key]).sort((a, b) => a - b);
    assert.ok(values.length === repetitions && values.every((v) => Number.isFinite(v) && v > 0), "Missing or invalid measurement for " + key);
    return values[Math.floor(values.length / 2)];
  }
  return Object.entries(limits).map(([metric, floor]) => {
    const previous = median(before, metric);
    const candidate = median(after, metric);
    const delta = candidate - previous;
    return { metric, previous, candidate, delta, review: delta > Math.max(floor, previous * 0.25) };
  });
}
