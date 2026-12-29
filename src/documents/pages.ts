// A document's pages stacked into one picture, which the zoom pane moves and
// scales, and the pages of it that the pane shows.
import { keepInPane, ZOOM_MARGIN, type Size, type ZoomView } from "../blocks/zoom";

/** Room between two pages, at 100%. */
export const PAGE_GAP = 14;

/** Where a page is in the stack, at 100%. */
export type PlacedPage = { page: number; left: number; top: number; width: number; height: number };

/** Places pages given in hundredths of a point, centered one under another. A point is 4/3 of a pixel. */
export function stackPages(sizes: readonly (readonly [number, number])[]): { pages: PlacedPage[]; size: Size } {
  const pixels = sizes.map(([width, height]) => ({ width: width / 75, height: height / 75 }));
  const width = Math.max(0, ...pixels.map((page) => page.width));
  let top = 0;
  const pages = pixels.map((page, index) => {
    const placed = { page: index + 1, left: (width - page.width) / 2, top, ...page };
    top += page.height + PAGE_GAP;
    return placed;
  });
  return { pages, size: { width, height: Math.max(0, top - PAGE_GAP) } };
}

/** The pane's width filled, as large as 150%, with the same part of the document at its top. */
export function fitWidth(picture: Size, pane: Size, current?: ZoomView): ZoomView {
  const scale = Math.max(0.05, Math.min(1.5, (pane.width - 2 * ZOOM_MARGIN) / picture.width));
  const y = current && current.y < 0 ? current.y * (scale / current.scale) : ZOOM_MARGIN;
  return keepInPane({ scale, x: 0, y, fit: true }, picture, pane);
}

/** The pages in the pane, and one more on each side so that scrolling finds them drawn. */
export function pagesInView(pages: readonly PlacedPage[], view: ZoomView, pane: Size): PlacedPage[] {
  const top = -view.y / view.scale;
  const bottom = top + pane.height / view.scale;
  const first = pages.findIndex((page) => page.top + page.height >= top);
  if (first < 0) return pages.slice(-1);
  let last = first;
  while (last + 1 < pages.length && pages[last + 1]!.top <= bottom) last += 1;
  return pages.slice(Math.max(0, first - 1), last + 2);
}

/** The page at the pane's upper third: the one being read. */
export function pageRead(pages: readonly PlacedPage[], view: ZoomView, pane: Size): number {
  const at = (pane.height / 3 - view.y) / view.scale;
  let read = 1;
  for (const page of pages) if (page.top <= at) read = page.page;
  return read;
}

/** The width to draw a page at: steps of about a third, so that zooming draws few times. */
export function drawnWidth(width: number): number {
  const step = Math.ceil(Math.log(Math.max(width, 200) / 200) / Math.log(1.35));
  return Math.min(6000, Math.round(200 * 1.35 ** step));
}
