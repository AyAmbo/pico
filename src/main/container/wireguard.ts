import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { isIP } from "node:net";
import { basename, join } from "node:path";
import { DEFAULT_DNS, resolveDns, type DnsSettings } from "@shared/wireguard";
import { writeJson } from "../core/json-store";
import { assertContainedDir, readNoFollow, readTextNoFollow } from "../core/safe-fs";

const MAX_CONF = 64 * 1024;
const NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const KEY = /^[A-Za-z0-9+/]{43}=$/;
const fields = {
  Interface: ["PrivateKey", "Address", "DNS", "MTU", "ListenPort"],
  Peer: ["PublicKey", "PresharedKey", "AllowedIPs", "Endpoint", "PersistentKeepalive"],
};
type Section = keyof typeof fields;

function cidr(value: string): number {
  const match = /^([^/]+)\/(\d{1,3})$/.exec(value);
  const family = match ? isIP(match[1]!) : 0;
  return family && Number(match?.[2]) <= (family === 4 ? 32 : 128) ? family : 0;
}

function integer(value: string | undefined, min: number, max: number): boolean {
  return value == null || (/^\d+$/.test(value) && Number(value) >= min && Number(value) <= max);
}

export function parseWireGuard(text: string) {
  const sections = { Interface: new Map<string, string>(), Peer: new Map<string, string>() };
  const seen = new Set<Section>();
  let section: Section | null = null;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.split("#", 1)[0]!.trim();
    if (!line) continue;
    if (line === "[Interface]" || line === "[Peer]") {
      section = line === "[Interface]" ? "Interface" : "Peer";
      if (seen.has(section)) throw new Error("Use a WireGuard configuration with one interface and one peer.");
      seen.add(section);
      continue;
    }
    const field = /^([A-Za-z]+)\s*=\s*(\S.*)$/.exec(line);
    if (!section || !field || !fields[section].includes(field[1]!) || sections[section].has(field[1]!)) {
      throw new Error(`Unsupported WireGuard setting on line ${i + 1}. Use a full-tunnel client configuration without hooks.`);
    }
    sections[section].set(field[1]!, field[2]!);
  }
  const { Interface: iface, Peer: peer } = sections;
  const privateKey = iface.get("PrivateKey");
  const publicKey = peer.get("PublicKey");
  const presharedKey = peer.get("PresharedKey");
  if (!KEY.test(privateKey ?? "") || !KEY.test(publicKey ?? "") || (presharedKey != null && !KEY.test(presharedKey))) {
    throw new Error("The WireGuard configuration contains an invalid key.");
  }
  const list = (value: string | undefined) => value?.split(",").map((part) => part.trim()) ?? [];
  const addresses = list(iface.get("Address"));
  const allowed = list(peer.get("AllowedIPs"));
  const ipv4 = allowed.includes("0.0.0.0/0");
  const ipv6 = allowed.includes("::/0");
  if (
    addresses.some((ip) => !cidr(ip)) ||
    allowed.some((ip) => !cidr(ip)) ||
    !ipv4 ||
    !addresses.some((ip) => cidr(ip) === 4) ||
    (ipv6 && !addresses.some((ip) => cidr(ip) === 6))
  ) {
    throw new Error("WireGuard requires an IPv4 tunnel address and AllowedIPs = 0.0.0.0/0. For IPv6, also include its address and ::/0.");
  }
  const dns = list(iface.get("DNS") ?? "1.1.1.1");
  if (dns.some((ip) => isIP(ip) !== 4 && !(ipv6 && isIP(ip) === 6))) throw new Error("WireGuard DNS must use IP addresses inside the tunnel.");
  const endpoint = /^(?:\[([a-fA-F0-9:]+)\]|([a-zA-Z0-9][a-zA-Z0-9.-]*)):(\d{1,5})$/.exec(peer.get("Endpoint") ?? "");
  if (!endpoint || !integer(endpoint[3], 1, 65535) || (endpoint[1] && isIP(endpoint[1]) !== 6)) throw new Error("Invalid WireGuard endpoint.");
  const listen = iface.get("ListenPort");
  const mtu = iface.get("MTU");
  const keepalive = peer.get("PersistentKeepalive");
  if (!integer(listen, 0, 65535) || !integer(mtu, 1280, 65535) || (keepalive !== "off" && !integer(keepalive, 0, 65535))) {
    throw new Error("Invalid WireGuard port, MTU or keepalive.");
  }
  return {
    addresses,
    dns,
    defaultDns: !iface.has("DNS"),
    mtu: mtu ?? "1420",
    ipv6,
    endpointHost: endpoint[1] ?? endpoint[2]!,
    endpointPort: endpoint[3]!,
    configFor: (resolved: string) => {
      const host = isIP(resolved) === 6 ? `[${resolved}]` : resolved;
      return (
        [
          "[Interface]",
          `PrivateKey = ${privateKey}`,
          ...(listen ? [`ListenPort = ${listen}`] : []),
          "FwMark = 51820",
          "[Peer]",
          `PublicKey = ${publicKey}`,
          ...(presharedKey ? [`PresharedKey = ${presharedKey}`] : []),
          `Endpoint = ${host}:${endpoint[3]}`,
          `AllowedIPs = ${allowed.join(", ")}`,
          ...(keepalive ? [`PersistentKeepalive = ${keepalive}`] : []),
        ].join("\n") + "\n"
      );
    },
  };
}

