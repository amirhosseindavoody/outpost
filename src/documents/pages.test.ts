import { expect, test } from "nsh/test";
import { drawnWidth, fitWidth, pageRead, pagesInView, stackPages } from "./pages";

const letter = [61200, 79200] as const;

test("pages are stacked, and only those near the pane are drawn", () => {
  const { pages, size } = stackPages([letter, [79200, 61200], letter, letter]);
  expect(size).toEqual({ width: 1056, height: 816 + 3 * 1056 + 3 * 14 });
  expect(pages[0]).toEqual({ page: 1, left: 120, top: 0, width: 816, height: 1056 });
  expect(pages[1]!.top).toBe(1070);
  const pane = { width: 1096, height: 500 };
  const view = fitWidth(size, pane);
  expect(view).toEqual({ scale: 1, x: 20, y: 20, fit: true });
  expect(pagesInView(pages, view, pane).map((page) => page.page)).toEqual([1, 2]);
  const moved = { ...view, y: -1000, fit: false };
  expect(pagesInView(pages, moved, pane).map((page) => page.page)).toEqual([1, 2, 3]);
  expect(pageRead(pages, moved, pane)).toBe(2);
  // A wider pane keeps the place in the document.
  expect(fitWidth(size, { width: 568, height: 500 }, moved).y).toBe(-500);
});

test("a page is drawn at a few widths only", () => {
  expect(new Set(Array.from({ length: 400 }, (_, i) => drawnWidth(800 + i))).size).toBe(2);
  expect(drawnWidth(900) >= 900).toBe(true);
  expect(drawnWidth(100_000)).toBe(6000);
});
