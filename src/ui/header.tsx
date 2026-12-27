// The one header every panel has: its name in plain words, two or three
// symbols at most, and a "…" menu that holds everything else.

import { Text, View, type JSX } from "nsh";
import { rtlLabel } from "../i18n";
import { colors, fontSize, layout, space } from "./tokens";

export function PanelHeader(props: { title: string; testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} style={{
      height: layout.sidebarHeaderHeight,
      paddingLeft: space.section,
      paddingRight: space.base,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    }}>
      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600, ...rtlLabel }}>{props.title}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>{props.children}</View>
    </View>
  );
}
