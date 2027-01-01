// Buttons on nsh/base's Button (focus, keyboard, accessibility), in a few
// variants. Their hover and press fills ease in over `motion.hover`.

import { Text, View, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName } from "../Icon";
import { rtlLabel } from "../i18n";
import { hint } from "./hint";
import { colorTransition, colors, fontSize, layout, radius, size, space } from "./tokens";

export type ButtonVariant =
  /** A filled accent button: the one action a view wants (Save, Open). */
  | "primary"
  /** A quiet grey button with a hairline: Cancel, Reload, Add. */
  | "secondary"
  /** Text and icon only, filled on hover: toolbar and row actions. */
  | "ghost"
  /** Red text on a red tint: the action that removes something. */
  | "destructive"
  /** Accent text only: Show details, Learn more. */
  | "link";

export type ButtonSize = "sm" | "md" | "lg";

type Fills = { base: string; hover: string; active: string; text: string; border: string };

function fills(variant: ButtonVariant): Fills {
  switch (variant) {
    case "primary":
      return { base: colors.primary, hover: colors.primary, active: colors.primary, text: "#ffffff", border: colors.primary };
    case "destructive":
      return { base: colors.destructiveBg, hover: colors.destructiveBg, active: colors.destructiveBg, text: colors.destructive, border: "transparent" };
    case "ghost":
      return { base: "transparent", hover: colors.accent, active: colors.selected, text: colors.foreground, border: "transparent" };
    case "link":
      return { base: "transparent", hover: "transparent", active: "transparent", text: colors.primary, border: "transparent" };
    default:
      return { base: colors.surface, hover: colors.accent, active: colors.selected, text: colors.foreground, border: colors.border };
  }
}

export function Button(props: {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  disabled?: boolean;
  selected?: boolean;
  testID?: string;
  tooltip?: string;
  grow?: boolean;
  /** After the label: a key hint or a count. */
  trailing?: JSX.Element;
}) {
  const f = () => fills(props.variant ?? "secondary");
  const h = () => size.button[props.size ?? "md"];
  const solid = () => props.variant === "primary" || props.variant === "destructive";
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      selected={props.selected}
      onPress={props.onPress}
      tooltip={hint(props.tooltip)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: space.cozy,
        height: h(),
        paddingHorizontal: props.variant === "link" ? 0 : props.size === "sm" ? space.base : space.comfy,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: f().border,
        backgroundColor: f().base,
        flexGrow: props.grow ? 1 : 0,
        ...colorTransition(),
      }}
      hoverStyle={{ backgroundColor: f().hover, opacity: solid() ? 0.9 : 1 }}
      activeStyle={{ backgroundColor: f().active, opacity: solid() ? 0.8 : 1 }}
      selectedStyle={{ backgroundColor: colors.selected }}
      disabledStyle={{ opacity: 0.45 }}
    >
      {props.icon ? <Icon name={props.icon} size={props.size === "sm" ? layout.iconXs : layout.iconSm} color={f().text} /> : null}
      <Text style={{ color: f().text, fontSize: props.size === "sm" ? fontSize.sm : fontSize.base, fontWeight: props.variant === "primary" ? 600 : 500, ...rtlLabel }}>
        {props.label}
      </Text>
      {props.trailing}
    </BaseButton>
  );
}

/** A row of buttons, end-aligned, as a form's or a dialog's footer. */
export function ButtonRow(props: { children: JSX.Element; align?: "start" | "end" }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, justifyContent: props.align === "start" ? "flex-start" : "flex-end" }}>
      {props.children}
    </View>
  );
}
