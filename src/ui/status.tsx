// One entry of the status bar: a symbol, a word or both. Its name shows on
// hover, and a press leads to what it is about.

import { Text, View } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { Icon, type IconName } from "../Icon";
import { rtlLabel } from "../i18n";
import { styles } from "../theme";
import { colorTransition, colors, fontSize, layout, space } from "./tokens";
import { px } from "../uiScale";

/** A branch name or `2↓ 1↑` keeps its order in a right-to-left language. */
const RTL_TEXT = /[\u0590-\u08ff]/;

export function StatusItem(props: {
  testID: string;
  /** What it is, for the tooltip and screen readers. */
  label: string;
  icon?: IconName;
  iconColor?: string;
  text?: string;
  textID?: string;
  color?: string;
  background?: string;
  hasPopup?: boolean;
  onPress?: () => void;
  /** More symbol and number pairs (errors, then warnings). */
  more?: { icon: IconName; text: string; color?: string }[];
}) {
  const color = () => props.color ?? colors.muted;
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.label}
      hasPopup={props.hasPopup}
      disabled={!props.onPress}
      onPress={props.onPress}
      tooltip={
        <Tooltip placement="top" offset={px(4)} style={styles.tooltip}>
          <Text style={{ ...styles.tooltipText, ...rtlLabel }}>{props.label}</Text>
        </Tooltip>
      }
      hoverStyle={{ backgroundColor: props.background ?? colors.selected }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.snug,
        height: "100%",
        paddingHorizontal: space.cozy,
        backgroundColor: props.background ?? "transparent",
        ...colorTransition(),
      }}
    >
      {props.icon ? <Icon name={props.icon} size={layout.iconXs} color={props.iconColor ?? color()} /> : null}
      <If when={props.text}>
        <Text testID={props.textID} style={{ color: color(), fontSize: fontSize.sm, ...(RTL_TEXT.test(props.text ?? "") ? rtlLabel : {}) }}>{props.text}</Text>
      </If>
      <Each of={props.more ?? []} key={(entry) => entry.icon}>
        {(entry) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: px(3) }}>
            <Icon name={entry().icon} size={layout.iconXs} color={entry().color ?? color()} />
            <Text style={{ color: color(), fontSize: fontSize.sm }}>{entry().text}</Text>
          </View>
        )}
      </Each>
    </Button>
  );
}
