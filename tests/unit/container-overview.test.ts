import { describe, expect, it } from "vitest";
import { networkRates, parseNetworkFiles } from "../../src/main/container/overview";

describe("container network overview", () => {
  it("counts interface and loopback traffic, avoids double counting WireGuard, and lists only TCP listeners", () => {
    const devices = [
      "lo: 512 2 0 0 0 0 0 0 512 2 0 0 0 0 0 0",
      "tap0: 1230 4 0 0 0 0 0 0 444 3 0 0 0 0 0 0",
      "pico-wg12: 512 2 0 0 0 0 0 0 512 2 0 0 0 0 0 0",
      "pico-wg: 400 2 0 0 0 0 0 0 100 1 0 0 0 0 0 0",
    ];
    const tcp = [
      "0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000",
      "1: 00000000000000000000000001000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000",
      "2: 0100007F:0BB9 0100007F:26CC 01 00000000:00000000",
      "3: 00000000:13D3 00000000:0000 0A 00000000:00000000",
    ];
    expect(parseNetworkFiles([...devices, ...tcp].join("\n"))).toEqual({ counters: { received: 1742, sent: 956 }, listeningTcp: [3000, 5075] });
    expect(parseNetworkFiles("unavailable").counters).toBeUndefined();
  });

  it("calculates rates between samples and leaves rates unknown after a restart or counter reset", () => {
    const previous = { received: 300, sent: 200, at: 1000, startedAt: 500 };
    const next = { received: 800, sent: 260, at: 3500, startedAt: 500 };
    expect(networkRates(next, previous)).toMatchObject({ receivedPerSecond: 200, sentPerSecond: 24 });
    expect(networkRates(next, undefined).sentPerSecond).toBeNull();
    expect(networkRates({ ...next, startedAt: 3000 }, previous).receivedPerSecond).toBeNull();
    expect(networkRates({ ...next, sent: 5 }, previous).sentPerSecond).toBeNull();
  });
});
