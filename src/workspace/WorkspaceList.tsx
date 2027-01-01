// Every saved workspace, one row each, as a view of the sidebar: the one that
// is open is marked, and a press opens another in its place.
import { Scroll, Text, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { formatWorkspaceTarget, workspaceHostLabel, type NamedWorkspace } from "../session";
import { colors, fontSize, layout, radius, space } from "../theme";
import { PanelHeader } from "../ui";
import { px } from "../uiScale";

const ROW = 26;

/** The height that shows `count` workspaces and no more, up to a third of a usual window. */
export function workspaceListHeight(count: number): number {
  return layout.sidebarHeaderHeight + Math.min(Math.max(count, 1), 9) * (px(ROW) + 1) + space.cozy;
}

export function WorkspaceList(props: {
  items: NamedWorkspace[];
  isActive: (item: NamedWorkspace) => boolean;
  disabled: boolean;
  onOpen: (item: NamedWorkspace) => void;
  /** Opens the form for a new workspace (null) or for one of the list. */
  onEdit: (item: NamedWorkspace | null) => void;
  onRemove: (item: NamedWorkspace) => void;
  /** The form, while it is open. */
  form: JSX.Element;
}) {
  return (
    <View testID="workspace-list" style={{ flex: 1, minHeight: 0 }}>
      <PanelHeader title={t("workspaces.title")} view="workspaces">
        <IconButton testID="workspace-list-add" icon="plus" label={t("workspaces.add")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.onEdit(null)} />
      </PanelHeader>
      <View style={{ paddingHorizontal: space.cozy }}>{props.form}</View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.cozy, gap: 1 }}>
          <Each of={props.items} key={(item) => item.target}>
            {(item) => {
              const active = () => props.isActive(item());
              const host = () => workspaceHostLabel(item().target);
              return (
                <View class="group" style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.base, paddingRight: space.tight, backgroundColor: active() ? colors.selected : "transparent" }}>
                  <Button testID={"workspace-list-open-" + item().name}
                    selected={active()} disabled={props.disabled}
                    accessibilityLabel={host() ? `${item().name}, ${host()}` : item().name}
                    tooltip={formatWorkspaceTarget(item().target)}
                    onPress={() => props.onOpen(item())}
                    hoverStyle={{ backgroundColor: active() ? colors.selected : colors.accent }}
                    style={{ flex: 1, minWidth: 0, height: px(ROW), flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.cozy, borderRadius: radius.base }}>
                    <Icon name={host() ? "server" : "laptop"} size={layout.iconSm} color={active() ? colors.primary : colors.muted} />
                    <Text class="truncate" style={{ flexShrink: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: active() ? 600 : 400 }}>{item().name}</Text>
                    <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.subtle, fontSize: fontSize.label }}>{host()}</Text>
                  </Button>
                  <IconButton testID={"workspace-list-edit-" + item().name} onRowHover icon="pencil" label={t("workspaces.edit", { name: item().name })}
                    size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onEdit(item())} />
                  <If when={!active()}>
                    <IconButton testID={"workspace-list-remove-" + item().name} onRowHover icon="x" label={t("workspaces.remove", { name: item().name })}
                      size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onRemove(item())} />
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
