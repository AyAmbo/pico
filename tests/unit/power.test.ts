import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { onBattery, TurnPower } from "../../src/main/app/power";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../../src/main/app/settings";

function setup() {
  vi.useFakeTimers();
  const blocker = { start: vi.fn(() => 0), stop: vi.fn(), isStarted: vi.fn(() => true) };
  const battery = vi.fn(async () => false);
  const wake = vi.fn();
  const failed = vi.fn();
  const power = new TurnPower(blocker, battery, wake, failed);
  onTestFinished(() => {
    power.dispose();
    vi.useRealTimers();
  });
  return { blocker, battery, wake, failed, power };
}

it("uses AC only for old or invalid settings", () => {
  for (const keepAwake of [undefined, true, "on", "always", "off"]) {
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, keepAwake } as typeof DEFAULT_SETTINGS).keepAwake).toBe(
      keepAwake === "always" || keepAwake === "off" ? keepAwake : "ac",
    );
  }
});

it("only considers system power supplies, including USB-C and multiple batteries", async () => {
  const root = mkdtempSync(join(tmpdir(), "pico-power-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  function supply(name: string, ...values: string[]) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "uevent"), values.map((x) => "POWER_SUPPLY_" + x).join("\n"));
  }
  supply("mouse", "TYPE=Battery", "SCOPE=Device", "STATUS=Discharging");
  supply("slot", "TYPE=Battery", "PRESENT=0");
  expect(await onBattery(() => false, root)).toBe(false);
  expect(await onBattery(() => true, root)).toBe(true);
  supply("BAT0", "TYPE=Battery", "STATUS=Discharging");
  expect(await onBattery(() => false, root)).toBe(true);
  supply("AC", "TYPE=Mains", "ONLINE=0");
  supply("USB", "TYPE=USB_PD", "ONLINE=1");
  expect(await onBattery(() => true, root)).toBe(false);
  supply("USB", "TYPE=USB_PD", "ONLINE=0");
  expect(await onBattery(() => false, root)).toBe(true);
  supply("BAT0", "TYPE=Battery", "STATUS=Charging");
  expect(await onBattery(() => true, root)).toBe(false);
});

it("shares one app-only request across sessions and releases it as soon as the last stops", async () => {
  const { power, blocker } = setup();
  power.update(true, "ac");
  power.update(true, "ac");
  await vi.advanceTimersByTimeAsync(20000);
  expect(blocker.start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
  power.update(false, "ac");
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("tracks power source changes and mode switches without renderer activity", async () => {
  const { power, blocker, battery } = setup();
  battery.mockResolvedValue(true);
  power.update(true, "ac");
  await vi.advanceTimersByTimeAsync(0);
  expect(blocker.start).not.toHaveBeenCalled();
  battery.mockResolvedValue(false);
  await vi.advanceTimersByTimeAsync(10000);
  expect(blocker.start).toHaveBeenCalledTimes(1);
  battery.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(10000);
  expect(blocker.stop).toHaveBeenCalledTimes(1);
  power.update(true, "always");
  expect(blocker.start).toHaveBeenCalledTimes(2);
  power.update(true, "off");
  expect(blocker.stop).toHaveBeenCalledTimes(2);
  power.resume();
  expect(blocker.start).toHaveBeenCalledTimes(2);
});

it("ignores a delayed battery read after switching modes or shutting down", async () => {
  const { power, blocker } = setup();
  power.update(true, "ac");
  power.update(true, "off");
  await vi.advanceTimersByTimeAsync(0);
  expect(blocker.start).not.toHaveBeenCalled();
  power.update(true, "always");
  power.update(true, "ac");
  power.dispose();
  await vi.advanceTimersByTimeAsync(20000);
  power.update(true, "always");
  expect(blocker.start).toHaveBeenCalledTimes(1);
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
});

it("keeps checking the session if the desktop power service fails and warns once", async () => {
  const { power, blocker, wake, failed } = setup();
  power.update(true, "always");
  blocker.stop.mockImplementation(() => {
    throw new Error("unavailable");
  });
  power.resume();
  expect(wake).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  power.update(false, "always");
  power.dispose();
  await vi.advanceTimersByTimeAsync(20000);
  expect(failed).toHaveBeenCalledOnce();
});

it("refreshes on resume and detects missed Linux events even when sleep prevention is off", async () => {
  const { power, blocker, wake } = setup();
  power.update(true, "always");
  power.suspend();
  vi.setSystemTime(Date.now() + 90000);
  power.resume();
  await vi.advanceTimersByTimeAsync(10000);
  expect(wake).toHaveBeenCalledTimes(1);
  expect(blocker.stop).toHaveBeenCalledTimes(1);
  expect(blocker.start).toHaveBeenCalledTimes(2);
  power.update(true, "off");
  vi.setSystemTime(Date.now() + 90000);
  await vi.advanceTimersByTimeAsync(20000);
  expect(wake).toHaveBeenCalledTimes(2);
  power.dispose();
  power.resume();
  expect(wake).toHaveBeenCalledTimes(2);
});
