// Outpost's design tokens: one place for colour roles, spacing, radii, type,
// sizes, shadows and motion. Features draw with these and with the `ui`
// components built on them, never with raw values, so a look a feature needs
// becomes a token or a `ui` variant first. The colour roles come from the
// active theme (src/theme.ts); everything else lives here.
//
// Motion follows nex's inventory: a few durations and two easings, scaled by
// Settings > Interface > Animation (Snappy, Natural or Off) through
// `duration()`. Terminal and editor text never animates.

import { reduceMotion, signal } from "nsh";
import { colors, font, fontSize, layout, radius, space, styles } from "../theme";
import { px, scaled } from "../uiScale";

export { colors, font, fontSize, layout, radius, space, styles };

/** How much the interface moves: Snappy (the inventory's own times), Natural
 * (60% slower, with springs) or Off (nothing moves). */
export type AnimationStyle = "snappy" | "natural" | "off";

export const ANIMATION_STYLES: readonly AnimationStyle[] = ["snappy", "natural", "off"];

export function parseAnimationStyle(value: unknown): AnimationStyle {
  return value === "natural" || value === "off" ? value : "snappy";
}

const style = signal<AnimationStyle>("snappy");

/** The animation style in force (reactive). The system's reduce-motion setting
 * turns motion off whatever the setting says. */
export function animationStyle(): AnimationStyle {
  let reduced = false;
  try {
    reduced = reduceMotion();
  } catch {
    reduced = false;
  }
  return reduced ? "off" : style();
}

/** Called by the app when the client settings change. */
export function setAnimationStyle(next: AnimationStyle) {
  style.set(next);
}

/** Whether the notches of a mouse wheel run together in one glide, in every pane:
 * `appearance.smoothScrolling` in client.json. */
export const smoothScrolling = signal(false);

/** How panes sit in the dock: rounded cards with a gap between them
 * (Comfortable), or edge to edge with hairlines (Compact). */
export type PaneStyle = "comfortable" | "compact";

export function parsePaneStyle(value: unknown): PaneStyle {
  return value === "compact" ? "compact" : "comfortable";
}

/** Durations in milliseconds and easings. */
export const motion = {
  /** Hover washes, pressed fills, a tab's close button appearing. */
  hover: 120,
  /** Popovers and menus appearing, rows sliding, the dock highlight gliding. */
  popover: 160,
  /** Sheets and dialogs. */
  sheet: 220,
  /** Toasts sliding in. */
  toast: 240,
  /** One beat of the working mark's pulse. */
  pulse: 1400,
  easeOut: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  easeInOut: "cubic-bezier(0.4, 0, 0.2, 1)",
  /** A switch knob, and popovers under Natural. */
  spring: "spring(700, 38)",
} as const;

/** How long `ms` lasts under the animation style: as is when Snappy, 1.6
 * times as long when Natural, and 0 when Off. */
export function duration(ms: number, styleNow: AnimationStyle = animationStyle()): number {
  if (styleNow === "off") return 0;
  return styleNow === "natural" ? Math.round(ms * 1.6) : ms;
}

/** Transition for colour changes: hover, press and selection fills. */
export function colorTransition() {
  return {
    transitionProperty: "colors",
    transitionDuration: duration(motion.hover),
    transitionTimingFunction: motion.easeOut,
  } as const;
}

/** Transition for something fading in and out (a close button on hover). */
export function opacityTransition() {
  return {
    transitionProperty: "opacity",
    transitionDuration: duration(motion.hover),
    transitionTimingFunction: motion.easeOut,
  } as const;
}

/** Transition for a knob or a thumb that slides. */
export function slideTransition() {
  const natural = animationStyle() === "natural";
  return {
    transitionProperty: "transform",
    transitionDuration: duration(motion.popover),
    transitionTimingFunction: natural ? motion.spring : motion.easeOut,
  } as const;
}

/** Shadows: soft and layered, a tight contact shadow for the edge and a wide
 * ambient one for the lift. */
export const shadow = {
  popover: "0 0 1px rgba(0,0,0,0.22), 0 4px 10px rgba(0,0,0,0.10), 0 14px 36px rgba(0,0,0,0.16)",
  dialog: "0 0 1px rgba(0,0,0,0.26), 0 6px 14px rgba(0,0,0,0.12), 0 22px 56px rgba(0,0,0,0.22)",
  toast: "0 0 1px rgba(0,0,0,0.22), 0 3px 8px rgba(0,0,0,0.10), 0 10px 28px rgba(0,0,0,0.16)",
  knob: "0 1px 2px rgba(0,0,0,0.28), 0 0 1px rgba(0,0,0,0.2)",
} as const;

/** A pane card's frame in the dock (Comfortable), or none (Compact). */
export function paneCard(style: PaneStyle) {
  return style === "compact"
    ? {}
    : {
        margin: px(4),
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.border,
        overflow: "hidden" as const,
        backgroundColor: colors.background,
      };
}

/** The dim layer under a palette or a dialog. */
export const scrim = "rgba(40, 42, 48, 0.28)";

/** Sizes the `ui` controls share. */
export const size = {
  button: scaled({ sm: 22, md: 26, lg: 30 }),
  switch: scaled({ w: 36, h: 20, knob: 14 }),
  get segmented() { return px(26); },
};
