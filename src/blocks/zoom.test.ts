import { expect, test } from "nsh/test";
import { fitView, keepInPane, moveBy, stepScale, wheelScale, zoomAt } from "./zoom";

const pane = { width: 400, height: 300 };

test("a large picture fits and a small one keeps its size", () => {
  expect(fitView({ width: 720, height: 200 }, pane)).toEqual({ scale: 0.5, x: 20, y: 100, fit: true });
  expect(fitView({ width: 100, height: 100 }, pane)).toEqual({ scale: 1, x: 150, y: 100, fit: true });
});

test("zooming keeps the point under the pointer", () => {
  const picture = { width: 1000, height: 1000 };
  const view = { scale: 1, x: -300, y: -200, fit: false };
  const at = { x: 100, y: 50 };
  const next = zoomAt(view, 2, at, picture, pane);
  expect(next.scale).toBe(2);
  expect((at.x - next.x) / next.scale).toBe((at.x - view.x) / view.scale);
  expect((at.y - next.y) / next.scale).toBe((at.y - view.y) / view.scale);
  expect(zoomAt(view, 1000, at, picture, pane).scale).toBe(32);
});

test("a picture never leaves its pane", () => {
  const picture = { width: 1000, height: 100 };
  const view = keepInPane({ scale: 1, x: 500, y: 500, fit: false }, picture, pane);
  expect([view.x, view.y]).toEqual([20, 100]);
  expect(moveBy(view, -5000, 0, picture, pane).x).toBe(400 - 1000 - 20);
  expect(moveBy(view, 10, 10, picture, pane)).toBe(view);
});

test("steps through round scales", () => {
  expect(stepScale(0.43, 1)).toBe(0.5);
  expect(stepScale(1, 1)).toBe(1.5);
  expect(stepScale(1, -1)).toBe(0.75);
  expect(stepScale(32, 1)).toBe(32);
  expect(wheelScale(1, -1, "lines") > 1).toBe(true);
  expect(wheelScale(1, 100, "points") < 1).toBe(true);
});
