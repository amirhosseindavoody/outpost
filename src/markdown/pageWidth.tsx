// How wide the text of a Markdown page is: the whole pane, or a column in its
// middle. Its two edges can be dragged, and the width is the same for every
// page and stays (`appearance.previewWidth` in client.json).
import { PanResponder, signal, untracked, View, type JSX } from "nsh";
import { t } from "../i18n";
import { colors, colorTransition } from "../ui/tokens";
import { px, unscaled } from "../uiScale";

/** The narrowest column, and how near the pane's edge a drag fills the pane. */
export const MIN_PAGE_WIDTH = 240;
const SNAP = 24;
/** Beside the text, where the handles are. */
const MARGIN = 24;
const HANDLE = 12;

/** The width in points, or null to fill the pane. */
export const pageWidth = signal<number | null>(null);

let keep: (width: number | undefined) => void = () => {};

/** Takes the width from the settings, and how to write it there. */
export function keepPageWidth(save: (width: number | undefined) => void) {
  keep = save;
}

/** The width a saved setting stands for. */
export function savedPageWidth(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= MIN_PAGE_WIDTH ? Math.round(value) : null;
}

/** The width after an edge was dragged `by` outwards: the other edge moves too, as the column stays in the middle. */
export function draggedWidth(from: number, by: number, room: number): number | null {
  const next = from + 2 * by;
  return next > room - SNAP ? null : Math.round(Math.max(Math.min(MIN_PAGE_WIDTH, room), next));
}

/** A page whose text can be made narrower. `children` gets the space to leave on both sides. */
export function SizedPage(props: { children: (margin: () => number) => JSX.Element }) {
  const pane = signal(0);
  const room = () => pane() - 2 * px(MARGIN);
  const shown = () => {
    const width = pageWidth();
    return width === null || pane() === 0 ? room() : Math.min(px(width), room());
  };
  const margin = () => pane() === 0 ? px(MARGIN) : Math.round((pane() - shown()) / 2);

  function handle(side: "left" | "right") {
    let from = 0;
    let pressed = 0;
    const drag = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { from = unscaled(untracked(shown)); },
      onPanResponderMove: (_, gesture) => {
        if (gesture.dx === 0) return;
        pageWidth.set(draggedWidth(from, unscaled(side === "left" ? -gesture.dx : gesture.dx), unscaled(untracked(room))));
      },
      onPanResponderRelease: (_, gesture) => {
        const again = Date.now() - pressed < 400;
        pressed = gesture.dx === 0 ? Date.now() : 0;
        if (gesture.dx === 0 && !again) return;
        if (gesture.dx === 0) pageWidth.set(null);
        keep(untracked(pageWidth) ?? undefined);
      },
    });
    return (
      <View
        testID={"page-edge-" + side}
        class="group"
        accessibilityLabel={t("preview.width")}
        {...drag.panHandlers}
        style={{
          position: "absolute", top: 0, bottom: 0, [side]: margin() - px(HANDLE) + 2, width: px(HANDLE) - 4,
          alignItems: "center", justifyContent: "center", cursor: "ew-resize",
        }}
      >
        <View class="opacity-0 group-hover:opacity-100 group-active:opacity-100" style={{ width: 2, height: "100%", backgroundColor: colors.primary, ...colorTransition() }} />
        <View class="group-hover:opacity-0 group-active:opacity-0" style={{ position: "absolute", width: px(3), height: px(36), borderRadius: px(2), backgroundColor: colors.border }} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, minHeight: 0 }} onLayout={({ bounds }) => pane.set(bounds.size.width)}>
      {props.children(margin)}
      {handle("left")}
      {handle("right")}
    </View>
  );
}
