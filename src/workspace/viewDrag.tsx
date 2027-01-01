// What a view is called and looks like while it moves: its icon and name, the
// chip that follows the pointer, and the menu that moves it without a drag.
import { Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { Icon, type IconName } from "../Icon";
import { rtlLabel, t } from "../i18n";
import { offered, placeViews, resetViews, viewLayout } from "../state/viewPlaces";
import { VIEWS, type View as SidebarView } from "../state/views";
import { colors, fontSize, layout, radius, shadow, space } from "../ui/tokens";
import { px } from "../uiScale";

export const VIEW_ICONS: Record<SidebarView, IconName> = {
  explorer: "files", git: "git-branch", agents: "bot", search: "search", tours: "map", workspaces: "layers",
};

export function viewTitle(view: SidebarView): string {
  switch (view) {
    case "explorer": return t("activity.explorer");
    case "git": return t("activity.sourceControl");
    case "agents": return t("activity.agents");
    case "search": return t("ui.search");
    case "tours": return t("activity.tours");
    case "workspaces": return t("workspaces.title");
  }
}

export function ViewChip(props: { views: SidebarView[] }) {
  return (
    <View testID="view-chip" style={{
      flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(30), paddingHorizontal: space.base,
      borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, boxShadow: shadow.popover,
    }}>
      <Icon name={VIEW_ICONS[props.views[0]!]} size={layout.icon} color={colors.foreground} />
      <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500, ...rtlLabel }}>{props.views.map(viewTitle).join(", ")}</Text>
    </View>
  );
}

/** Moves `views` without a drag: for the keyboard, a touchscreen, or a hand that would rather not. */
export function openViewMenu(views: SidebarView[], at?: { x: number; y: number }) {
  const places = viewLayout();
  const same = (group: SidebarView[]) => group.length === views.length && group.every((view) => views.includes(view));
  const others = offered(VIEWS.filter((view) => !views.includes(view)));
  const items: MenuItem[] = [
    { label: t("view.moveToBar"), disabled: places.left.some(same), onSelect: () => placeViews(views, { kind: "bar" }) },
    { label: t("view.moveToSecond"), disabled: views.every((view) => places.right.includes(view)), onSelect: () => placeViews(views, { kind: "second" }) },
    { label: t("view.moveUnder"), submenu: others.map((view) => ({ label: viewTitle(view), onSelect: () => placeViews(views, { kind: "section", view, after: true }) })) },
    { type: "separator" },
    { label: t("view.reset"), onSelect: resetViews },
  ];
  void Menu.popup(items, at).catch(() => {});
}
