// Popover chrome shared by the command palette, menus and dialogs: a frame
// that zooms in over `motion.popover` (or not at all when Animation is Off),
// the scrim behind it that fades in, rows with eased hover fills, and key
// chips.

import { createMotion, motions, Text, View, type DimensionValue, type JSX, type LengthValue } from "nsh";
import { Button } from "nsh/base";
import { colorTransition, colors, duration, font, fontSize, motion, radius, scrim, shadow, space } from "./tokens";
import { px } from "../uiScale";

export type Enter = "zoomIn" | "fadeIn" | "fadeInDown" | "fadeInUp" | "none";

/** Plays `enter` once on the element whose style takes the result. */
export function useEnter(enter: Enter = "zoomIn", ms: number = motion.popover) {
  const m = createMotion();
  const time = duration(ms);
  if (enter !== "none" && time > 0) m.play({ ...motions[enter], duration: time });
  return m;
}

export function PanelFrame(props: {
  testID?: string;
  width?: DimensionValue;
  maxWidth?: LengthValue;
  maxHeight?: number;
  /** How it appears: a quick zoom by default. */
  enter?: Enter;
  /** Its lift: a popover's (default) or a dialog's, a little higher. */
  elevation?: "popover" | "dialog";
  padding?: number;
  style?: Record<string, unknown>;
  children?: JSX.Element;
}) {
  const m = useEnter(props.enter ?? "zoomIn", props.elevation === "dialog" ? motion.sheet : motion.popover);
  return (
    <View
      testID={props.testID}
      style={{
        width: props.width,
        maxWidth: props.maxWidth,
        maxHeight: props.maxHeight,
        backgroundColor: colors.elevated,
        borderRadius: radius.lg + 2,
        borderWidth: 1,
        borderColor: colors.border,
        boxShadow: props.elevation === "dialog" ? shadow.dialog : shadow.popover,
        overflow: "hidden",
        padding: props.padding ?? 0,
        ...m.style,
        ...props.style,
      }}
    >
      {props.children}
    </View>
  );
}

/** The dim layer behind a palette or a dialog; pressing it closes. */
export function Scrim(props: { testID?: string; onPress?: () => void; /** Takes the press without dimming what is behind. */ clear?: boolean }) {
  const m = useEnter("fadeIn", motion.popover);
  return (
    <View
      testID={props.testID}
      focusable={false}
      onPress={props.onPress}
      style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: props.clear ? "transparent" : scrim, ...m.style }}
    />
  );
}

/** A selectable row in a palette or a menu. */
export function PanelRow(props: {
  testID?: string;
  selected?: boolean;
  disabled?: boolean;
  minHeight?: number;
  onPress?: () => void;
  children?: JSX.Element;
}) {
  return (
    <Button
      testID={props.testID}
      onPress={props.onPress}
      selected={props.selected}
      disabled={props.disabled}
      disabledStyle={{ opacity: 0.45 }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.base,
        paddingHorizontal: space.base,
        paddingVertical: space.cozy,
        minHeight: props.minHeight ?? px(34),
        borderRadius: radius.md,
        backgroundColor: props.selected ? colors.selected : "transparent",
        ...colorTransition(),
      }}
      selectedStyle={{ backgroundColor: colors.selected }}
      hoverStyle={{ backgroundColor: props.selected ? colors.selected : colors.accent }}
    >
      {props.children}
    </Button>
  );
}

/** A key, or a run of keys, in a chip. */
export function Kbd(props: { keys: string; highlighted?: boolean; testID?: string }) {
  return (
    <View
      testID={props.testID}
      style={{
        paddingHorizontal: space.cozy,
        paddingVertical: px(2),
        borderRadius: radius.base,
        backgroundColor: props.highlighted ? colors.accent : colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
        ...colorTransition(),
      }}
    >
      <Text style={{ color: colors.muted, fontFamily: font.mono, fontSize: fontSize.label }}>{props.keys}</Text>
    </View>
  );
}

/** The style of a popover's box (nsh/base Popover's `popupStyle`). */
export function popoverStyle(extra?: Record<string, unknown>) {
  return {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: space.cozy,
    gap: space.cozy,
    boxShadow: shadow.popover,
    ...extra,
  };
}

/** Plays an entrance on its children each time it mounts: a popover's or a
 * menu's content. */
export function Appear(props: { enter?: Enter; testID?: string; style?: Record<string, unknown>; children?: JSX.Element }) {
  const m = useEnter(props.enter ?? "fadeInDown", motion.popover);
  return (
    <View testID={props.testID} style={{ ...m.style, ...props.style }}>
      {props.children}
    </View>
  );
}

/** Where a dragged tab would land in the dock: a tinted, rounded zone that
 * eases in where the drop would go (an edge splits that side, the middle
 * joins the group). */
export function DropHighlight(props: { side: string | null; testID?: string }) {
  const m = useEnter("fadeIn", motion.popover);
  return (
    <View
      testID={props.testID ?? "dock-drop-" + (props.side ?? "center")}
      style={{
        flex: 1,
        margin: px(4),
        borderRadius: radius.lg,
        backgroundColor: colors.primaryBg,
        borderWidth: 2,
        borderColor: colors.primary,
        ...m.style,
      }}
    />
  );
}
