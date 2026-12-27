import ip from "ipaddr.js";
import type { WireGuardProfile } from "./types";

export interface VpnRoute {
  profileId: string;
  networks: string[];
}

/** Never silently drop a malformed route. A missing route could send private traffic to the default peer. */
export function vpnRoutes(value: unknown): VpnRoute[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("Invalid WireGuard network list.");
  return value.map((row) => {
    if (!row || typeof row.profileId !== "string" || !Array.isArray(row.networks) || !row.networks.every((n: unknown) => typeof n === "string"))
      throw Error("Invalid WireGuard network entry.");
    return { profileId: row.profileId, networks: [...row.networks] };
  });
}
export function networkPrefix(value: string) {
  const v6 = value.includes(":");
  if (
    !/^[a-f0-9:.]+\/(?:0|[1-9]\d?\d?)$/i.test(value) ||
    !(v6 ? ip.IPv6.isValidCIDR(value) : ip.IPv4.isValidCIDR(value) && ip.IPv4.isValidFourPartDecimal(value.split("/")[0]!))
  )
    throw Error("Use a network in CIDR form, such as 10.20.0.0/16.");
  const net = v6 ? ip.IPv6.networkAddressFromCIDR(value) : ip.IPv4.networkAddressFromCIDR(value);
  return net.toString() + "/" + value.split("/")[1];
}
function within(value: string, allowed: string) {
  const [addr, bits] = ip.parseCIDR(value);
  const [base, size] = ip.parseCIDR(allowed);
  return addr.kind() === base.kind() && bits >= size && addr.match(base, size);
}
export function validateRoutes(primary: WireGuardProfile, routes: VpnRoute[], profiles: WireGuardProfile[]) {
  const used = new Set([primary.id]);
  const ports = new Set([primary.listenPort]);
  const assigned = new Set(primary.allowedIPs.filter((c) => !c.endsWith("/0")));
  return routes.map(({ profileId, networks }) => {
    const profile = profiles.find((p) => p.id === profileId);
    if (!profile) throw Error("Select a configuration for each network.");
    if (used.has(profileId)) throw Error("Each WireGuard configuration can be used once per session.");
    if (profile.listenPort && ports.has(profile.listenPort))
      throw Error("Two configurations specify the same ListenPort. Use distinct ports or omit ListenPort.");
    if (!networks.length) throw Error("Enter at least one network for " + profile.name + ".");
    used.add(profileId);
    ports.add(profile.listenPort);
    return {
      profileId,
      networks: networks.map((value) => {
        const cidr = networkPrefix(value);
        if (cidr.endsWith("/0")) throw Error("Only the primary configuration can have a default route.");
        if (ip.parseCIDR(value)[0].toString() !== cidr.split("/")[0]) throw Error("Use the network address " + cidr + " or a single host prefix.");
        if (!profile.allowedIPs.some((net) => within(cidr, net))) throw Error(cidr + " is outside the AllowedIPs in " + profile.name + ".");
        if (assigned.has(cidr)) throw Error(cidr + " is already assigned. Choose a distinct route.");
        assigned.add(cidr);
        return cidr;
      }),
    };
  });
}
