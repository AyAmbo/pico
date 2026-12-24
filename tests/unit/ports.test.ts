import { describe, expect, it } from "vitest";
import { isTcpPort, MAX_PORT_FORWARDS, sanitizePortForwards } from "@shared/ports";

describe("saved port forwards", () => {
  it("accepts a pinned local port and automatic local port, and ignores invalid or duplicate rows", () => {
    expect(
      sanitizePortForwards([
        { containerPort: 3000, hostPort: null },
        { containerPort: 3000, hostPort: 3001 },
        { containerPort: 8080, hostPort: 18080 },
        { containerPort: 0, hostPort: 12000 },
        { containerPort: 3030, hostPort: "13030" },
        null,
      ]),
    ).toEqual([
      { containerPort: 3000, hostPort: null },
      { containerPort: 8080, hostPort: 18080 },
    ]);
  });

  it("bounds the number of listeners and accepts only integer TCP ports", () => {
    const requested = Array.from({ length: MAX_PORT_FORWARDS + 4 }, (_, i) => ({ containerPort: 3000 + i, hostPort: null }));
    expect(sanitizePortForwards(requested)).toEqual(requested.slice(0, MAX_PORT_FORWARDS));
    expect(isTcpPort(65535)).toBe(true);
    expect(isTcpPort(65536)).toBe(false);
    expect(isTcpPort(12.5)).toBe(false);
  });
});
