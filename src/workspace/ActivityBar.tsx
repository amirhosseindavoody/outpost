// The icons on the far left. Each shows its view, or the views stacked behind
// it, in the first sidebar. An icon can be dragged to another place in the bar,
// onto a view to stack it there, or to the second sidebar.
import { Text, View, type JSX } from "nsh";
import { IconButton } from "../Icon";
import { activeView, dragLeft, dragOver, draggedViews, draggingViews, drop, dropPlace, leftStack, offered, sidebarVisible, viewLayout } from "../state/viewPlaces";
import type { View as SidebarView } from "../state/views";
import { colorTransition, colors, layout, space } from "../ui/tokens";
import { endsHold, holdMenu } from "../ui/holdMenu";
import { VIEW_ICONS, ViewChip, openViewMenu } from "./viewDrag";
import { px, textPx } from "../uiScale";

const TEST_IDS: Partial<Record<SidebarView, string>> = { git: "tab-source-control", search: "activity-search" };

export interface ViewSign {
  /** What the icon is called. */
  label: string;
  /** The shortcut, for the tooltip. */
  keys?: string;
  /** A number on the icon. */
  count?: number;
  /** A dot on the icon: something waits for the user. */
  waiting?: boolean;
}

export function ActivityBar(props: {
  sign: (view: SidebarView) => ViewSign;
  onOpen: (view: SidebarView) => void;
  /** An icon that opens something else than a sidebar view, and so is there though its view is not. */
  always: (view: SidebarView) => boolean;
  /** What is at the bottom of the bar. */
  children?: JSX.Element;
}) {
  const icons = () => viewLayout().left
    .map((group) => ({ group, views: offered(group).length ? offered(group) : group.filter(props.always) }))
    .filter(({ views }) => views.length > 0);
  const line = (view: SidebarView, after: boolean) => {
    const place = dropPlace();
    return place?.kind === "icon" && place.view === view && place.after === after && !draggingViews()?.includes(view);
  };
  return (
    <View
      testID="activity-bar"
      canDrop={(value) => draggedViews(value) !== null}
      onDragOver={({ value }) => dragOver(draggedViews(value)!, { kind: "bar" })}
      onDragLeave={dragLeft}
      onDrop={({ value }) => drop(draggedViews(value)!, { kind: "bar" })}
      style={{
        width: layout.activityBarWidth,
        paddingVertical: space.base,
        alignItems: "center",
        justifyContent: "space-between",
        borderRightWidth: 1,
        borderColor: colors.border,
        backgroundColor: dropPlace()?.kind === "bar" ? colors.primaryBg : colors.surface,
        ...colorTransition(),
      }}
    >
      <View style={{ alignItems: "center" }}>
        <Each of={icons()} key={({ views }) => views[0]!}>
          {(icon) => {
            const view = () => icon().views[0]!;
            const signs = () => icon().views.map((item) => props.sign(item));
            const label = () => signs().map((sign) => sign.label).join(", ");
            const keys = () => (signs().length === 1 ? signs()[0]!.keys : undefined);
            const count = () => signs().reduce((sum, sign) => sum + (sign.count ?? 0), 0);
            const over = (y: number, height: number) => ({ kind: "icon", view: view(), after: y > height / 2 } as const);
            return (
              <View
                testID={"view-icon-" + view()}
                dragValue={{ views: icon().group }}
                dragPreview={<ViewChip views={icon().views} />}
                onDragOver={({ value, y, height }) => dragOver(draggedViews(value)!, over(y, height))}
                onDragLeave={dragLeft}
                canDrop={(value) => draggedViews(value) !== null}
                onDrop={({ value, y, height }) => drop(draggedViews(value)!, over(y, height))}
                {...holdMenu((at) => openViewMenu(icon().group, at))}
                style={{ paddingVertical: space.snug / 2, opacity: draggingViews()?.join() === icon().group.join() ? 0.4 : 1 }}
              >
                <IconButton
                  testID={TEST_IDS[view()] ?? "tab-" + view()}
                  icon={VIEW_ICONS[view()]}
                  label={label()}
                  tooltip={draggingViews() ? "" : keys() ? `${label()} (${keys()})` : label()}
                  role="tab"
                  tooltipPlacement="right"
                  size={layout.controlLg}
                  iconSize={layout.activityIcon}
                  selected={sidebarVisible() && leftStack().includes(view())}
                  onPress={() => { if (!endsHold()) props.onOpen(icon().views.includes(activeView()) ? activeView() : view()); }}
                >
                  <If when={count() > 0}>
                    <View style={{
                      position: "absolute", right: px(3), top: px(3), minWidth: px(14), height: px(14), paddingHorizontal: px(3),
                      borderRadius: px(7), backgroundColor: colors.primary, alignItems: "center", justifyContent: "center",
                    }}>
                      <Text style={{ color: "#ffffff", fontSize: textPx(9), fontWeight: 700 }}>{count() > 99 ? "99+" : String(count())}</Text>
                    </View>
                  </If>
                  <If when={signs().some((sign) => sign.waiting)}>
                    <View testID="agent-waiting-badge" style={{ position: "absolute", right: px(6), top: count() > 0 ? 20 : 6, width: px(8), height: px(8), borderRadius: px(4), backgroundColor: colors.warning }} />
                  </If>
                </IconButton>
                <If when={line(view(), false) || line(view(), true)}>
                  <View testID="view-drop-icon" focusable={false} style={{
                    position: "absolute", left: px(2), right: px(2), height: px(2), borderRadius: 1, backgroundColor: colors.primary,
                    ...(line(view(), true) ? { bottom: -1 } : { top: -1 }),
                  }} />
                </If>
              </View>
            );
          }}
        </Each>
      </View>
      <View style={{ alignItems: "center", gap: space.snug }}>{props.children}</View>
    </View>
  );
}
