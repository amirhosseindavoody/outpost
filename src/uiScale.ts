// How large the window draws itself: `appearance.uiZoom` in client.json.
// Native Shell has no scale of its own for an app to set, so outpost's sizes
// grow instead: the ones in theme.ts when they are read, and the others
// through `px`. Both follow the zoom in whatever reads them while it draws.
import { signal } from "nsh";

/** Zooms are written in percent. */
export const DEFAULT_ZOOM = 100;
export const MIN_ZOOM = 80;
export const MAX_ZOOM = 200;

export function validZoom(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < MIN_ZOOM || rounded > MAX_ZOOM) return undefined;
  return rounded;
}

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value)));
}

const scale = signal(1);

/** The window's zoom: 1 for 100%. */
export const uiScale = () => scale();

const content = signal(1);

/** The zoom of what is read and written: the editor, the terminals, the previews. */
export const contentScale = () => content();

export function setUiScale(next: number) {
  scale.set(Number.isFinite(next) && next > 0 ? next : 1);
}

export function setContentScale(next: number) {
  content.set(Number.isFinite(next) && next > 0 ? next : 1);
}

/** A length at the window's zoom, in whole points. A hairline stays one. */
export function px(length: number): number {
  const by = scale();
  return by === 1 || Math.abs(length) <= 1 ? length : Math.round(length * by);
}

/** What `px` made of a length, back at 100%: to keep a size that was dragged. */
export const unscaled = (length: number) => length / scale();

/** `sizes`, each read at the window's zoom. */
export function scaled<T extends Record<string, number>>(sizes: T, size: (length: number) => number = px): { readonly [K in keyof T]: number } {
  const at = {} as { [K in keyof T]: number };
  for (const name of Object.keys(sizes) as (keyof T)[]) {
    const length = sizes[name];
    Object.defineProperty(at, name, { enumerable: true, get: () => size(length) });
  }
  return at;
}

/** A text size at the window's zoom, in half points. */
export const textPx = (length: number) => scale() === 1 ? length : Math.round(length * scale() * 2) / 2;
