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
