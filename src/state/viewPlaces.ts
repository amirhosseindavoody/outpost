// What the window shows of the views now: their places, which one the first
// sidebar is on, and the drag that is moving one of them.
import { signal, untracked } from "nsh";
import { defaultViewLayout, moveBeside, moveToBar, moveToSecond, stackOf, VIEWS, type View, type ViewLayout, type ViewPlaces } from "./views";

/** Where a drop would put the views that are dragged. */
export type DropPlace =
  | { kind: "section"; view: View; after: boolean }
  | { kind: "icon"; view: View; after: boolean }
  | { kind: "bar" }
  | { kind: "second" };

/** What a drag of an icon or of a view's header carries. */
export type DraggedViews = { views: View[] };

/** The views that a drag carries, or null for a drag of something else. */
export function draggedViews(value: unknown): View[] | null {
  const views = (value as Partial<DraggedViews> | null)?.views;
  return Array.isArray(views) && views.length ? views : null;
}

export const viewLayout = signal<ViewLayout>(defaultViewLayout());
/** The view that the first sidebar was last asked to show. */
export const activeView = signal<View>("explorer");
/** The first sidebar is shown. */
export const sidebarVisible = signal(true);
/** Whether a view has anything to show now: not when its module is off, for example. */
const offers = signal<readonly View[]>(VIEWS);
/** The workspace on screen says it. Most have the same views, and then nothing draws again. */
export function setOfferedViews(next: readonly View[]) {
  if (next.join() !== untracked(offers).join()) offers.set(next);
}
export const draggingViews = signal<View[] | null>(null);
export const dropPlace = signal<DropPlace | null>(null);

export const offered = (views: View[]) => views.filter((view) => offers().includes(view));

/** The stack that the first sidebar shows: the one with the active view, else the first there is. */
export function leftStack(): View[] {
  const groups = viewLayout().left.map(offered).filter((group) => group.length > 0);
  return groups.find((group) => group.includes(activeView())) ?? groups[0] ?? [];
}

export const rightStack = (): View[] => offered(viewLayout().right);
export const secondSidebarShown = (): boolean => rightStack().length > 0 && !viewLayout().hidden;

/** `view` is stacked with others, so its header folds it. */
export const isStacked = (view: View): boolean => offered(stackOf(viewLayout(), view)).length > 1;
export const isFolded = (view: View): boolean => isStacked(view) && viewLayout().folded.includes(view);

/** `view` is in a sidebar and open there. The first sidebar counts as open while it is put away. */
export const viewShown = (view: View): boolean =>
  !isFolded(view) && (leftStack().includes(view) || (rightStack().includes(view) && !viewLayout().hidden));

const change = (next: Partial<ViewLayout>) => viewLayout.set({ ...untracked(viewLayout), ...next });

export function setFolded(view: View, folded: boolean) {
  const rest = untracked(viewLayout).folded.filter((item) => item !== view);
  change({ folded: folded ? [...rest, view] : rest });
}

export const setSecondSidebar = (next: { hidden?: boolean; width?: number }) => change(next);

/** Keeps the heights that the user dragged. */
export const setHeights = (heights: ViewLayout["heights"]) => change({ heights: { ...untracked(viewLayout).heights, ...heights } });

/** Shows `view` where it is, unfolded. */
export function showView(view: View) {
  const layout = untracked(viewLayout);
  if (layout.folded.includes(view)) setFolded(view, false);
  if (layout.right.includes(view)) {
    if (layout.hidden) change({ hidden: false });
  } else {
    activeView.set(view);
    sidebarVisible.set(true);
  }
}

/** Moves `views` to where they were dropped, or to where a menu sends them, and shows them there. */
export function placeViews(views: View[], place: DropPlace) {
  const layout = untracked(viewLayout);
  const moved: ViewPlaces = place.kind === "section" ? moveBeside(layout, views, place.view, place.after)
    : place.kind === "second" ? moveToSecond(layout, views)
    : place.kind === "icon" ? moveToBar(layout, views, place.view, place.after)
    : moveToBar(layout, views);
  if (moved === layout) return;
  // Heights were set beside other neighbors, so they mean nothing in another stack.
  const heights = Object.fromEntries(Object.entries(layout.heights).filter(([view]) => !views.includes(view as View)));
  change({ ...moved, heights });
  // An icon that only changed its place in the bar changes nothing in the sidebar.
  const reordered = place.kind === "icon" && layout.left.some((group) => group.length === views.length && views.every((view) => group.includes(view)));
  if (!reordered) showView(views[0]!);
}

export function resetViews() {
  viewLayout.set(defaultViewLayout());
}

let left: ReturnType<typeof setTimeout> | undefined;

/** The drag is over `place`, or over a part of the window that takes no view. */
export function dragOver(views: View[], place: DropPlace | null) {
  clearTimeout(left);
  if (untracked(draggingViews)?.join() !== views.join()) draggingViews.set(views);
  if (JSON.stringify(untracked(dropPlace)) !== JSON.stringify(place)) dropPlace.set(place);
}

/** The drag left what it was over. It is still on its way when it comes over something else at once. */
export function dragLeft() {
  dropPlace.set(null);
  clearTimeout(left);
  left = setTimeout(endDrag, 120);
}

export function endDrag() {
  clearTimeout(left);
  draggingViews.set(null);
  dropPlace.set(null);
}

export function drop(views: View[], place: DropPlace | null) {
  endDrag();
  if (place) placeViews(views, place);
}
