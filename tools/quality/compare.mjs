import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { desktopTrial } from "./desktop.mjs";

import { limits, needsVisualReview, performanceChanges, repetitions, screenNames, imageDigest } from "./measurements.mjs";

export function pixels(before, after) {
  const { width, height } = before;
  assert.ok(after.width === width && after.height === height, "Capture dimensions changed");
  const diff = new PNG({ width, height });
  let changed = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    let different = false;
    for (let c = i; c < i + 4; c++) if (Math.abs(before.data[c] - after.data[c]) > 16) different = true;
    if (different) {
      diff.data.writeUInt32BE(0xff2671ff, i);
      changed++;
    } else {
      const gray = 30 + Math.round(after.data[i + 1] * 0.26);
      diff.data.fill(gray, i, i + 3);
      diff.data[i + 3] = 255;
    }
  }
  return { diff, changed, review: needsVisualReview({ width, height, changed }) };
}

export async function compare(previous, candidate, out) {
  const samples = { previous: [], candidate: [] };
  // Keep the display, workload and host identical. Swap the order between runs.
  for (let n = 0; n < repetitions; n++) {
    const pair = Object.entries({ previous, candidate });
    for (const [name, image] of n % 2 ? pair.reverse() : pair) {
      const trial = await desktopTrial(image, n === repetitions - 1 ? join(out, name) : undefined);
      samples[name].push(trial);
      console.log("Trial", n + 1, name, trial);
    }
  }
  const metrics = performanceChanges(samples.previous, samples.candidate);
  mkdirSync(join(out, "diff"));
  const screens = screenNames.map((name) => {
    const read = (folder) => PNG.sync.read(readFileSync(join(out, folder, name + ".png")));
    const before = read("previous");
    const { diff, changed, review } = pixels(before, read("candidate"));
    writeFileSync(join(out, "diff", name + ".png"), PNG.sync.write(diff));
    return { name, width: before.width, height: before.height, changed, review };
  });
  const result = { previous: imageDigest(previous), candidate: imageDigest(candidate), samples, metrics, screens };
  writeFileSync(join(out, "comparison.json"), JSON.stringify(result, null, 2) + "\n");
  writeFileSync(join(out, "index.html"), render(result));
  console.log("Review", join(out, "index.html"));
  console.log(
    "Flagged",
    [...metrics, ...screens].filter((x) => x.review).map((x) => x.metric ?? x.name),
  );
  return result;
}

function render({ previous, candidate, metrics, screens }) {
  const title = {
    startupMs: "Ready on launch (ms)",
    historyMs: "Open long chat (ms)",
    switchMs: "Switch to empty chat (ms)",
    returnMs: "Return to long chat (ms)",
    workingSetMiB: "Electron working sets (MiB)",
    chatNodes: "Mounted chat elements",
  };
  const flag = (review) => (review ? " <strong>Review</strong>" : "");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>pico · Release comparison</title>
  <style>
    body{font:16px/1.5 system-ui;background:#171717;color:#eee;margin:3vw}
    h1{font-size:26px} h2{font-size:18px;margin-top:30px}
    strong{background:#ff902d;color:#181818;font-size:14px;padding:3px 8px;border-radius:20px}
    div{overflow:auto} td,th{padding:5px 16px;border-bottom:1px solid #444;text-align:right} th:first-child{text-align:left}
    section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:12px}
    a{color:#ffb36b}img{margin-top:5px;width:100%;border:1px solid #666}
  </style>
  <h1>pico · Release comparison</h1>
  <p>Previous <code>${previous.slice(0, 12)}</code> → candidate <code>${candidate.slice(0, 12)}</code>. <a href="comparison.json">Full SHA-256 digests and raw measurements</a></p>
  <p>Median of three runs per build on the same display. Review increases above both 25% and the margin in the last column.</p>
  <div><table><tr><th>Measure</th><th>Previous</th><th>Candidate</th><th>Change</th><th>Margin</th></tr>
  ${metrics.map((m) => `<tr><th>${title[m.metric]}${flag(m.review)}</th><td>${m.previous}</td><td>${m.candidate}</td><td>${m.delta > 0 ? "+" : ""}${m.delta}</td><td>${limits[m.metric]}</td></tr>`).join("")}</table></div>
  <p>Pink marks pixels with a channel change above 16 of 255. Review changes covering at least 0.01% of the capture and 60 pixels. Open an image to inspect it at full size.</p>
  ${screens.map((s) => `<h2>${s.name} · ${s.width} × ${s.height} · ${s.changed} pixels above tolerance${flag(s.review)}</h2><section>${["previous", "candidate", "diff"].map((dir) => `<a href="${dir}/${s.name}.png">${dir}<img alt="${s.name} ${dir}" src="${dir}/${s.name}.png"></a>`).join("")}</section>`).join("")}</html>`;
}

if (import.meta.main) {
  const [base, next, folder] = process.argv.slice(2);
  if (!next) throw Error("Expected <previous.AppImage> <candidate.AppImage>");
  mkdirSync("test-results", { recursive: true });
  await compare(resolve(base), resolve(next), folder ?? mkdtempSync(resolve("test-results", "comparison-")));
}
