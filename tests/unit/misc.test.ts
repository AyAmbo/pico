import { describe, expect, it } from "vitest";
import { parseBang, parseSlash, rankCompletions } from "@shared/slash";
import { aggregate, deriveMetric, estimateTtft, fitReadTps, linearFit } from "@shared/metrics";
import { autoTitle, formatDuration, formatTokens } from "@shared/format";
import { JsonlDecoder, parseJsonl } from "../../src/main/core/jsonl";
import { cidrNetwork, isValidCidr } from "../../src/main/container/network";
import type { AssistantMetric } from "@shared/types";

describe("slash & bang parsing", () => {
  it("parses commands with arguments", () => {
    expect(parseSlash("/compact focus on tests")).toEqual({ name: "compact", args: "focus on tests" });
    expect(parseSlash("/skill:pdf-tools")).toEqual({ name: "skill:pdf-tools", args: "" });
    expect(parseSlash("hello /x")).toBeNull();
  });
  it("parses ! and !!", () => {
    expect(parseBang("!ls -la")).toEqual({ command: "ls -la", excludeFromContext: false });
    expect(parseBang("!!git status")).toEqual({ command: "git status", excludeFromContext: true });
    expect(parseBang("!")).toBeNull();
  });
  it("ranks prefix matches first", () => {
    const r = rankCompletions(
      [
        { name: "compact", source: "builtin" },
        { name: "skill:compactor", source: "skill" },
        { name: "copy", source: "builtin" },
      ],
      "comp",
    );
    expect(r[0]?.name).toBe("compact");
  });
});

describe("metrics", () => {
  const m = (input: number, ttft: number, out = 100, stream = 1000): AssistantMetric => ({
    type: "assistant",
    messageTs: 1,
    provider: "p",
    model: "m",
    requestStart: 0,
    firstTokenAt: ttft,
    endAt: ttft + stream,
    usage: { input, output: out, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } },
  });
  it("derives ttft and stream throughput", () => {
    const d = deriveMetric(m(1000, 500, 200, 2000));
    expect(d.ttftMs).toBe(500);
    expect(d.outputTps).toBe(100);
  });
  it("derives the read speed from input tokens and TTFT", () => {
    const d = deriveMetric(m(1000, 500, 200, 2000));
    expect(d.readTokens).toBe(1000);
    expect(d.readTps).toBe(2000); // 1000 tokens in 0.5 s
    expect(fitReadTps({ intercept: 200, slope: 0.1, n: 5, r2: 1 })).toBe(10_000); // 0.1 ms per token
    expect(fitReadTps(null)).toBeNull();
    expect(aggregate([m(1000, 500), m(3000, 1000)]).medianReadTps).toBe(2500);
  });
  it("fits ttft against input tokens", () => {
    const pts = [1000, 2000, 3000, 4000, 5000].map((x) => ({ x, y: 200 + x * 0.1 }));
    const fit = linearFit(pts);
    expect(fit?.slope).toBeCloseTo(0.1);
    expect(estimateTtft(fit, 10_000)).toBeCloseTo(1200);
    expect(linearFit(pts.slice(0, 3))).toBeNull();
  });
  it("aggregates", () => {
    const a = aggregate([m(10, 100), m(20, 300), { type: "tool", toolName: "bash", durationMs: 5, isError: true, at: 1 }]);
    expect(a.turns).toBe(2);
    expect(a.medianTtftMs).toBe(200);
    expect(a.toolErrors).toBe(1);
  });
});

describe("format", () => {
  it("formats", () => {
    expect(formatTokens(12_345)).toBe("12k");
    expect(formatDuration(1234)).toBe("1.23 s");
    expect(autoTitle("  fix   the\n bug  ")).toBe("fix the bug");
  });
});

describe("jsonl framing", () => {
  it("splits only on LF (U+2028 stays inside records)", () => {
    const out: unknown[] = [];
    const d = new JsonlDecoder((r) => out.push(r));
    d.push('{"a":"x y"}\n{"b"');
    d.push(":1}\r\n");
    expect(out).toEqual([{ a: "x y" }, { b: 1 }]);
  });
  it("drops oversized records even when they are newline-terminated", () => {
    const out: unknown[] = [];
    const errors: string[] = [];
    const d = new JsonlDecoder(
      (r) => out.push(r),
      (_l, e) => errors.push((e as Error).message),
      32,
    );
    d.push(`{"big":"${"x".repeat(100)}"}\n{"ok":1}\n`);
    d.push(`{"big2":"${"y".repeat(40)}`);
    d.push(`${"y".repeat(40)}"}\n{"ok":2}\n`);
    expect(out).toEqual([{ ok: 1 }, { ok: 2 }]);
    expect(errors).toEqual(["record too large", "record too large"]);
  });
  it("keeps the incomplete tail", () => {
    expect(parseJsonl('{"a":1}\n{"b":')).toEqual({ records: [{ a: 1 }], rest: '{"b":' });
  });
});

