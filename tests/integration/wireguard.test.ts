import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { parseWireGuard } from "../../src/main/container/wireguard";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { buildProbe, checkBounds, testSession } from "./session";

// The first server accepts TCP but silently drops UDP until recovery.
// The second server records every contact so disabled fallback is observable.
const dnsFixture = `
import os, socketserver, struct, threading, time
def reply(query, address):
    if address.endswith('.3'):
        open('/tmp/backup-used', 'a').close()
    return (query[:2] + struct.pack('!HHHHH',0x8180,1,1,0,0) + query[12:] +
            struct.pack('!HHHIH4B',49164,1,1,30,4,192,0,2,45))
class UDP(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        address = self.server.server_address[0]
        if address.endswith('.1') and not os.path.exists('/tmp/recovered'):
            return
        sock.sendto(reply(data, address), self.client_address)
class TCP(socketserver.StreamRequestHandler):
    def handle(self):
        length, = struct.unpack('!H',self.rfile.read(2))
        data = reply(self.rfile.read(length), self.server.server_address[0])
        self.wfile.write(struct.pack('!H',len(data)) + data)
for address in ['10.77.15.1','10.77.15.3']:
    for server, handler in [(socketserver.UDPServer,UDP),(socketserver.TCPServer,TCP)]:
        threading.Thread(target=server((address,53),handler).serve_forever,daemon=True).start()
open('/tmp/dns-ready','w').close()
time.sleep(180)
`;

// The test mirror is reachable only over a local WireGuard tunnel. The overlapping host and
// LAN /32 also exercise the direct-route exceptions without relying on any public service.
it("downloads packages over WireGuard while keeping the local model exception and firewall intact", async () => {
  const { podman, runtime, plan, name, inside, checkService, cleanup, image } = await testSession();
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
    const result = await checkService(launch, [
      "http://10.77.15.1:8080/Packages",
      "http://host.containers.internal:" + modelPort + "/v1/models",
      "http://" + host + ":" + blockedPort + "/",
    ]);
    expect(result.results).toEqual([200, 200, 0]);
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

    expect((await podman.exec(["exec", peer, "ip", "addr", "add", "10.77.15.3/32", "dev", "test-wg"])).code).toBe(0);
    expect((await podman.exec(["exec", "-d", peer, "python3", "-c", dnsFixture])).code).toBe(0);
    const primary = { ...network.wireGuard!, dns: ["10.77.15.1"] };
    const withDns = (fallback?: string[]) =>
      plan({
        container: { ...DEFAULT_CONTAINER, network: "wireguard", wireGuardLan: true, wireGuardHostPorts: [modelPort] },
        lanSubnets: ["10.77.15.0/24"],
        wireGuard: { ...primary, fallback },
      });
    const strict = withDns();
    await runtime.ensure(strict);
    const onPeer = async (...args: string[]) => (await podman.exec(["exec", peer, ...args])).code;
    expect(await onPeer("test", "-f", "/tmp/dns-ready")).toBe(0);
    expect(await model()).toBe("local model");
    const failed = await runtime.testWireGuard(strict);
    expect(failed.lookup).toBe(false);
    expect(failed.handshakeAge).not.toBeNull();
    expect(failed.resolvers).toEqual([{ address: primary.dns[0], udp: "timeout", tcp: expect.any(Number), routed: true, backup: false }]);
    expect(await onPeer("test", "-e", "/tmp/backup-used")).toBe(1);

    const automatic = withDns(["10.77.15.3"]);
    await runtime.ensure(automatic);
    const workerId = (await podman.state(name)).id;
    const resolve = () => inside("getent", "ahostsv4", "example.com.");
    expect(runtime.dnsStatus(name)).toMatchObject({ source: "fallback", active: ["10.77.15.3"] });
    expect(await resolve()).toContain("192.0.2.45");
    expect(await onPeer("test", "-f", "/tmp/backup-used")).toBe(0);
    expect(await inside("cat", "/etc/resolv.conf")).toContain("nameserver 10.77.15.3");
    expect(await inside("grep", "-E", " /etc/resolv.conf [^ ]+ ro,", "/proc/self/mounts")).toContain(" ro,");
    expect(await onPeer("touch", "/tmp/recovered")).toBe(0);
    const recovered = await runtime.testWireGuard(automatic);
    expect(recovered).toMatchObject({ source: "primary", active: ["10.77.15.1"], lookup: true });
    expect(recovered.resolvers.every((row) => row.routed && typeof row.udp === "number" && typeof row.tcp === "number")).toBe(true);
    expect(await resolve()).toContain("192.0.2.45");
    expect((await podman.state(name)).id).toBe(workerId);
    await runtime.stop(name);
    expect(runtime.dnsStatus(name)).toBeUndefined();
    await onPeer("rm", "-f", "/tmp/backup-used");
    await runtime.ensure(automatic);
    expect(await resolve()).toContain("192.0.2.45");
    expect(await onPeer("test", "-e", "/tmp/backup-used")).toBe(1);
  } finally {
    modelServer.close();
    blockedServer.close();
    if (peer) await podman.exec(["rm", "-f", "-t", "1", peer]);
    await cleanup();
  }
});
