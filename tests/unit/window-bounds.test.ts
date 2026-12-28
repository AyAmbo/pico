import { describe, expect, it } from "vitest";
import { windowBounds } from "../../src/main/app/window-bounds";

const primary = { x: 0, y: 30, width: 1280, height: 900 };
const left = { x: -1920, y: -150, width: 1920, height: 1080 };
const normal = { x: -1700, y: -40, width: 1600, height: 970 };

describe("window placement", () => {
  it("keeps a reachable secondary display and centers after disconnect", () => {
    expect(windowBounds(normal, primary, [primary, left])).toEqual(normal);
    expect(windowBounds(normal, primary, [primary])).toEqual(primary);
    const stale = { x: 3340, y: 500, width: 1050, height: 800 };
    expect(windowBounds(stale, primary, [primary])).toEqual({ x: 115, y: 80, width: 1050, height: 800 });
  });
  it("restores a usable top edge and accepts negative monitor origins", () => {
    for (const point of [
      { x: 1270, y: 100 },
      { x: 120, y: 900 },
      { x: 50, y: -400 },
      { x: -815, y: 120 },
    ]) {
      expect(windowBounds({ ...point, width: 840, height: 600 }, primary, [primary])).toEqual({ x: 220, y: 180, width: 840, height: 600 });
    }
    expect(windowBounds({ width: 840, height: 600 }, left, [left])).toEqual({ x: -1380, y: 90, width: 840, height: 600 });
  });
  it("recovers from invalid sizes and partial coordinates", () => {
    expect(windowBounds({ x: 20, width: NaN, height: -1 }, primary, [primary])).toEqual({ x: 0, y: 50, width: 1280, height: 860 });
    expect(windowBounds({ x: 35, y: 55, width: 1, height: 2 }, primary, [primary])).toEqual({ x: 35, y: 55, width: 720, height: 480 });
  });
});
