import { isTcpPort } from "./ports";

/** DNS always follows the WireGuard policy, even for an overlapping local subnet. */
export function isWireGuardHostPort(port: unknown): port is number {
  return isTcpPort(port) && port !== 53 && port !== 853 && port !== 5353;
}

export function wireGuardHostPorts(value: unknown): number[] {
  return Array.isArray(value) ? [...new Set(value.filter(isWireGuardHostPort))] : [];
}

/** The whole prefix must be private, including when the address has host bits set. */
export function isPrivateLanSubnet(value: string): boolean {
  const match = /^([a-f0-9:.]+)\/([1-9]\d{0,2})$/i.exec(value);
  if (!match) return false;
  const address = match[1]!;
  const bits = Number(match[2]);
  if (/^f[cd][a-f0-9]{2}:/i.test(address)) {
    if (bits < 7 || bits > 128) return false;
    try {
      // Use the same IPv6 parser in both the renderer and the main process.
      new URL(`http://[${address}]/`);
      return true;
    } catch {
      return false;
    }
  }
  const octets = address.split(".");
  if (bits > 32 || octets.length !== 4 || octets.some((s) => !/^(0|[1-9]\d{0,2})$/.test(s) || Number(s) > 255)) return false;
  const [a, b = 0] = octets.map(Number);
  return (a === 10 && bits >= 8) || (a === 172 && b >= 16 && b <= 31 && bits >= 12) || (a === 192 && b === 168 && bits >= 16);
}

export type DnsProvider = "vpn" | "cloudflare" | "google" | "custom";
export type DnsChoice = { provider: DnsProvider; addresses?: string[] };
export type DnsSettings = { primary: DnsChoice; fallback: DnsChoice | null };
export const DEFAULT_DNS: DnsSettings = { primary: { provider: "vpn" }, fallback: null };
export const DNS_PRESETS = { cloudflare: ["1.1.1.1", "1.0.0.1"], google: ["8.8.8.8", "8.8.4.4"] };

export interface DnsStatus {
  active: string[];
  source: "primary" | "fallback";
  warning?: string;
}

export type DnsResult = number | "timeout" | "failed" | "blocked" | "no answer";
export interface ResolverCheck {
  address: string;
  udp: DnsResult;
  tcp: DnsResult;
  routed: boolean;
  backup: boolean;
}
export interface ConnectionReport {
  peers?: { name: string; networks: string[]; handshakeAge: number | null }[];
  checkedAt: number;
  handshakeAge: number | null;
  internet: boolean;
  resolvers: ResolverCheck[];
  active: string[];
  source: DnsStatus["source"];
  lookup: boolean;
}

export function connectionWarning(r: ConnectionReport) {
  if (r.peers && !r.peers.some((p) => p.networks.includes("0.0.0.0/0")) && !r.internet)
    return "No default IPv4 route. Only selected VPN networks and local exceptions are available.";
  if (r.resolvers.some((row) => !row.routed)) return "Some DNS routes do not use WireGuard. Pico skipped those requests.";
  if (r.internet && !r.lookup) return "Internet works, but the session cannot resolve names. Check the DNS servers below.";
  if (r.handshakeAge === null) return "No VPN handshake. Check the endpoint and whether another session is using the same key.";
  if (r.peers?.some((p) => p.handshakeAge === null)) return "A tunnel has no handshake yet. Idle tunnels may stay quiet until used.";
  if (!r.lookup) return "The session could not resolve the test name.";
  if (!r.internet) return "DNS works. The internet test endpoint did not respond.";
  if (r.source === "fallback") return "The session is using backup DNS. Pico will switch back when the primary responds.";
  if (r.resolvers.some((row) => typeof row.udp !== "number" || typeof row.tcp !== "number"))
    return "Lookups work, but some DNS checks failed. Review each server below.";
  return "";
}

// Shared by the editor and main. Accept literal addresses only. A scope ID or a
// mapped IPv4 address would make the route check ambiguous.
function literal(value: string) {
  if (/^(?:0|[1-9]\d?\d?)(?:\.(?:0|[1-9]\d?\d?)){3}$/.test(value)) {
    const parts = value.split(".").map(Number);
    if (parts.every((n) => n < 256) && parts[0] && parts[0] !== 127 && parts[0] < 224) return value;
  }
  if (/^[0-9a-f:]{2,39}$/i.test(value) && value.includes(":")) {
    try {
      const ip = new URL("http://[" + value + "]/").hostname.slice(1, -1);
      if (!/^(::(?:1)?$|::ffff:|ff[0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(ip)) return ip;
    } catch {
      /* Invalid address */
    }
  }
  throw Error("Enter valid DNS server IP addresses. Loopback and multicast addresses are unavailable.");
}

export function sanitizeDns(value: DnsSettings | undefined): DnsSettings {
  const clean = (v: DnsChoice | undefined): DnsChoice => {
    if (v?.provider === "cloudflare" || v?.provider === "google") return { provider: v.provider };
    if (v?.provider === "custom") {
      const addresses = Array.isArray(v.addresses)
        ? v.addresses
            .slice(0, 9)
            .filter((s) => typeof s === "string")
            .map((s) => s.trim().slice(0, 64))
        : [];
      return { provider: "custom", addresses };
    }
    return { provider: "vpn" };
  };
  return {
    primary: clean(value?.primary),
    fallback: value?.fallback && ["vpn", "cloudflare", "google", "custom"].includes(value.fallback.provider) ? clean(value.fallback) : null,
  };
}

export function dnsServers(choice: DnsChoice, vpn: { dns: string[]; ipv6: boolean }) {
  const list = choice.provider === "vpn" ? vpn.dns : choice.provider === "custom" ? (choice.addresses ?? []) : DNS_PRESETS[choice.provider];
  if (!list.length || list.length > 8) throw Error("Choose between one and eight DNS addresses.");
  const ips = [...new Set(list.map(literal))];
  if (!vpn.ipv6 && ips.some((ip) => ip.includes(":"))) throw Error("IPv6 DNS needs an IPv6 tunnel address and a matching IPv6 route.");
  return ips;
}

export function resolveDns(settings: DnsSettings, vpn: { dns: string[]; ipv6: boolean }) {
  const dns = dnsServers(settings.primary, vpn);
  const fallback = settings.fallback ? dnsServers(settings.fallback, vpn).filter((ip) => !dns.includes(ip)) : [];
  if (settings.fallback && !fallback.length) throw Error("Choose a backup with a different DNS address.");
  return { dns, fallback };
}
