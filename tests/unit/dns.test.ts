import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connectionWarning, DEFAULT_DNS, resolveDns, sanitizeDns, type ResolverCheck } from "@shared/wireguard";
import { DnsMonitor, selectResolvers } from "../../src/main/container/dns";
import { sanitizeContainer } from "../../src/main/policy/policy-service";
import { importWireGuard, listWireGuard, planWireGuard } from "../../src/main/container/wireguard";
import { networkNarrowed } from "../../src/main/sessions/session-service";

const vpn = { dns: ["10.0.0.1", "10.0.0.2", "fd00::1", "fd00::2"], ipv6: true };
const current = { active: vpn.dns.slice(0, 3), source: "primary" as const };
const check = (address: string, udp: ResolverCheck["udp"], backup = false): ResolverCheck => ({ address, udp, tcp: 1, routed: true, backup });
const primary = check("10.0.0.1", 2);
const backup = check("10.1.0.1", 5, true);
const offline = check("10.0.0.1", "timeout");

describe("WireGuard DNS preferences", () => {
  it("uses the imported addresses in order and never enables a backup by default", () => {
    expect(sanitizeContainer({ network: "wireguard" }).wireGuardDns).toEqual(DEFAULT_DNS);
    expect(resolveDns(DEFAULT_DNS, vpn)).toEqual({ dns: vpn.dns, fallback: [] });
    expect(sanitizeDns({ primary: { provider: "vpn" }, fallback: { provider: "invalid" as never } }).fallback).toBeNull();
    expect(resolveDns({ primary: { provider: "cloudflare" }, fallback: { provider: "google" } }, vpn)).toEqual({
      dns: ["1.1.1.1", "1.0.0.1"],
      fallback: ["8.8.8.8", "8.8.4.4"],
    });
  });

  it("accepts only literal unicast addresses supported by this tunnel", () => {
    const resolve = (ip: string, ipv6 = true) => resolveDns({ primary: { provider: "custom", addresses: [ip] }, fallback: null }, { ...vpn, ipv6 });
    for (const value of [
      "",
      "127.0.0.1",
      "::1",
      "::",
      "::ffff:7f00:1",
      "224.0.0.1",
      "ff02::1",
      "fd00::2%eth0",
      "10.1.2.3/32",
      "199.1.999.0",
      "--dns",
      "dns.test",
      "1.1.1.1\nsearch foo",
    ])
      expect(() => resolve(value)).toThrow();
    expect(() => resolve("fd00::1", false)).toThrow("IPv6");
    expect(resolve("FD00:0::1").dns).toEqual(["fd00::1"]);
    expect(() => resolveDns({ primary: { provider: "vpn" }, fallback: { provider: "custom", addresses: ["fd00:0::1"] } }, vpn)).toThrow("different");
  });

  it("applies DNS independently of the original file and excludes key material from profile summaries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-vpn-"));
    try {
      const file = join(dir, "test.conf");
      const key = "x".repeat(43) + "=";
      writeFileSync(
        file,
        `[Interface]
PrivateKey = ${key}
Address = 10.77.0.1/32
[Peer]
PublicKey = ${key}
AllowedIPs = 0.0.0.0/0
Endpoint = 192.0.2.1:51820`,
      );
      const profile = importWireGuard(dir, file);
      expect(profile.defaultDns).toBe(true);
      expect(profile.dns).toEqual(["1.1.1.1"]);
      expect(JSON.stringify(listWireGuard(dir))).not.toContain(key);
      const selected = await planWireGuard(dir, profile.id, { primary: { provider: "google" }, fallback: { provider: "vpn" } });
      expect(selected.fallback).toEqual(["1.1.1.1"]);
      expect(selected.dns).toEqual(["8.8.8.8", "8.8.4.4"]);
      expect((await planWireGuard(dir, profile.id)).dns).toEqual(profile.dns);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a DNS privacy change as an immediate network change", () => {
    const src = { mode: "wireguard", wireGuardProfileId: "file", hosts: [], subnets: [], dns: false, wireGuardDns: DEFAULT_DNS };
    const withFallback = { ...src, wireGuardDns: { ...DEFAULT_DNS, fallback: { provider: "google" as const } } };
    expect(networkNarrowed(withFallback, src)).toBe(true);
    expect(networkNarrowed(src, structuredClone(src))).toBe(false);
  });
});

describe("DNS failover", () => {
  it("distinguishes broken lookups from a failed tunnel, a partial outage and a working VPN", () => {
    const report = { checkedAt: 1, handshakeAge: 5, internet: true, lookup: false, resolvers: [offline], ...current };
    expect(connectionWarning(report)).toContain("Internet works");
    expect(connectionWarning({ ...report, internet: false, handshakeAge: null })).toContain("No VPN handshake");
    expect(connectionWarning({ ...report, lookup: true, resolvers: [primary, offline] })).toContain("some DNS checks failed");
    expect(connectionWarning({ ...report, lookup: true, resolvers: [primary] })).toBe("");
  });
  it("tries all primary servers before using backup, including a working fourth server", () => {
    const fourth = check("fd00::2", 10);
    expect(selectResolvers([offline, offline, offline, fourth, backup], current)).toMatchObject({ source: "primary", active: ["fd00::2"] });
    expect(selectResolvers([offline, backup], current)).toMatchObject({ source: "fallback", active: [backup.address] });
    expect(selectResolvers([check("10.0.0.1", "no answer"), backup], current).source).toBe("primary");
    expect(selectResolvers([offline, { ...backup, routed: false }], current)).toMatchObject({ ...current, warning: expect.any(String) });
  });

  it("recovers automatically, preserves the bind mount and stops polling after shutdown", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-resolver-"));
    const file = join(dir, "resolv.conf"),
      protectedFile = join(dir, "keep");
    writeFileSync(protectedFile, "untouched");
    symlinkSync(protectedFile, file);
    vi.useFakeTimers();
    const probe = vi
      .fn()
      .mockResolvedValueOnce({ resolvers: [offline, backup] })
      .mockResolvedValue({ resolvers: [primary] });
    const notify = vi.fn();
    const monitor = new DnsMonitor(file, "helper", vpn.dns, probe, notify);
    try {
      const inode = statSync(file).ino;
      await Promise.all([monitor.refresh(), monitor.refresh()]);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(readFileSync(file, "utf8").trim()).toBe("nameserver " + backup.address);
      await vi.advanceTimersByTimeAsync(30000);
      expect(readFileSync(file, "utf8").trim()).toBe("nameserver " + primary.address);
      expect(statSync(file).ino).toBe(inode);
      expect(readFileSync(protectedFile, "utf8")).toBe("untouched");
      expect(notify).toHaveBeenCalledTimes(2);
      monitor.close();
      await vi.advanceTimersByTimeAsync(60000);
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      monitor.close();
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
