// Small marks that show state: a status dot that pulses while working, and
// three stepping dots for an empty view that is loading.

import { Each, View } from "nsh";
import { animationStyle, colors, duration, motion } from "./tokens";

export type Activity = "idle" | "working" | "blocked" | "error" | "done";

export function activityColor(activity: Activity): string {
  switch (activity) {
    case "working":
      return colors.primary;
    case "blocked":
      return colors.warning;
    case "error":
      return colors.destructive;
    case "done":
      return colors.success;
    default:
      return colors.subtle;
  }
}

/** A status dot; a working one pulses (unless Animation is Off). */
export function StatusDot(props: { activity: Activity; size?: number; testID?: string }) {
  const s = () => props.size ?? 7;
  const pulsing = () => props.activity === "working" && animationStyle() !== "off";
  return (
    <View
      testID={props.testID}
      style={{
        width: s(),
        height: s(),
        borderRadius: s() / 2,
        backgroundColor: activityColor(props.activity),
        animationName: pulsing() ? "pulse" : undefined,
        animationDuration: duration(motion.pulse),
        animationIterationCount: "infinite",
      }}
    />
  );
}

/** Three dots that step in turn: something is on its way. */
export function WorkingDots(props: { testID?: string; color?: string }) {
  const still = () => animationStyle() === "off";
  return (
    <View testID={props.testID} style={{ flexDirection: "row", gap: 4, alignItems: "center", height: 10 }}>
      <Each of={[0, 1, 2]} key={(i) => String(i)}>
        {(i) => (
          <View
            style={{
              width: 5,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: props.color ?? colors.muted,
              animationName: still() ? undefined : "bounce",
              animationDuration: 1000,
              animationDelay: `${i() * 160}ms`,
              animationIterationCount: "infinite",
            }}
          />
        )}
      </Each>
    </View>
  );
}
