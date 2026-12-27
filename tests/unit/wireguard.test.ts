import { describe, expect, it } from "vitest";
import { networkPrefix, validateRoutes, vpnRoutes } from "@shared/vpn-routes";
import { isPrivateLanSubnet } from "@shared/wireguard";
import { parseWireGuard } from "../../src/main/container/wireguard";
import { sanitizeContainer } from "../../src/main/policy/policy-service";
import { networkNarrowed } from "../../src/main/sessions/session-service";

const key = "a".repeat(43) + "=";
const config = `[Interface]
PrivateKey = ${key}
Address = 10.77.15.2/32, fd00::2/128
DNS = 10.77.15.1
[Peer]
PublicKey = ${key}
Endpoint = vpn.example.test:51820
AllowedIPs = 0.0.0.0/0, ::/0
`;

describe("WireGuard import", () => {
  it("passes only native WireGuard fields to the interface and pins the resolved endpoint", () => {
    const vpn = parseWireGuard(config);
    expect(vpn.addresses).toEqual(["10.77.15.2/32", "fd00::2/128"]);
    expect(vpn.dns).toEqual(["10.77.15.1"]);
    expect(vpn.ipv6).toBe(true);
    expect(vpn.configFor("2001:db8::1")).toContain("Endpoint = [2001:db8::1]:51820");
    expect(vpn.configFor("192.0.2.1")).not.toMatch(/Address|DNS|example/);
  });

  it("accepts routed prefixes, rejects missing routes and hooks", () => {
    expect(parseWireGuard(config.replace("0.0.0.0/0", "10.0.0.0/8")).allowedIPs).toContain("10.0.0.0/8");
    expect(() => parseWireGuard(config.replace(/^AllowedIPs.*$/m, ""))).toThrow("AllowedIPs");
    expect(() => parseWireGuard(config.replace("[Peer]", "PreUp = echo test\n[Peer]"))).toThrow("without hooks");
  });
});

describe("WireGuard local access", () => {
  it("keeps older profiles tunnel-only and admits only valid, non-DNS host ports", () => {
    expect(sanitizeContainer({ network: "wireguard" })).toMatchObject({ wireGuardLan: false, wireGuardHostPorts: [] });
    const config = sanitizeContainer({ wireGuardLan: true, wireGuardHostPorts: [0, 1234, 53, 853, 5353, 1234, 11434, 65536, 1.5] });
    expect(config.wireGuardLan).toBe(true);
    expect(config.wireGuardHostPorts).toEqual([1234, 11434]);
  });

  it("limits LAN exceptions to prefixes contained in private IPv4 or unique-local IPv6 space", () => {
    for (const net of ["10.0.0.0/8", "172.16.0.0/12", "172.31.23.1/32", "192.168.1.0/24", "fc00::/7", "fd01::12/64"]) {
      expect(isPrivateLanSubnet(net), net).toBe(true);
    }
    for (const net of [
      "0.0.0.0/0",
      "10.1.1.1/7",
      "172.16.0.0/11",
      "172.32.0.0/16",
      "192.168.0.0/15",
      "192.168.1.256/24",
      "169.254.0.0/16",
      "fd00::/6",
      "fd00:::/64",
      "2001:db8::/32",
      "192.168.1.1/24,0.0.0.0/0",
    ]) {
      expect(isPrivateLanSubnet(net), net).toBe(false);
    }
  });

  it("revokes host ports and LAN routes immediately, while additions can wait for the run", () => {
    const strict = { mode: "wireguard", wireGuardProfileId: "vpn", subnets: [], hosts: [], dns: false };
    const host = { ...strict, wireGuardHostPorts: [1234] };
    const both = { ...host, subnets: ["192.168.1.0/24"] };
    expect(networkNarrowed(strict, host)).toBe(false);
    expect(networkNarrowed(host, both)).toBe(false);
    expect(networkNarrowed(host, strict)).toBe(true);
    expect(networkNarrowed(both, host)).toBe(true);
    expect(networkNarrowed(both, { ...both, wireGuardHostPorts: [11434] })).toBe(true);
    expect(networkNarrowed(both, { ...both, subnets: ["10.1.1.0/24"] })).toBe(true);
  });
});

describe("WireGuard route selection", () => {
  const main = { id: "main", name: "internet", allowedIPs: ["0.0.0.0/0", "::/0"], dns: [], defaultDns: true, ipv6: true };
  const networks = ["10.8.0.0/16", "fd01::/48"];
  const lab = { ...main, id: "lab", name: "lab", allowedIPs: networks };
  const office = { ...main, id: "office" };
  const route = (...pairs: [string, string[]][]) =>
    validateRoutes(
      main,
      pairs.map(([profileId, networks]) => ({ profileId, networks })),
      [main, lab, office],
    );
  it("canonicalizes IPv6, accepts more specific subnets and keeps old defaults", () => {
    expect(networkPrefix("10.8.3.15/16")).toBe("10.8.0.0/16");
    expect(route(["office", ["10.0.0.0/8"]], ["lab", ["10.8.23.0/24", "fd01:0::/64"]])[1]?.networks).toEqual(["10.8.23.0/24", "fd01::/64"]);
    expect(vpnRoutes(undefined)).toEqual([]);
    expect(sanitizeContainer({ network: "wireguard" }).wireGuardRoutes).toEqual([]);
  });
  it("refuses ambiguous, missing and out-of-scope routes before launch", () => {
    expect(() => route(["missing", networks])).toThrow("Select");
    expect(() => route(["lab", networks], ["office", ["fd01:0:0::/48"]])).toThrow("already assigned");
    expect(() => route(["main", networks])).toThrow("once");
    expect(() => route(["lab", networks], ["lab", ["10.8.0.0/25"]])).toThrow("once");
    expect(() => route(["lab", ["10.0.0.0/8"]])).toThrow("outside");
    expect(() => route(["office", ["::/0"]])).toThrow("default");
    expect(() => route(["office", ["10.8.0.2/16"]])).toThrow("network address");
    expect(() => route(["office", ["10.8.0.1/33"]])).toThrow("CIDR");
    expect(() => vpnRoutes([{}])).toThrow();
    expect(() => validateRoutes({ ...main, listenPort: 2000 }, [{ profileId: "lab", networks }], [{ ...lab, listenPort: 2000 }])).toThrow("ListenPort");
  });
});
