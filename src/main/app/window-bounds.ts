import type { WindowState } from "@shared/types";

type Area = Required<Pick<WindowState, "x" | "y" | "width" | "height">>;

/** Keep a reachable top edge, including on monitors to the left of the primary. */
export function windowBounds(saved: WindowState, primary: Area, displays: Area[]): Area {
  const { x, y } = saved;
  const size = (n: number, fallback: number, min: number) => (Number.isSafeInteger(n) && n > 0 ? Math.max(min, n) : fallback);
  const width = size(saved.width, 1360, 720);
  const height = size(saved.height, 860, 480);
  if (x != null && y != null && Number.isSafeInteger(x) && Number.isSafeInteger(y)) {
    const area = displays.find((a) => y >= a.y && y + 48 <= a.y + a.height && x + 120 <= a.x + a.width && x + Math.min(width, a.width) >= a.x + 120);
    if (area) return { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) };
  }
  const w = Math.min(width, primary.width);
  const h = Math.min(height, primary.height);
  return { x: primary.x + Math.floor((primary.width - w) / 2), y: primary.y + Math.floor((primary.height - h) / 2), width: w, height: h };
}
