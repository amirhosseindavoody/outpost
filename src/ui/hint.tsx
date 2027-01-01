// The small box that names something while the pointer rests on it.
import { Text, type JSX } from "nsh";
import { Tooltip } from "nsh/base";
import { rtlLabel } from "../i18n";
import { styles } from "./tokens";
import { px } from "../uiScale";

export function hint(text: string | undefined): JSX.Element {
  if (!text) return undefined;
  return (
    <Tooltip placement="top" offset={px(4)} style={{ ...styles.tooltip, maxWidth: px(420) }}>
      <Text style={{ ...styles.tooltipText, ...rtlLabel }}>{text}</Text>
    </Tooltip>
  );
}
