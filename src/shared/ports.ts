import type { PortForward } from "./types";

export const MAX_PORT_FORWARDS = 16;

export function isTcpPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function sanitizePortForwards(value: unknown): PortForward[] {
  if (!Array.isArray(value)) return [];
  const result = new Map<number, PortForward>();
  for (const entry of value) {
    if (result.size >= MAX_PORT_FORWARDS) break;
    if (!entry || !isTcpPort(entry.containerPort) || (entry.hostPort !== null && !isTcpPort(entry.hostPort))) continue;
    if (!result.has(entry.containerPort)) result.set(entry.containerPort, { containerPort: entry.containerPort, hostPort: entry.hostPort });
  }
  return [...result.values()];
}
