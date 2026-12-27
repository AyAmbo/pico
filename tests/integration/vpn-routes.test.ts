import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { importWireGuard, planWireGuard } from "../../src/main/container/wireguard";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { testSession } from "./session";

const responder = `
import socket,struct,http.server,threading,sys
ip=sys.argv[1]
def dns():
 sock=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
 sock.bind((ip,53))
 while True:
  q,addr=sock.recvfrom(1024)
  sock.sendto(q[:2]+struct.pack("!HHHHH",0x8180,1,1,0,0)+q[12:29]+struct.pack("!HHHIH4B",49164,1,1,30,4,192,0,2,45),addr)
threading.Thread(target=dns,daemon=True).start()
class Reply(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200)
  self.end_headers()
  self.wfile.write(ip.encode())
if len(sys.argv)>2:
 class V6(http.server.HTTPServer):
  address_family=socket.AF_INET6
 v6=V6((sys.argv[2],8080),Reply)
 threading.Thread(target=v6.serve_forever,daemon=True).start()
http.server.HTTPServer((ip,8080),Reply).serve_forever()
`;

it("keeps three independent tunnels, DNS, a local exception and the default route separate", async () => {
  const { podman, runtime, plan, inside, cleanup, name, image } = await testSession();
  const dir = mkdtempSync(join(tmpdir(), "pico-vpn-test-"));
  const peers: string[] = [];
  async function setup(n: number, allowed: string) {
    const ip = "10." + n + ".0.";
    const dual = allowed.includes(":");
    const started = await podman.exec(["run", "--rm", "-d", "--cap-add", "NET_ADMIN", "--network", "slirp4netns", "-p", "127.0.0.1::51820/udp", image]);
    expect(started.code, started.stderr).toBe(0);
    const peer = started.stdout.trim();
    peers.push(peer);
    const run = (...args: string[]) => podman.exec(["exec", peer, ...args]);
    const port = (await podman.exec(["port", peer, "51820/udp"])).stdout.trim().split(":").at(-1);
    const key = randomBytes(32).toString("base64");
    const client = await podman.exec(["exec", "-i", peer, "wg", "pubkey"], { input: key + "\n" });
    const conf = await run(
      "sh",
      "-ec",
      `
      ip link add test-wg type wireguard
      ip addr add ${ip}1/24 dev test-wg
      ${dual ? "ip -6 addr add fd82::1/64 dev test-wg nodad" : ""}
      wg genkey | wg set test-wg listen-port 51820 private-key /dev/stdin peer ${client.stdout.trim()} allowed-ips ${ip}2/32${dual ? ",fd82::2/128" : ""}
      ip link set test-wg up
      wg show test-wg public-key`,
    );
    expect(conf.code, conf.stderr).toBe(0);
    expect((await podman.exec(["exec", "-d", peer, "python3", "-c", responder, ip + "1", ...(dual ? ["fd82::1"] : [])])).code).toBe(0);
    const file = join(dir, "network-" + n + ".conf");
    writeFileSync(
      file,
      `[Interface]
PrivateKey = ${key}
Address = ${ip}2/32${dual ? ", fd82::2/128" : ""}
DNS = 10.81.0.1
[Peer]
PublicKey = ${conf.stdout.trim()}
Endpoint = 10.0.2.2:${port}
AllowedIPs = ${allowed}`,
    );
    return importWireGuard(dir, file);
  }
  try {
    const main = await setup(80, "0.0.0.0/0");
    const a = await setup(81, "10.81.0.0/16");
    const b = await setup(82, "10.82.0.0/16, fd82::/64");
    const make = async (first: string, additional: (typeof main)[]) => {
      const routes = additional.map((p) => ({ profileId: p.id, networks: p.allowedIPs }));
      return plan({
        container: { ...DEFAULT_CONTAINER, network: "wireguard", wireGuardHostPorts: [1234], wireGuardLan: true, wireGuardRoutes: routes },
        lanSubnets: ["10.81.0.0/16"],
        wireGuard: await planWireGuard(dir, first, undefined, routes),
      });
    };
    const network = await make(main.id, [a, b]);
    expect(network.network!.runArgs.join(" ")).not.toContain("PrivateKey");
    await runtime.ensure(network);
    const read = (n: number) => inside("curl", "--noproxy", "*", "-fsS", "--max-time", "5", "http://10." + n + ".0.1:8080");
    for (const n of [80, 81, 82]) expect(await read(n)).toBe("10." + n + ".0.1");
    const v6 = () => inside("curl", "--noproxy", "*", "-fsS", "--max-time", "5", "http://[fd82::1]:8080");
    expect(await v6()).toBe("10.82.0.1");
    expect(await inside("ip", "route", "get", "192.0.2.55")).toMatch(/dev pico-wg /);
    expect(await inside("ip", "route", "get", "10.0.2.2")).not.toContain("pico-wg");
    expect(await inside("getent", "ahostsv4", "example.com.")).toContain("192.0.2.45");
    const status = await runtime.testWireGuard(network);
    expect(status.peers).toHaveLength(3);
    expect(status.peers?.every((x) => x.handshakeAge !== null)).toBe(true);
    expect(status.resolvers[0]).toMatchObject({ routed: true, udp: expect.any(Number) });
    const started = async () => (await podman.exec(["inspect", "--format", "{{.State.StartedAt}}", name])).stdout;
    const start = await started();
    expect(start.trim()).not.toBe("");
    await runtime.ensure(network);
    expect(await started()).toBe(start);
    expect(await read(82)).toBe("10.82.0.1");
    const helper = network.network!.name;
    expect((await podman.exec(["exec", helper, "ip", "link", "del", "pico-wg1"])).code).toBe(0);
    expect((await podman.exec(["exec", name, "ip", "route", "get", "10.81.0.1"])).code).not.toBe(0);
    const split = await make(a.id, [b]);
    await runtime.ensure(split);
    for (const n of [81, 82]) expect(await read(n)).toBe("10." + n + ".0.1");
    expect((await podman.exec(["exec", name, "ip", "route", "get", "192.0.2.55"])).code).not.toBe(0);
    expect(await v6()).toBe("10.82.0.1");
    await runtime.stop(name);
    await runtime.ensure(split);
    expect(await read(82)).toBe("10.82.0.1");
  } finally {
    for (const peer of peers) await podman.exec(["rm", "-f", "-t", "1", peer]);
    rmSync(dir, { recursive: true, force: true });
    await cleanup();
  }
});
