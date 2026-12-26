import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { RpcClient } from "../../src/main/pi/rpc-client";
import { SessionController, type ControllerHost } from "../../src/main/sessions/controller";
import { sessionPaths } from "../../src/main/sessions/layout";
import { SessionService, type SessionServiceDeps } from "../../src/main/sessions/session-service";
import { newSessionMeta, SessionStore } from "../../src/main/sessions/session-store";

function activeSession() {
  const stop = vi.fn(async () => {});
  const host = {
    stopContainer: stop,
    summaryChanged: vi.fn(),
    saveMeta: vi.fn(),
    emit: vi.fn(),
    isViewed: () => true,
    notify: vi.fn(),
    killPiInContainer: vi.fn(),
  } as unknown as ControllerHost;
  const controller = new SessionController(newSessionMeta("s", "container"), sessionPaths("/fixtures", "s"), host, () => 0);
  const state = controller as unknown as {
    driver: string;
    busy: boolean;
    paused: boolean;
    onRpcEvent(event: { type: string; [key: string]: unknown }): void;
    plan: object;
    ops: Promise<void>;
    finishRun(aborted: boolean): void;
    refreshStats(): Promise<void>;
    startDriver(): Promise<void>;
    rpc: object;
    bridgeReport: object;
    readBridgeState(): void;
    restoreLeaf(send: () => Promise<void>): Promise<void>;
  };
  state.driver = "shared";
  state.busy = true;
  state.plan = { runtime: "container", containerName: "worker" };
  state.refreshStats = async () => {};
  const start = vi.fn(async () => {
    state.driver = "shared";
    state.rpc = {};
  });
  const realStart = state.startDriver.bind(controller);
  state.startDriver = start;
  vi.spyOn(controller, "abort").mockImplementation(async () => {
    state.finishRun(true);
    return { restored: [] };
  });
  return { controller, state, start, stop, realStart };
}

describe("work during display sleep", () => {
  function sleeping() {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });
    const { controller, state } = activeSession();
    vi.mocked(controller.abort).mockRestore();
    const call = vi.fn(async (_command: string) => ({ idle: false }));
    state.rpc = { call };
    controller.afterWake();
    return { controller, state, call };
  }

  it("releases the sleep request for user input, pauses and completion", async () => {
    const { controller, state, call } = sleeping();
    expect(controller.hasActiveWork).toBe(true);
    state.onRpcEvent({ type: "terminal_dialog", open: true });
    expect(controller.hasActiveWork).toBe(false);
    state.onRpcEvent({ type: "terminal_dialog", open: false });
    expect(controller.hasActiveWork).toBe(true);
    state.paused = true;
    expect(controller.hasActiveWork).toBe(false);
    state.paused = false;
    state.finishRun(false);
    expect(controller.hasActiveWork).toBe(false);
    state.onRpcEvent({ type: "compaction_start" });
    expect(controller.hasActiveWork).toBe(true);
    state.onRpcEvent({ type: "compaction_end" });
    expect(controller.hasActiveWork).toBe(false);
    await vi.advanceTimersByTimeAsync(21000);
    expect(call).not.toHaveBeenCalled();
  });

  it("never replays a silent prompt and ignores a stale Stop click as soon as tokens arrive", async () => {
    const { controller, state, call } = sleeping();
    await vi.advanceTimersByTimeAsync(16000);
    const warning = controller.summary().wakeIssue;
    expect(warning?.kind).toBe("quiet");
    state.onRpcEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ready", contentIndex: 0 } });
    expect(controller.summary().wakeIssue).toBeUndefined();
    await controller.abort(warning!.id);
    expect(call.mock.calls.map((x) => x[0])).toEqual(["get_state"]);
    expect(controller.status).toBe("running");
  });

  it("leaves a silent tool alone and drops old checks for replaced drivers", async () => {
    const { controller, state, call } = sleeping();
    state.onRpcEvent({ type: "tool_execution_start", toolCallId: "a", toolName: "bash" });
    controller.afterWake();
    await vi.advanceTimersByTimeAsync(20000);
    expect(controller.summary().wakeIssue).toBeUndefined();
    expect(call).toHaveBeenCalledOnce();
    state.onRpcEvent({ type: "tool_execution_end", toolCallId: "a" });
    controller.afterWake();
    call.mockImplementationOnce(async () => {
      state.rpc = {};
      return { idle: true };
    });
    await vi.advanceTimersByTimeAsync(20000);
    expect(controller.summary().wakeIssue).toBeUndefined();
    expect(controller.status).toBe("running");
  });

  it("reconciles an already completed turn only if both pi and its bridge confirm it", async () => {
    const { controller, state, call } = sleeping();
    call.mockResolvedValue({ idle: true });
    state.bridgeReport = { settled: false };
    await vi.advanceTimersByTimeAsync(16000);
    expect(controller.status).toBe("running");
    state.bridgeReport = { settled: true, aborted: false };
    controller.afterWake();
    await vi.advanceTimersByTimeAsync(16000);
    expect(controller.status).toBe("finished");
    expect(controller.summary().wakeIssue).toBeUndefined();
    expect(controller.hasActiveWork).toBe(false);
  });

  it("requires explicit Stop when pi misses the status check, then accepts an idle acknowledgement", async () => {
    const { controller, call } = sleeping();
    call.mockRejectedValueOnce(Error("timeout"));
    await vi.advanceTimersByTimeAsync(21000);
    const issue = controller.summary().wakeIssue;
    expect(issue?.kind).toBe("unresponsive");
    expect(controller.status).toBe("running");
    expect(call).toHaveBeenCalledOnce();
    await controller.abort(issue!.id);
    expect(controller.status).toBe("interrupted");
    expect(controller.hasActiveWork).toBe(false);
  });
});

