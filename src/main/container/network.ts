import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";

const VIRTUAL_IFACE = /^(lo|docker|br-|veth|podman|cni|virbr|vnet|tap|tun|flannel|cali|kube|vmnet|vboxnet|zt|tailscale|wg|lxc|lxd|incus)/;

/** Network address of an interface address in CIDR form. */
export function cidrNetwork(address: string, prefix: number): string | null {
  const parts = address.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const ip = ((parts[0] as number) << 24) | ((parts[1] as number) << 16) | ((parts[2] as number) << 8) | (parts[3] as number);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const net = (ip & mask) >>> 0;
  return `${net >>> 24}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${prefix}`;
}

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./];

/** Subnets of the host's physical LAN interfaces (private ranges only). */
export function detectLanSubnets(): string[] {
  const out = new Set<string>();
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.internal) continue;
      if (a.family === "IPv4" && PRIVATE_V4.some((r) => r.test(a.address))) {
        const prefix = Number.parseInt((a.cidr ?? "").split("/")[1] ?? "24", 10);
        const net = cidrNetwork(a.address, Number.isFinite(prefix) ? prefix : 24);
        if (net) out.add(net);
      } else if (a.family === "IPv6" && /^f[cd]/i.test(a.address) && a.cidr) {
        out.add(a.cidr);
      }
    }
  }
  return [...out].sort();
}

export function isValidCidr(s: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(s.trim());
  if (v4) return v4.slice(1, 5).every((n) => Number(n) <= 255) && Number(v4[5]) <= 32;
  return /^[0-9a-f:]+\/\d{1,3}$/i.test(s.trim()) && Number(s.split("/")[1]) <= 128;
}

export function isValidHost(s: string): boolean {
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(s.trim());
}

/** Hosts of well-known model providers (used by "allow model provider APIs"). */
export const PROVIDER_HOSTS: Record<string, string[]> = {
  anthropic: ["api.anthropic.com"],
  openai: ["api.openai.com"],
  "openai-codex": ["chatgpt.com", "auth.openai.com"],
  google: ["generativelanguage.googleapis.com"],
  openrouter: ["openrouter.ai"],
  mistral: ["api.mistral.ai"],
  groq: ["api.groq.com"],
  xai: ["api.x.ai"],
  deepseek: ["api.deepseek.com"],
  cerebras: ["api.cerebras.ai"],
  zai: ["api.z.ai"],
  fireworks: ["api.fireworks.ai"],
  together: ["api.together.xyz", "api.together.ai"],
  huggingface: ["router.huggingface.co"],
  "github-copilot": ["api.githubcopilot.com", "api.github.com"],
};

export function hostsFromBaseUrls(urls: string[]): string[] {
  const out = new Set<string>();
  for (const u of urls) {
    try {
      out.add(new URL(u).hostname);
    } catch {
      /* ignore */
    }
  }
  return [...out];
}

/**
 * Resolve host names to IPv4 addresses on the host (for `--add-host` and allowlist rules), so LAN
 * containers need no DNS of their own. IP literals pass through; unresolvable names are skipped.
 */
export async function resolveHosts(names: string[], timeoutMs = 3000): Promise<{ host: string; ip: string }[]> {
  const uniq = [...new Set(names.map((n) => n.trim().toLowerCase()).filter((n) => isValidHost(n) && n !== "localhost"))];
  const results = await Promise.all(
    uniq.map(async (host) => {
      if (isIP(host)) return isIP(host) === 4 ? [{ host, ip: host }] : [];
      const found = await Promise.race([
        lookup(host, { all: true, family: 4 }).catch(() => []),
        new Promise<{ address: string }[]>((r) => setTimeout(() => r([]), timeoutMs).unref?.()),
      ]);
      return [...new Set(found.map((a) => a.address))].sort().map((ip) => ({ host, ip }));
    }),
  );
  return results.flat();
}
