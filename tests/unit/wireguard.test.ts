import { describe, expect, it } from "vitest";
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

  it("rejects split tunneling and hooks", () => {
    expect(() => parseWireGuard(config.replace("0.0.0.0/0", "10.0.0.0/8"))).toThrow("AllowedIPs");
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