function storage(profileDir: string): string {
  const dir = join(profileDir, "wireguard");
  if (existsSync(dir)) assertContainedDir(dir, profileDir);
  return dir;
}

function readConfig(dir: string, id: string): { name: string; conf: string } | null {
  const text = readTextNoFollow(join(dir, `${id}.json`), 2 * MAX_CONF);
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return typeof value?.name === "string" && typeof value?.conf === "string" ? { name: value.name.slice(0, 120), conf: value.conf } : null;
  } catch {
    return null;
  }
}

export function listWireGuard(profileDir: string) {
  const dir = storage(profileDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((file) => {
      if (!file.endsWith(".json")) return [];
      const id = file.slice(0, -5);
      const config = NAME.test(id) ? readConfig(dir, id) : null;
      if (!config) return [];
      try {
        const { dns, defaultDns, ipv6 } = parseWireGuard(config.conf);
        return [{ id, name: config.name, dns, defaultDns, ipv6 }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function importWireGuard(profileDir: string, path: string) {
  const input = readNoFollow(path, { maxBytes: MAX_CONF });
  if (!input || input.size !== input.data.length) throw new Error("Select a regular WireGuard configuration file under 64 KB.");
  const conf = input.data.toString("utf8");
  const { dns, defaultDns, ipv6 } = parseWireGuard(conf);
  const dir = storage(profileDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const name = basename(path).slice(0, 120);
  writeJson(join(dir, `${id}.json`), { name, conf }, 0o600);
  return { id, name, dns, defaultDns, ipv6 };
}

export interface WireGuardLaunch {
  dns: string[];
  fallback?: string[];
  args: string[];
  config: string;
  version: string;
}

export async function planWireGuard(profileDir: string, id: string | null, settings: DnsSettings = DEFAULT_DNS): Promise<WireGuardLaunch> {
  const stored = id && NAME.test(id) ? readConfig(storage(profileDir), id) : null;
  if (!stored) throw new Error("Choose an imported WireGuard configuration in Container settings.");
  const conf = parseWireGuard(stored.conf);
  const endpoint = isIP(conf.endpointHost) ? conf.endpointHost : (await lookup(conf.endpointHost, { order: "ipv4first" })).address;
  const config = conf.configFor(endpoint);
  return {
    ...resolveDns(settings, conf),
    args: [conf.mtu, conf.ipv6 ? "1" : "0", endpoint, conf.endpointPort, ...conf.addresses],
    config,
    version: createHash("sha256").update(stored.conf).digest("hex"),
  };
}