describe("network helpers", () => {
  it("computes network addresses", () => {
    expect(cidrNetwork("192.0.2.17", 24)).toBe("192.0.2.0/24");
    expect(cidrNetwork("198.51.100.19", 16)).toBe("198.51.0.0/16");
    expect(isValidCidr("192.168.0.0/16")).toBe(true);
    expect(isValidCidr("300.1.1.1/8")).toBe(false);
  });
});

describe("network narrowing (effective reachability)", async () => {
  const { networkNarrowed } = await import("../../src/main/sessions/session-service");
  const net = (mode: string, subnets: string[] = [], hosts: string[] = [], dns = false) => ({ mode, subnets, hosts, dns });
  it("detects restrictions that must apply immediately", () => {
    expect(networkNarrowed(net("full"), net("lan", ["10.0.0.0/8"]))).toBe(true);
    expect(networkNarrowed(net("lan", ["10.0.0.0/8", "192.168.1.0/24"]), net("lan", ["192.168.1.0/24"]))).toBe(true);
    expect(networkNarrowed(net("lan", ["192.168.1.0/24"]), net("lan-allowlist", ["10.0.0.0/8"], ["api.x"]))).toBe(true);
    expect(networkNarrowed(net("lan-allowlist", ["a"], ["h1", "h2"]), net("lan-allowlist", ["a"], ["h1"]))).toBe(true);
    expect(networkNarrowed(net("lan-allowlist", ["a"], ["h1"]), net("lan", ["a"]))).toBe(true);
    expect(networkNarrowed(net("lan", ["a"], [], true), net("lan", ["a"]))).toBe(true);
  });
  it("lets relaxations wait for the run", () => {
    expect(networkNarrowed(net("lan", ["a"]), net("full"))).toBe(false);
    expect(networkNarrowed(net("lan", ["a"]), net("lan-allowlist", ["a"], ["h"]))).toBe(false);
    expect(networkNarrowed(net("lan", ["a"]), net("lan", ["a", "b"]))).toBe(false);
    expect(networkNarrowed(net("lan", ["a"]), net("lan", ["a"], [], true))).toBe(false);
  });
});

describe("container ownership", async () => {
  const { ContainerRuntime } = await import("../../src/main/container/runtime");
  const fake = (owner: string, result = { code: 0, stdout: "", stderr: "", timedOut: false }) => {
    const calls: string[][] = [];
    const podman = {
      state: async (name: string) => ({ state: "running", owner, hash: "h", id: `${name}-id` }),
      exec: async (args: string[]) => {
        calls.push(args);
        return result;
      },
    };
    return { calls, rt: new ContainerRuntime(podman as never, "mine") };
  };
  it("never stops, removes or pauses another installation's container", async () => {
    const { calls, rt } = fake("theirs");
    await rt.stop("pico-x");
    await rt.remove("pico-x");
    expect(await rt.pause("pico-x")).toBe(false);
    expect(await rt.unpause("pico-x")).toBe(false);
    await rt.killPi("pico-x");
    expect(calls).toEqual([]);
  });
  it("explains a missing cgroup even when Podman ends with a generic runtime error", async () => {
    const stderr = [
      'time="12:00" level=warning msg="Falling back to --cgroup-manager=cgroupfs"',
      "cannot pause the container without a cgroup",
      "Error: crun pause " + "a".repeat(64) + " failed: exit status 1",
    ].join("\n");
    const { rt, calls } = fake("mine", { code: 125, stderr, stdout: "", timedOut: false });
    await expect(rt.pause("pico-x")).rejects.toThrow(/pause.*125.*no cgroup.*desktop/i);
    expect(calls).toEqual([["pause", "pico-x-id"]]);
  });
  it("reports resume failures without flooding the log with Podman warnings", async () => {
    const stderr = 'level=warning msg="test"\n'.repeat(50) + "Error: permission denied";
    const { rt, calls } = fake("mine", { code: 1, stderr, stdout: "", timedOut: false });
    await expect(rt.unpause("pico-x")).rejects.toThrow(/^.{0,150}resume.*1.*permission denied$/i);
    expect(calls).toEqual([["unpause", "pico-x-id"]]);
  });
  it("does not claim a timed out pause succeeded", async () => {
    const { rt } = fake("mine", { code: 0, stderr: "", stdout: "", timedOut: true });
    await expect(rt.pause("pico-x")).rejects.toThrow(/timed out/i);
  });
  it("operates on its own containers", async () => {
    const { calls, rt } = fake("mine");
    await rt.stop("pico-x");
    // A name collision with a container lacking the matching network-for label is left alone.
    expect(calls).toEqual([["stop", "-t", "5", "pico-x-id"]]);
  });
});
