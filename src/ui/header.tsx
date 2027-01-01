// The one header every panel has: its name in plain words, two or three
// symbols at most, and a "…" menu that holds everything else. A view of the
// sidebar is dragged by it, and where views are stacked it folds its view.

import { Text, View, type JSX } from "nsh";
import { Icon } from "../Icon";
import { rtlLabel, t } from "../i18n";
import { isFolded, isStacked, setFolded } from "../state/viewPlaces";
import type { View as SidebarView } from "../state/views";
import { ViewChip, openViewMenu } from "../workspace/viewDrag";
import { endsHold, holdMenu } from "./holdMenu";
import { colors, fontSize, layout, space } from "./tokens";

export function PanelHeader(props: { title: string; testID?: string; /** The view of the sidebar that this is the header of. */ view?: SidebarView; children?: JSX.Element }) {
  const title = () => <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600, ...rtlLabel }}>{props.title}</Text>;
  const symbols = () => <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>{props.children}</View>;
  const bar = () => ({
    height: layout.sidebarHeaderHeight,
    paddingLeft: space.section,
    paddingRight: space.base,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  } as const);
  const view = props.view;
  if (!view) return <View testID={props.testID} style={bar()}>{title()}{symbols()}</View>;
  return (
    <View testID={props.testID ?? "view-header-" + view} dragValue={{ views: [view] }} dragPreview={<ViewChip views={[view]} />}
      {...holdMenu((at) => openViewMenu([view], at))} style={{ ...bar(), paddingLeft: 0 }}>
      <If when={isStacked(view)} else={<View style={{ flex: 1, minWidth: 0, paddingLeft: space.section }}>{title()}</View>}>
        <View testID={"view-fold-" + view} role="button" focusable
          accessibilityLabel={t(isFolded(view) ? "view.unfold" : "view.fold", { name: props.title })}
          accessibilityState={{ expanded: !isFolded(view) }}
          onPress={() => { if (!endsHold()) setFolded(view, !isFolded(view)); }}
          style={{ flex: 1, minWidth: 0, height: "100%", flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: space.cozy }}>
          <Icon name={isFolded(view) ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
          {title()}
        </View>
      </If>
      <If when={!isFolded(view)}>{symbols()}</If>
    </View>
  );
}
