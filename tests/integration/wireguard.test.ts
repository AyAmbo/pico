import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { parseWireGuard } from "../../src/main/container/wireguard";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { buildProbe, checkBounds, testSession } from "./session";

// The test mirror is reachable only over a local WireGuard tunnel. The overlapping host and
// LAN /32 also exercise the direct-route exceptions without relying on any public service.
it("downloads packages over WireGuard while keeping the local model exception and firewall intact", async () => {
  const { podman, runtime, plan, name, inside, cleanup, image } = await testSession();
  const modelServer = createServer((_req, res) => res.end("local model"));
  const blockedServer = createServer((_req, res) => res.end("private"));
  let peer = "";
  try {
    const listen = async (server: typeof modelServer) => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address");
      return address.port;
    };
    const modelPort = await listen(modelServer);
    const blockedPort = await listen(blockedServer);
    const started = await podman.exec(["run", "--rm", "-d", "--cap-add", "NET_ADMIN", "--network", "slirp4netns", "-p", "127.0.0.1::51820/udp", image]);
    expect(started.code, started.stderr).toBe(0);
    peer = started.stdout.trim();
    const port = (await podman.exec(["port", peer, "51820/udp"])).stdout.trim().split(":").at(-1);
    const privateKey = randomBytes(32).toString("base64");
    const client = await podman.exec(["exec", "-i", peer, "wg", "pubkey"], { input: privateKey + "\n" });
    expect(client.code, client.stderr).toBe(0);
    const pubKey = client.stdout.trim();
    const setup = await podman.exec([
      "exec",
      peer,
      "sh",
      "-ec",
      `
      ip link add test-wg type wireguard
      ip addr add 10.77.15.1/24 dev test-wg
      wg genkey | wg set test-wg listen-port 51820 private-key /dev/stdin peer ${pubKey} allowed-ips 10.77.15.2/32
      ip link set test-wg up
      ${buildProbe}
      mkdir /tmp/mirror
      cd /tmp/mirror
      mv /tmp/pico-apt-check.deb .
      dpkg-deb -f pico-apt-check.deb > Packages
      echo "Filename: pico-apt-check.deb" >> Packages
      echo "Size: $(stat -c %s pico-apt-check.deb)" >> Packages
      echo "SHA256: $(sha256sum pico-apt-check.deb | cut -d' ' -f1)" >> Packages
      echo >> Packages
      wg show test-wg public-key
    `,
    ]);
    expect(setup.code, setup.stderr).toBe(0);
    const mirror = await podman.exec(["exec", "-d", peer, "python3", "-m", "http.server", "8080", "--bind", "10.77.15.1", "--directory", "/tmp/mirror"]);
    expect(mirror.code, mirror.stderr).toBe(0);
    const host = "10.0.2.2";
    const vpn = parseWireGuard(`[Interface]
PrivateKey = ${privateKey}
Address = 10.77.15.2/8
DNS = 192.168.10.1
[Peer]
PublicKey = ${setup.stdout.trim().split("\n").at(-1)}
AllowedIPs = 0.0.0.0/0
Endpoint = ${host}:${port}`);
    const launch = plan({
      container: { ...DEFAULT_CONTAINER, network: "wireguard", wireGuardHostPorts: [modelPort], wireGuardLan: true },
      lanSubnets: [`${host}/32`, "192.168.10.0/24"],
      wireGuard: {
        config: vpn.configFor(host),
        args: [vpn.mtu, "0", host, vpn.endpointPort, ...vpn.addresses],
        version: "test",
        dns: vpn.dns,
      },
    });
    const helper = launch.network!.name;
    await runtime.ensure(launch);
    const model = () => inside("curl", "--noproxy", "*", "-fsS", "--max-time", "3", `http://host.containers.internal:${modelPort}/v1/models`);
    const blocked = async () => {
      const result = await podman.exec(["exec", name, "curl", "--noproxy", "*", "-fsS", "--max-time", "1", `http://${host}:${blockedPort}/`]);
      expect(result.code).toBe(28);
    };
    expect(await model()).toBe("local model");
    expect(await inside("cat", "/etc/resolv.conf")).toContain("nameserver 192.168.10.1");
    expect(await inside("ip", "route", "get", "192.168.10.1")).not.toContain("pico-wg");
    expect(await inside("ip", "route", "get", "192.168.10.1", "ipproto", "udp", "dport", "53")).toContain("pico-wg");
    expect(await inside("ip", "route", "get", "192.0.2.1")).toContain("pico-wg");
    // Only the isolated fixture repository trusts its locally generated package.
    await inside(
      "sh",
      "-ec",
      `
      echo 'deb [trusted=yes] http://10.77.15.1:8080/ ./' > /tmp/test.list
      set -- -o Dir::Etc::sourcelist=/tmp/test.list -o Dir::Etc::sourceparts=- -o Acquire::http::Proxy=DIRECT -o Acquire::http::Timeout=5 -o Acquire::Retries=0
      apt-get "$@" update
      apt-get "$@" -y install pico-apt-check
      test -e /usr/share/pico-apt-check/installed
    `,
    );
    await checkBounds(podman, name);
    expect((await podman.exec(["exec", name, "ip", "link", "del", "pico-wg"])).code).not.toBe(0);
    await blocked();
    await inside("sh", "-ec", "echo 'exit 1' > /usr/local/bin/pico-wireguard");
    await runtime.stop(name);
    // Simulate a failure while handing the key to the helper during a restart. No worker
    // should run until the original VPN configuration can be applied successfully.
    const network = launch.network!;
    const broken = { ...network, wireGuard: { ...network.wireGuard!, config: "invalid test configuration\n" } };
    await expect(runtime.ensure({ ...launch, network: broken })).rejects.toThrow(/Could not start WireGuard/);
    expect((await podman.state(name)).state).toBe("exited");
    expect((await podman.state(helper)).state).toBe("exited");
    await runtime.ensure(launch);
    expect(await inside("dpkg-query", "-W", "pico-apt-check")).toContain("1.0");
    expect(await inside("curl", "--noproxy", "*", "-fsS", "--max-time", "5", "http://10.77.15.1:8080/Packages")).toContain("pico-apt-check");
    const down = await podman.exec(["exec", helper, "ip", "link", "del", "pico-wg"]);
    expect(down.code, down.stderr).toBe(0);
    expect(await model()).toBe("local model");
    await blocked();
    const rules = await podman.exec(["exec", helper, "iptables", "-S", "OUTPUT"]);
    expect(rules.stdout).toContain("-P OUTPUT DROP");
  } finally {
    modelServer.close();
    blockedServer.close();
    if (peer) await podman.exec(["rm", "-f", "-t", "1", peer]);
    await cleanup();
  }
});
