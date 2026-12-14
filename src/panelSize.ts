export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 248;
export const TERMINAL_MIN = 130;
export const TERMINAL_MAX = 520;
export const TERMINAL_DEFAULT = 220;
export const TERMINAL_COLLAPSED = 36;
export const GRAPH_MIN = 120;
export const GRAPH_MAX = 600;
export const GRAPH_DEFAULT = 240;

export function clampSize(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function readStoredSize(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const next = clampSize(value, min, max);
  return next === fallback ? undefined : next;
}

export function readResizeSize(event: unknown): number | null {
  if (typeof event === "number" && Number.isFinite(event)) return event;
  if (typeof event === "object" && event !== null && "size" in event) {
    const size = (event as { size: unknown }).size;
    if (typeof size === "number" && Number.isFinite(size)) return size;
  }
  return null;
}
