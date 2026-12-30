import { expect, it } from "vitest";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { managementTargets } from "../../src/main/container/overview";
import { checkBounds, installProbe, testSession } from "./session";

it.each(["lan", "lan-allowlist"] as const)("installs packages under %s and keeps network control outside the agent", async (network) => {
  const { podman, runtime, plan, name, ownerTag, inside, checkService, cleanup } = await testSession();
  const launch = plan({
    container: { ...DEFAULT_CONTAINER, network },
    lanSubnets: ["192.168.10.0/24"],
    allowHosts: ["mirror.example"],
    endpointNames: ["private-model.example"],
    hostEntries: [
      { host: "mirror.example", ip: "192.0.2.10" },
      { host: "private-model.example", ip: "192.0.2.11" },
    ],
  });
  const helper = launch.network!.name;
  try {
    await runtime.ensure(launch);
    const rows = await podman.listContainers(`pico.root=${ownerTag}`);
    expect(rows).toHaveLength(2);
    expect(managementTargets(rows).map((row) => row.name)).toEqual([name]);
    expect((await podman.inspectMounts(helper)).length).toBe(0);
    expect(await inside("cat", "/etc/resolv.conf")).toBe("");
    expect(await inside("getent", "hosts", "mirror.example")).toContain("192.0.2.10");
    expect(await inside("cat", "/etc/hosts")).not.toContain("private-model.example");
    expect(await checkService(launch)).toMatchObject({ type: "done", privateHost: true });
    await inside("sh", "-c", installProbe);
    await checkBounds(podman, name);
    const rules = async () => (await podman.exec(["exec", helper, "iptables", "-S", "OUTPUT"])).stdout;
    const initial = await rules();
    expect(initial).toContain("-P OUTPUT DROP");
    expect(initial).toContain("192.168.10.0/24");
    expect(initial.includes("192.0.2.10")).toBe(network === "lan-allowlist");
    expect((await podman.exec(["exec", name, "iptables", "-F", "OUTPUT"])).code).not.toBe(0);
    expect(await rules()).toBe(initial);
    // Replacing the agent's copy of the privileged startup scripts cannot affect the helper.
    await inside("sh", "-ec", "echo 'exit 1' > /usr/local/bin/pico-init && echo 'exit 1' > /usr/local/bin/pico-wireguard");
    const original = await podman.state(name);
    await runtime.stop(name, original.id);
    expect((await podman.state(helper)).state).toBe("exited");
    await runtime.ensure(launch);
    expect((await podman.state(name)).id).toBe(original.id);
    expect(await inside("dpkg-query", "-W", "pico-apt-check")).toContain("1.0");
    await checkBounds(podman, name);
    expect(await rules()).toBe(initial);
    await runtime.ensure(plan({}));
    expect((await podman.state(helper)).state).toBe("missing");
    expect((await podman.state(name)).id).not.toBe(original.id);
  } finally {
    await cleanup();
  }
});

it("leaves no worker or network helper on a failed firewall setup", async () => {
  const { runtime, plan, podman, ownerTag, cleanup } = await testSession();
  try {
    const bad = plan({ container: { ...DEFAULT_CONTAINER, network: "lan" }, lanSubnets: ["192.0.2.0/99"] });
    await expect(runtime.ensure(bad)).rejects.toThrow(/did not become ready/);
    expect(await podman.listContainers(`pico.root=${ownerTag}`)).toHaveLength(0);
  } finally {
    await cleanup();
  }
});