describe("access changes", () => {
  it("restarts once when abort settles the turn during revocation", async () => {
    const { controller, state, start, stop } = activeSession();
    await controller.applyRuntimeChanges(true);
    await state.ops;
    expect(stop).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]!);
  });
  it("does not restart on a failed stop or accept new work before a retry", async () => {
    const { controller, state, start, stop, realStart } = activeSession();
    stop.mockRejectedValueOnce(new Error("stop failed"));
    await expect(controller.applyRuntimeChanges(true)).rejects.toThrow("Retry Stop");
    await state.ops;
    expect(controller.summary()).toMatchObject({ status: "error", pendingMountChange: true });
    expect(start).not.toHaveBeenCalled();
    state.startDriver = realStart;
    await expect(controller.ensureRpc()).rejects.toThrow("Retry Stop");
    await controller.stopRuntime();
    expect(controller.status).toBe("stopped");
  });
  it("respects Stop pressed during revocation", async () => {
    const { controller, state, start } = activeSession();
    await Promise.all([controller.applyRuntimeChanges(true), controller.stopRuntime()]);
    await state.ops;
    expect(start).not.toHaveBeenCalled();
  });
  it("keeps the saved position if the transcript is empty", async () => {
    const { controller, state } = activeSession();
    state.readBridgeState = () => {};
    state.bridgeReport = { leafId: null };
    controller.meta.leafId = "saved";
    await expect(state.restoreLeaf(vi.fn())).rejects.toThrow("saved position is unchanged");
    state.driver = "none";
    expect(controller.summary()).toMatchObject({ leafId: "saved", branchRecoveryAvailable: true });
  });
});

it("settles RPC requests once when a process cannot start", async () => {
  const child = spawn("/nonexistent/pico-missing-command");
  const closed = once(child, "close").catch(() => undefined);
  const rpc = new RpcClient(child);
  const exit = vi.fn();
  rpc.on("exit", exit);
  await expect(rpc.call("get_state")).rejects.toThrow(/ENOENT|not writable|closed/);
  await closed;
  expect(rpc.isClosed).toBe(true);
  expect(exit).toHaveBeenCalledOnce();
});

async function disposableSession() {
  const dir = mkdtempSync(join(tmpdir(), "pico-session-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SessionStore(dir);
  const meta = newSessionMeta("source", "container");
  store.save(meta);
  const remove = vi.fn(async () => {});
  const service = new SessionService({
    resources: { refresh: async () => {} },
    containers: { remove },
    ownerTag: "test",
    sessionsChanged: vi.fn(),
    policy: { containerEffective: () => ({ idleStopMinutes: 0 }) },
  } as unknown as SessionServiceDeps);
  await service.setProfile({ id: "profile", folder: "profile", createdAt: "", name: "Profile", color: "" }, dir);
  return { store, service, remove, dir, paths: sessionPaths(dir, meta.id) };
}

it("retains a session and its files until container removal succeeds", async () => {
  const { store, service, remove } = await disposableSession();
  remove.mockRejectedValueOnce(new Error("Podman unavailable"));
  await expect(service.delete("source", true)).rejects.toThrow("Podman unavailable");
  expect(store.get("source")).not.toBeNull();
  await service.delete("source", true);
  expect(store.get("source")).toBeNull();
});

it("rolls back a fork if the workspace cannot be copied", async () => {
  const { service, dir, paths } = await disposableSession();
  writeFileSync(join(paths.pi, "source.jsonl"), '{"type":"session","id":"s"}\n{"type":"custom","id":"a","parentId":null}\n');
  rmSync(paths.workspace, { recursive: true });
  symlinkSync(tmpdir(), paths.workspace);
  await expect(service.fork("source", "a", "before")).rejects.toThrow(/real folder/);
  expect(readdirSync(join(dir, "sessions"))).toEqual(["source"]);
});
