import { describe, expect, it, vi } from "vitest";
import { Podman, type PodmanContainer } from "../../src/main/container/podman";
import { ContainerRecovery } from "../../src/main/container/recovery";

function row(name: string, state: PodmanContainer["state"] = "running", owner = "ours"): PodmanContainer {
  return { id: name + "-id", name, state, labels: { "pico.root": owner }, image: "image", publishedPorts: [], startedAt: 0, createdAt: 0 };
}

describe("startup container checks", () => {
  it("distinguishes an empty inventory from a failed, partial or unreadable one", async () => {
    const p = new Podman();
    const exec = vi.spyOn(p, "exec");
    for (const stdout of ["", "null", "not-json", '[{"State":"running"}]']) {
      exec.mockResolvedValueOnce({ code: 0, timedOut: false, stdout, stderr: "" });
      await expect(p.listContainers("pico.root=ours")).rejects.toThrow();
    }
    exec.mockResolvedValueOnce({ code: 0, timedOut: false, stdout: "[]", stderr: "" });
    expect(await p.listContainers("pico.root=ours")).toEqual([]);
  });

  it("keeps all sessions unverified until inventory succeeds and shares simultaneous retries", async () => {
    const listContainers = vi.fn(async (): Promise<PodmanContainer[]> => []).mockRejectedValueOnce(Error("offline"));
    const stop = vi.fn();
    const recovery = new ContainerRecovery("ours", { listContainers }, { stop });
    await recovery.check();
    expect(recovery.warning).toEqual([]);
    expect(recovery.unknown("worker")).toBe(true);
    await Promise.all([recovery.check(), recovery.check()]);
    expect(listContainers).toHaveBeenCalledTimes(2);
    expect(recovery.warning).toBeUndefined();
    expect(recovery.unknown("worker")).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });

  it("does not mistake missing owner labels for an empty inventory", async () => {
    const listContainers = vi.fn(async () => [{ ...row("worker"), labels: {} }]);
    const stop = vi.fn();
    const recovery = new ContainerRecovery("ours", { listContainers }, { stop });
    await recovery.check();
    expect(recovery.unknown("worker")).toBe(true);
    expect(stop).not.toHaveBeenCalled();
  });

  it("retries only outstanding stops even after a subsequent outage", async () => {
    const rows = [row("done"), row("failed", "paused"), row("elsewhere", "running", "theirs"), row("stopped", "exited")];
    const listContainers = vi.fn(async () => rows);
    const stop = vi.fn(async (name: string) => {
      if (name === "failed") throw Error("busy");
    });
    const recovery = new ContainerRecovery("ours", { listContainers }, { stop });
    await recovery.check();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(recovery.warning).toEqual(["failed"]);
    expect(recovery.unknown("done")).toBe(false);
    rows.push(row("new"));
    listContainers.mockRejectedValueOnce(Error("offline"));
    await recovery.check();
    expect(recovery.warning).toEqual(["failed"]);
    stop.mockResolvedValueOnce(undefined);
    await recovery.check();
    expect(stop).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenLastCalledWith("failed", "failed-id");
    expect(recovery.warning).toBeUndefined();
    await recovery.check();
    expect(stop).toHaveBeenCalledTimes(3);
  });

  it("tracks a stranded network helper against its session", async () => {
    const helper = row("net-worker");
    helper.labels["pico.network-for"] = "worker";
    const listContainers = vi.fn(async () => [helper, row("worker", "exited")]);
    const stop = vi.fn().mockRejectedValueOnce(Error("offline"));
    const recovery = new ContainerRecovery("ours", { listContainers }, { stop });
    await recovery.check();
    expect(recovery.unknown("worker")).toBe(true);
    expect(stop).toHaveBeenCalledWith("net-worker", "net-worker-id");
    await recovery.check();
    expect(recovery.unknown("worker")).toBe(false);
  });
});
