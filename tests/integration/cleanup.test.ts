import { expect, it } from "vitest";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { testSession } from "./session";

it.each(["full", "lan"] as const)("only reclaims a stopped %s worker and restores the workspace on launch", async (network) => {
  const { podman, name, plan, runtime, cleanup, inside, ownerTag } = await testSession();
  try {
    const launch = plan({ container: { ...DEFAULT_CONTAINER, network }, lanSubnets: ["192.0.2.0/24"] });
    await runtime.ensure(launch);
    await inside("sh", "-ec", "echo retained >/workspace/keep && echo transient >/tmp/local");
    const id = (await podman.state(name)).id!;
    const helper = launch.network && (await podman.state(launch.network.name)).id;
    const remove = (cutoff: number) => runtime.removeStopped(name, id, helper, cutoff, () => true);
    expect(await remove(Date.now() + 10000)).toBe(false);
    expect((await podman.state(name)).state).toBe("running");
    await runtime.stop(name);
    expect(await remove(Date.now() - 86400000)).toBe(false);
    expect(await remove(Date.now() + 10000)).toBe(true);
    expect(await podman.listContainers("pico.root=" + ownerTag)).toHaveLength(0);
    await runtime.ensure(launch);
    expect((await podman.state(name)).id).not.toBe(id);
    expect(await inside("sh", "-ec", "test ! -e /tmp/local && cat /workspace/keep")).toBe("retained\n");
  } finally {
    await cleanup();
  }
});
