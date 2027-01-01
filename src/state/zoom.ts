// The two zooms, `appearance.contentZoom` and `appearance.uiZoom` in
// client.json: the text of the editor, the terminals and the previews, and the
// whole window.
import { effect, type Signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import { isPlainObject, tryParseJsonObject, type ConfigPayload } from "../settings";
import { DEFAULT_ZOOM, clampZoom, setContentScale, setUiScale, validZoom } from "../uiScale";

export type ZoomKind = "contentZoom" | "uiZoom";

const STEP = 10;

/** client.json with `change` made to its zooms. One at 100% is left out. */
export function zoomedConfig(json: string, change: (zoom: number, kind: ZoomKind) => number): string {
  const document = tryParseJsonObject(json);
  const appearance = isPlainObject(document.appearance) ? { ...document.appearance } : {};
  for (const kind of ["contentZoom", "uiZoom"] as const) {
    const next = clampZoom(change(validZoom(appearance[kind]) ?? DEFAULT_ZOOM, kind));
    if (next === DEFAULT_ZOOM) delete appearance[kind];
    else appearance[kind] = next;
  }
  const { appearance: _, ...rest } = document;
  return JSON.stringify(Object.keys(appearance).length ? { ...rest, appearance } : rest);
}

/** What takes the content zoom's keys while it is open: a picture shown large. */
export type Zoomable = { step: (direction: 1 | -1) => void; fit: () => void };
const inFront: Zoomable[] = [];

/** Gives the keys to `what` until the returned function runs. */
export function zoomInstead(what: Zoomable): () => void {
  inFront.push(what);
  return () => { inFront.splice(inFront.indexOf(what), 1); };
}

/** What the zoom commands do. Keeps the window at its zooms as the settings change. */
export function createZooms(options: {
  config: Signal<ConfigPayload>;
  zooms: () => Record<ZoomKind, number>;
  reportError: (failure: unknown) => void;
}) {
  effect(() => { setUiScale(options.zooms().uiZoom / 100); setContentScale(options.zooms().contentZoom / 100); });
  // Presses in a row wait for each other, so that none counts from an old zoom.
  let last: Promise<unknown> = Promise.resolve();
  const change = (to: (zoom: number, kind: ZoomKind) => number) => {
    last = last.then(async () => {
      const json = zoomedConfig(options.config().json, to);
      options.config.set(JSON.parse(await WorkspaceHost.clientConfigUpdate(json)));
    }).catch(options.reportError);
  };
  const zoom = (kind: ZoomKind, direction: 1 | -1) => {
    const picture = kind === "contentZoom" ? inFront.at(-1) : undefined;
    if (picture) picture.step(direction);
    else change((now, of) => of === kind ? now + direction * STEP : now);
  };
  return {
    "zoom-content-in": () => zoom("contentZoom", 1),
    "zoom-content-out": () => zoom("contentZoom", -1),
    "zoom-ui-in": () => zoom(WorkspaceHost.numberPadPlus?.() ? "contentZoom" : "uiZoom", 1),
    "zoom-ui-out": () => zoom("uiZoom", -1),
    "zoom-reset": () => {
      const picture = inFront.at(-1);
      if (picture) picture.fit();
      else change(() => DEFAULT_ZOOM);
    },
  };
}
