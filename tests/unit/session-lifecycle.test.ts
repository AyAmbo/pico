import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { RpcClient } from "../../src/main/pi/rpc-client";
import { SessionController, type ControllerHost } from "../../src/main/sessions/controller";
import { sessionPaths } from "../../src/main/sessions/layout";
import { SessionService, type SessionServiceDeps } from "../../src/main/sessions/session-service";
import { newSessionMeta, SessionStore } from "../../src/main/sessions/session-store";

function activeSession(idleStopMinutes = 0) {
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
  const controller = new SessionController(newSessionMeta("s", "container"), sessionPaths("/fixtures", "s"), host, () => idleStopMinutes);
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
  return { controller, state, host, start, stop, realStart };
}

it("only merges inventory written by the current running driver", () => {
  const root = mkdtempSync(join(tmpdir(), "pico-inventory-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const paths = sessionPaths(root, "s");
  mkdirSync(paths.state, { recursive: true });
  const recordInventory = vi.fn();
  const controller = new SessionController(newSessionMeta("s", "container"), paths, { recordInventory } as unknown as ControllerHost, () => 0);
  const state = controller as unknown as { driver: string; driverId: string; plan: object; readInventory(): void };
  state.plan = {};
  state.driverId = "current";
  const file = join(paths.state, "inventory.json");
  writeFileSync(file, JSON.stringify({ driverId: "current", tools: [] }));
  state.readInventory();
  expect(recordInventory).not.toHaveBeenCalled();
  state.driver = "shared";
  state.readInventory();
  state.readInventory();
  expect(recordInventory).toHaveBeenCalledOnce();
  expect(recordInventory).toHaveBeenCalledWith(state.plan, { driverId: "current", tools: [] });
  for (const driverId of [undefined, "retired"]) {
    writeFileSync(file, JSON.stringify({ driverId, tools: [{ name: "mcp__sample__local" }] }));
    state.readInventory();
  }
  expect(recordInventory).toHaveBeenCalledOnce();
});

describe("compaction status", () => {
  it("shows manual compaction over a finished turn while keeping pause and input visible", async () => {
    const { controller, state, host } = activeSession();
    host.pauseContainer = host.unpauseContainer = vi.fn(async () => true);
    state.finishRun(false);
    expect(controller.status).toBe("finished");
    state.onRpcEvent({ type: "compaction_start", reason: "manual" });
    expect(controller.summary()).toMatchObject({ status: "compacting", workInProgress: true });
    await controller.pause();
    expect(controller.status).toBe("paused");
    await controller.resume();
    expect(controller.status).toBe("compacting");
    state.onRpcEvent({ type: "terminal_dialog", open: true });
    expect(controller.status).toBe("waiting");
    state.onRpcEvent({ type: "terminal_dialog", open: false });
    expect(controller.status).toBe("compacting");
    state.onRpcEvent({ type: "compaction_end" });
    expect(controller.summary()).toMatchObject({ status: "finished", workInProgress: false });
    expect(vi.mocked(host.notify).mock.calls.map(([kind]) => kind)).toEqual(["finished", "waiting"]);
  });

  it("keeps the session working when automatic compaction hands back to the turn", () => {
    const { controller, state } = activeSession();
    state.onRpcEvent({ type: "compaction_start", reason: "overflow" });
    expect(controller.status).toBe("compacting");
    state.onRpcEvent({ type: "compaction_end", willRetry: true });
    expect(controller.status).toBe("running");
    state.onRpcEvent({ type: "agent_settled" });
    expect(controller.status).toBe("finished");
  });
});

describe("work during display sleep", () => {
  it("only updates the session and sleep request after Podman succeeds", async () => {
    const { controller, state, host } = activeSession();
    host.pauseContainer = vi.fn().mockRejectedValueOnce(Error("no cgroup")).mockResolvedValue(true);
    host.unpauseContainer = vi.fn().mockRejectedValueOnce(Error("permission denied")).mockResolvedValue(true);
    await expect(controller.pause()).rejects.toThrow("no cgroup");
    expect(state.paused).toBe(false);
    expect(controller.hasActiveWork).toBe(true);
    await controller.pause();
    await expect(controller.resume()).rejects.toThrow("permission denied");
    expect(state.paused).toBe(true);
    expect(controller.hasActiveWork).toBe(false);
    await controller.resume();
    expect(state.paused).toBe(false);
    expect(controller.hasActiveWork).toBe(true);
  });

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

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("session restart ordering", () => {
  it("distinguishes an idle stop from a manual stop for pending messages", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });
    const { controller, host, state } = activeSession(1);
    host.stopped = vi.fn();
    state.busy = false;
    controller.resetIdle();
    await vi.advanceTimersByTimeAsync(60_000);
    await state.ops;
    expect(host.stopped).toHaveBeenCalledWith(controller, "idle");
    await controller.stopRuntime();
    expect(host.stopped).toHaveBeenLastCalledWith(controller, "stop");
  });
  it("reports a configuration refresh separately when permissions interrupt a run", async () => {
    const { controller, host } = activeSession();
    host.stopped = vi.fn();
    host.settled = vi.fn();
    await controller.applyRuntimeChanges(true);
    expect(host.stopped).toHaveBeenCalledWith(controller, "refresh");
    expect(host.settled).not.toHaveBeenCalledWith(controller, true);
  });
  it.each(["stop", "dispose"] as const)("yields to a later %s while a restart waits on Podman", async (action) => {
    const { controller, start, stop } = activeSession();
    const entered = barrier();
    const gate = barrier();
    stop.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
    });
    const restart = controller.restartRuntime();
    await entered.promise;
    const teardown = action === "stop" ? controller.stopRuntime() : controller.dispose();
    gate.resolve();
    expect(await restart).toBe(false);
    await teardown;
    expect(start).not.toHaveBeenCalled();
    expect(controller.status).toBe("stopped");
    if (action === "dispose") {
      await expect(controller.ensureRpc()).rejects.toThrow("no longer active");
      expect(await controller.restartRuntime()).toBe(false);
    } else await controller.ensureRpc();
    expect(start).toHaveBeenCalledTimes(action === "stop" ? 1 : 0);
  });

  it("keeps Stop agent enabled during restart shutdown and honours it", async () => {
    const { controller, start, stop } = activeSession();
    const entered = barrier(),
      gate = barrier();
    stop.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
    });
    const pending = controller.restartRuntime();
    await entered.promise;
    expect(controller.summary()).toMatchObject({ status: "starting", restarting: true, workInProgress: true });
    vi.mocked(controller.abort).mockRestore();
    await controller.abort();
    gate.resolve();
    expect(await pending).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(controller.status).toBe("stopped");
  });

  it("cancels queued prompts and shell commands on startup abort", async () => {
    const { controller, start, state } = activeSession();
    vi.mocked(controller.abort).mockRestore();
    state.busy = false;
    state.driver = "none";
    const gate = barrier(),
      entered = barrier();
    start.mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
    });
    const initial = controller.ensureRpc();
    await entered.promise;
    const prompt = controller.prompt("do not send", undefined);
    const bash = controller.rpcCall("bash");
    const result = Promise.allSettled([initial, prompt, bash]);
    await controller.abort();
    gate.resolve();
    expect((await result).map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(start).toHaveBeenCalledOnce();
  });

  it("reconciles an additional change made while attaching a replacement driver", async () => {
    const { controller, start, state } = activeSession();
    state.busy = false;
    start.mockImplementationOnce(async () => {
      controller.meta.pendingMountChange = false;
      state.driver = "shared";
      state.rpc = {};
      controller.markConfigChanged();
      await controller.applyRuntimeChanges(false);
    });
    await controller.applyRuntimeChanges(false);
    await state.ops;
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("cancels a delayed probe and queued start on Stop", async () => {
    const { controller, state, start } = activeSession();
    Object.assign(state, { driver: "none", busy: false, outcome: "error" });
    const gate = barrier();
    const entered = barrier();
    const retry = controller.restartRuntime(() => {
      entered.resolve();
      return gate.promise;
    });
    await entered.promise;
    const queued = controller.ensureRpc();
    const teardown = controller.stopRuntime();
    gate.resolve();
    expect(await retry).toBe(false);
    await expect(queued).rejects.toThrow("cancelled");
    await teardown;
    expect(start).not.toHaveBeenCalled();
  });

  it("waits for the last side question, shell command and hold, then applies once", async () => {
    const { controller, state, start } = activeSession();
    const shell = barrier();
    const side = barrier();
    state.rpc = { call: (name: string) => (name === "bash" ? shell.promise : side.promise) };
    const command = controller.rpcCall("bash");
    const ask = controller.sideCall("ask", async () => ({ params: {}, read: async () => {} }));
    controller.holdIdle({ until: Date.now() + 60000 });
    await controller.applyRuntimeChanges(false);
    state.finishRun(false);
    controller.holdIdle();
    side.resolve();
    await ask;
    await state.ops;
    expect(start).not.toHaveBeenCalled();
    shell.resolve();
    await command;
    await state.ops;
    expect(start).toHaveBeenCalledOnce();
  });

  it("protects the preparation of a side chat, including cancellation by Stop", async () => {
    const { controller, state, start } = activeSession();
    state.busy = false;
    const call = vi.fn();
    state.rpc = { call };
    const gate = barrier();
    const ask = controller.sideCall("copy", async () => {
      await gate.promise;
      return { params: {}, read: async () => {} };
    });
    await controller.applyRuntimeChanges(false);
    expect(start).not.toHaveBeenCalled();
    await controller.stopRuntime();
    gate.resolve();
    await expect(ask).rejects.toThrow("cancelled");
    expect(call).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("checks again when work starts between request and execution", async () => {
    const { controller, state, start } = activeSession();
    state.busy = false;
    const update = controller.applyRuntimeChanges(false);
    state.onRpcEvent({ type: "compaction_start" });
    await update;
    expect(start).not.toHaveBeenCalled();
    state.onRpcEvent({ type: "compaction_end" });
    await state.ops;
    expect(start).toHaveBeenCalledOnce();
  });

  it("does not revive a session stopped while an automatic restart was closing pi", async () => {
    const { controller, state, start } = activeSession();
    state.busy = false;
    const entered = barrier();
    const gate = barrier();
    vi.spyOn(controller, "stopDriver").mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
    });
    const change = controller.applyRuntimeChanges(false);
    await entered.promise;
    const stop = controller.stopRuntime();
    gate.resolve();
    await Promise.all([change, stop]);
    expect(start).not.toHaveBeenCalled();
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
    expect(controller.summary()).toMatchObject({ status: "unknown", pendingMountChange: true });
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
  const stop = vi.fn();
  const service = new SessionService({
    trash: async () => {
      throw Error("Trash unavailable");
    },
    settings: () => ({ cleanupByProfile: {} }),
    resources: { refresh: async () => {} },
    podman: { state: async () => ({ owner: "test", id: "worker" }) },
    containers: { remove, stop },
    ownerTag: "test",
    sessionsChanged: vi.fn(),
    policy: { containerEffective: () => ({ idleStopMinutes: 0 }) },
  } as unknown as SessionServiceDeps);
  await service.setProfile({ id: "profile", folder: "profile", createdAt: "", name: "Profile", color: "" }, dir);
  return { store, service, remove, stop, dir, paths: sessionPaths(dir, meta.id) };
}

it("shares only complete timing fits between chats and discards them on a profile switch", async () => {
  const { service, store, paths, dir } = await disposableSession();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const row = (i: number) =>
    JSON.stringify({
      type: "assistant",
      provider: "local",
      model: "test",
      messageTs: i,
      requestStart: 10,
      firstTokenAt: 210 + 10 * i,
      endAt: 500,
      usage: { input: 100 * i, cacheWrite: 100, output: 1 },
    });
  const file = join(paths.state, "metrics.jsonl");
  writeFileSync(file, ["bad row", row(1), row(2), row(3), row(4)].join("\n") + "\n");
  const older = store.save({ ...newSessionMeta("older", "container"), archived: true });
  const olderFile = join(sessionPaths(dir, older.id).state, "metrics.jsonl");
  // The fifth sample crosses a read boundary. The last line has not been committed yet.
  writeFileSync(olderFile, " ".repeat(256 * 1024 - 20) + row(5) + "\n" + row(6));
  store.save(newSessionMeta("linked", "container"));
  symlinkSync(file, join(sessionPaths(dir, "linked").state, "metrics.jsonl"));
  const start = service.chatEstimates();
  // Even a slow initial scan must not start a second copy when another chat opens.
  clock.mockReturnValue(31_000);
  const [first, second] = await Promise.all([start, service.chatEstimates()]);
  expect(first).toEqual([["local/test", { n: 5, slope: 0.1, intercept: 190, r2: 1 }]]);
  expect(second).toBe(first);
  expect([...service.runningControllers()]).toHaveLength(0);
  writeFileSync(olderFile, row(5) + "\n" + row(6) + "\n");
  expect(await service.chatEstimates()).toBe(first);
  clock.mockReturnValue(61_000);
  expect((await service.chatEstimates())[0]?.[1].n).toBe(6);
  clock.mockReturnValue(91_000);
  const pending = service.chatEstimates();
  await service.setProfile({ id: "other", name: "Other", folder: "other", color: "", createdAt: "" }, join(dir, "other"));
  expect(await pending).toEqual([]);
  expect(await service.chatEstimates()).toEqual([]);
  await service.shutdown();
});

it.each(["switch", "shutdown"])("invalidates old controller references on %s", async (action) => {
  const { service } = await disposableSession();
  const controller = service.controller("source");
  const restart = controller.restartRuntime();
  const close = action === "switch" ? service.setProfile(null, "") : service.shutdown();
  await close;
  expect(await restart).toBe(false);
  await expect(controller.ensureRpc()).rejects.toThrow("no longer active");
  expect(controller.currentDriver).toBe("none");
});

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

describe("cancellation during the first pi response", () => {
  for (const action of ["stop", "archive", "dispose"] as const) {
    it.each(["prompt", "bash"])("rejects a pending %s on " + action, async (command) => {
      const { controller, state, start } = activeSession();
      state.busy = false;
      state.driver = "none";
      const gate = barrier(),
        entered = barrier(),
        call = vi.fn();
      start.mockImplementationOnce(async () => {
        state.driver = "shared";
        state.rpc = { call };
        entered.resolve();
        await gate.promise;
      });
      const sending = command === "prompt" ? controller.prompt("pending", undefined) : controller.rpcCall("bash", { command: "pending" });
      await entered.promise;
      if (action === "archive") controller.meta.archived = true;
      const shutdown = action === "dispose" ? controller.dispose() : controller.stopRuntime();
      gate.resolve();
      await expect(sending).rejects.toThrow("cancelled");
      await shutdown;
      expect(call).not.toHaveBeenCalled();
      expect(controller.currentDriver).toBe("none");
    });
  }
  it("leaves the previous worker intact when cancelled during planning", async () => {
    const { controller, host, state, realStart } = activeSession();
    state.startDriver = realStart;
    state.driver = "none";
    state.busy = false;
    const entered = barrier(),
      gate = barrier();
    host.plan = vi.fn(async () => {
      entered.resolve();
      await gate.promise;
      return {} as never;
    });
    host.ensureContainer = vi.fn();
    vi.mocked(controller.abort).mockRestore();
    const pending = controller.prompt("cancel", undefined);
    await entered.promise;
    await controller.abort();
    gate.resolve();
    await expect(pending).rejects.toThrow("cancelled");
    expect(host.ensureContainer).not.toHaveBeenCalled();
  });
  it("cancels the model helper and skips a pending replan when Stop wins during startup", async () => {
    const { controller, state, host, realStart } = activeSession();
    state.startDriver = realStart;
    state.driver = "none";
    state.busy = false;
    const entered = barrier(),
      gate = barrier();
    const close = vi.fn(async () => {});
    const start = vi.fn(async () => {
      entered.resolve();
      await gate.promise;
    });
    host.plan = vi.fn(
      async () => ({ plan: { runtime: "container", mounts: [], containerName: "worker" }, cmdInput: { container: { network: "none" } } }) as never,
    );
    host.writeBridgePolicy = vi.fn();
    host.ensureContainer = vi.fn();
    host.offlineModels = () => ({ display: () => ({}) }) as never;
    host.podmanBin = async () => "podman";
    host.createModelService = () => ({ start, close }) as never;
    const pending = controller.ensureRpc();
    await entered.promise;
    controller.bumpConfigVersion();
    const stop = controller.stopRuntime();
    gate.resolve();
    await expect(pending).rejects.toThrow("cancelled");
    await stop;
    expect(close).toHaveBeenCalled();
    expect(host.plan).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    expect(controller.status).toBe("stopped");
  });
  it("does not restore Paused after Stop", async () => {
    const { controller, host } = activeSession();
    const gate = barrier(),
      entered = barrier();
    host.pauseContainer = vi.fn(async () => {
      entered.resolve();
      await gate.promise;
      return true;
    });
    const pause = controller.pause();
    await entered.promise;
    const stop = controller.stopRuntime();
    gate.resolve();
    await Promise.all([pause, stop]);
    expect(controller.status).toBe("stopped");
  });
});

it("does not delete the worker if moving a session to Trash fails", async () => {
  const { service, store, remove, stop } = await disposableSession();
  await expect(service.delete("source", false)).rejects.toThrow();
  expect(stop).toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(store.get("source")).not.toBeNull();
});
