// Where each view of the activity bar shows: behind an icon in the activity
// bar, under another view as an accordion, or in the second sidebar. This is
// the logic; src/state/viewPlaces.ts holds what the window shows now.
import { SIDEBAR_MAX, SIDEBAR_MIN, clampSize } from "../panelSize";
import type { Sidebar } from "../session";

export type View = Sidebar;

export const VIEWS: readonly View[] = ["explorer", "git", "agents", "search", "tours", "workspaces"];

export interface ViewPlaces {
  /** One icon of the activity bar each, with the views stacked behind it from top to bottom. */
  left: View[][];
  /** The views in the second sidebar, from top to bottom. */
  right: View[];
}

/** What state.json keeps about the views. It is the window's, not a workspace's, so that nothing moves when the workspace changes. */
export interface ViewLayout extends ViewPlaces {
  /** Views folded to their header where they are stacked. */
  folded: View[];
  /** Heights of stacked views that the user has set. They count in proportion to each other. */
  heights: Partial<Record<View, number>>;
  /** The width of the second sidebar. */
  width: number;
  /** The second sidebar is put away. */
  hidden: boolean;
}

export const SECOND_SIDEBAR_DEFAULT = 232;
/** The least a stacked view gets when its neighbor grows. */
export const SECTION_MIN = 72;

/** The list of workspaces starts in the second sidebar, where it stays in sight whatever the first one shows. */
export function defaultViewLayout(): ViewLayout {
  return {
    left: VIEWS.filter((view) => view !== "workspaces").map((view) => [view]),
    right: ["workspaces"],
    folded: [],
    heights: {},
    width: SECOND_SIDEBAR_DEFAULT,
    hidden: false,
  };
}

/** The views that share a sidebar with `view`, itself included. */
export function stackOf(places: ViewPlaces, view: View): View[] {
  return places.right.includes(view) ? places.right : places.left.find((group) => group.includes(view)) ?? [view];
}

function without(places: ViewPlaces, views: readonly View[]): ViewPlaces {
  const rest = (list: View[]) => list.filter((view) => !views.includes(view));
  return { left: places.left.map(rest).filter((group) => group.length > 0), right: rest(places.right) };
}

/** Puts `views` directly above or below `target`, in its stack. */
export function moveBeside(places: ViewPlaces, views: readonly View[], target: View, after: boolean): ViewPlaces {
  if (!views.length || views.includes(target)) return places;
  const rest = without(places, views);
  const insert = (list: View[]) => {
    const at = list.indexOf(target);
    return at < 0 ? list : [...list.slice(0, at + (after ? 1 : 0)), ...views, ...list.slice(at + (after ? 1 : 0))];
  };
  return { left: rest.left.map(insert), right: insert(rest.right) };
}

/** Puts `views` at the end of the second sidebar. */
export function moveToSecond(places: ViewPlaces, views: readonly View[]): ViewPlaces {
  const rest = without(places, views);
  return { left: rest.left, right: [...rest.right, ...views] };
}

/** Gives `views` one icon of their own, beside the icon that `anchor` is behind, or as the last one. */
export function moveToBar(places: ViewPlaces, views: readonly View[], anchor: View | null = null, after = true): ViewPlaces {
  if (!views.length) return places;
  const own = places.left.findIndex((group) => group.length === views.length && group.every((view) => views.includes(view)));
  if (anchor !== null && views.includes(anchor) && own >= 0) return places;
  const rest = without(places, views);
  const at = anchor === null ? -1 : rest.left.findIndex((group) => group.includes(anchor));
  if (at < 0) {
    // Dropped on the bar's empty part: an icon that is there already keeps its place.
    return own >= 0 ? places : { left: [...rest.left, [...views]], right: rest.right };
  }
  const left = [...rest.left];
  left.splice(at + (after ? 1 : 0), 0, [...views]);
  return { left, right: rest.right };
}

const isView = (value: unknown): value is View => typeof value === "string" && (VIEWS as readonly string[]).includes(value);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** The saved layout. A view that the file does not name, one that is newer than the file for example, goes to its first place. */
export function extractViewLayout(json: string): ViewLayout {
  const first = defaultViewLayout();
  let saved: Record<string, unknown>;
  try {
    saved = record(record(JSON.parse(json || "{}")).views);
  } catch {
    return first;
  }
  const seen = new Set<View>();
  const take = (value: unknown) => list(value).filter(isView).filter((view) => !seen.has(view) && Boolean(seen.add(view)));
  const right = take(saved.right);
  const left = list(saved.left).map(take).filter((group) => group.length > 0);
  for (const view of VIEWS) {
    if (seen.has(view)) continue;
    if (first.right.includes(view)) right.push(view);
    else left.push([view]);
  }
  const heights: ViewLayout["heights"] = {};
  for (const [view, height] of Object.entries(record(saved.heights))) {
    if (isView(view) && typeof height === "number" && Number.isFinite(height) && height > 0) heights[view] = Math.round(height);
  }
  return {
    left,
    right,
    folded: list(saved.folded).filter(isView),
    heights,
    width: typeof saved.width === "number" && Number.isFinite(saved.width) ? clampSize(saved.width, SIDEBAR_MIN, SIDEBAR_MAX) : first.width,
    hidden: saved.hidden === true,
  };
}

/** `json` with the layout in it, or without one when nothing was moved. */
export function updateViewLayoutDoc(json: string, layout: ViewLayout): string {
  let doc: Record<string, unknown>;
  try {
    doc = { ...record(JSON.parse(json || "{}")) };
  } catch {
    doc = {};
  }
  if (JSON.stringify(layout) === JSON.stringify(defaultViewLayout())) delete doc.views;
  else doc.views = layout;
  return JSON.stringify(doc);
}
