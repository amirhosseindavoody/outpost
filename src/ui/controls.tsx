// Form controls on their nsh/base counterparts: a switch whose knob slides
// (a spring under Natural), and a segmented control whose fills ease.

import { Text, View } from "nsh";
import { Button, Checkbox, Switch as BaseSwitch } from "nsh/base";
import { Icon } from "../Icon";
import { rtlLabel } from "../i18n";
import { colorTransition, colors, fontSize, radius, shadow, size, slideTransition, space } from "./tokens";
import { px } from "../uiScale";

export function Switch(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  testID?: string;
}) {
  const s = size.switch;
  return (
    <BaseSwitch
      testID={props.testID}
      accessibilityLabel={props.label}
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      trackStyle={{
        width: s.w,
        height: s.h,
        borderRadius: s.h / 2,
        padding: px(2),
        justifyContent: "center",
        backgroundColor: props.checked ? colors.primary : colors.selected,
        borderWidth: 1,
        borderColor: props.checked ? colors.primary : colors.border,
        opacity: props.disabled ? 0.45 : 1,
        ...colorTransition(),
      }}
      thumbStyle={{
        width: s.knob,
        height: s.knob,
        borderRadius: s.knob / 2,
        backgroundColor: props.checked ? "#ffffff" : colors.foreground,
        boxShadow: shadow.knob,
        transform: [{ translateX: props.checked ? s.w - s.knob - 2 * px(2) - 2 : 0 }],
        ...slideTransition(),
      }}
    />
  );
}

export type SegmentOption<T extends string> = { value: T; label: string };

/** A row of mutually exclusive choices in a pill track. */
export function Segmented<T extends string>(props: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  label: string;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="radiogroup"
      accessibilityLabel={props.label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        height: size.segmented,
        padding: px(2),
        gap: px(2),
        borderRadius: radius.md,
        backgroundColor: colors.accent,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Each of={[...props.options]} key={(option) => option.value}>
        {(option) => {
          const on = () => option().value === props.value;
          return (
            <Button
              testID={props.testID ? `${props.testID}-${option().value}` : undefined}
              role="radio"
              selected={on()}
              accessibilityLabel={option().label}
              onPress={() => props.onChange(option().value)}
              style={{
                height: size.segmented - px(6),
                paddingHorizontal: space.comfy,
                borderRadius: radius.base,
                justifyContent: "center",
                backgroundColor: on() ? colors.elevated : "transparent",
                boxShadow: on() ? shadow.knob : "none",
                ...colorTransition(),
              }}
              hoverStyle={{ backgroundColor: on() ? colors.elevated : colors.selected }}
            >
              <Text style={{ color: on() ? colors.foreground : colors.muted, fontSize: fontSize.sm, fontWeight: on() ? 600 : 500, ...rtlLabel }}>
                {option().label}
              </Text>
            </Button>
          );
        }}
      </Each>
    </View>
  );
}

/** A small box to tick, for a row that has its own label. */
export function Tick(props: { testID: string; label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Checkbox
      testID={props.testID}
      accessibilityLabel={props.label}
      checked={props.checked}
      disabled={props.disabled}
      hitSlop={4}
      onChange={({ checked }) => props.onChange(checked)}
      indicatorStyle={{
        width: px(14),
        height: px(14),
        borderRadius: radius.sm,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
        borderColor: props.checked ? colors.primary : colors.muted,
        backgroundColor: props.checked ? colors.primary : "transparent",
      }}
      indicator={props.checked ? <Icon name="check" size={px(10)} color={colors.background} /> : undefined}
    />
  );
}
