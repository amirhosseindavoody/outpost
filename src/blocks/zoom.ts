// Where a zoomed picture or page sits in its pane. `x` and `y` are the
// picture's top left corner in the pane; `fit` keeps it fitted as the pane
// changes size.

export type Size = { width: number; height: number };
export type ZoomView = { scale: number; x: number; y: number; fit: boolean };

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 32;
/** Room kept around a fitted picture. */
export const ZOOM_MARGIN = 20;

const STEPS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Centers what fits; what doesn't can move until its edge meets the pane's. */
export function keepInPane(view: ZoomView, picture: Size, pane: Size): ZoomView {
  const along = (offset: number, length: number, room: number) =>
    length <= room ? (room - length) / 2 : clamp(offset, room - length - ZOOM_MARGIN, ZOOM_MARGIN);
  return {
    ...view,
    x: Math.round(along(view.x, picture.width * view.scale, pane.width)),
    y: Math.round(along(view.y, picture.height * view.scale, pane.height)),
  };
}

/** The whole picture in the pane, never larger than it is. */
export function fitView(picture: Size, pane: Size): ZoomView {
  const scale = clamp(
    Math.min(1, (pane.width - 2 * ZOOM_MARGIN) / picture.width, (pane.height - 2 * ZOOM_MARGIN) / picture.height),
    0.001,
    1,
  );
  return keepInPane({ scale, x: 0, y: 0, fit: true }, picture, pane);
}

/** Zooms to `scale`, with the point of the picture under `at` staying there. */
export function zoomAt(view: ZoomView, scale: number, at: { x: number; y: number }, picture: Size, pane: Size): ZoomView {
  const next = clamp(scale, Math.min(MIN_SCALE, view.scale), MAX_SCALE);
  const ratio = next / view.scale;
  return keepInPane({ scale: next, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio, fit: false }, picture, pane);
}

export function moveBy(view: ZoomView, x: number, y: number, picture: Size, pane: Size): ZoomView {
  const moved = keepInPane({ ...view, x: view.x + x, y: view.y + y }, picture, pane);
  return moved.x === view.x && moved.y === view.y ? view : moved;
}

/** The next round scale up or down. */
export function stepScale(scale: number, direction: 1 | -1): number {
  const steps = direction > 0 ? STEPS : [...STEPS].reverse();
  return steps.find((step) => direction > 0 ? step > scale * 1.01 : step < scale * 0.99) ?? scale;
}

/** The scale after a wheel turn: a notch is a tenth, a touchpad moves by points. */
export function wheelScale(scale: number, delta: number, mode: "points" | "lines"): number {
  return scale * Math.exp(-clamp(mode === "lines" ? delta * 0.1 : delta * 0.004, -0.7, 0.7));
}
