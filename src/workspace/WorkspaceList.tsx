// Every saved workspace as a view of the sidebar, under the machine that it is
// on: the one on screen is marked, and a press shows another. While all are on
// this computer there is no machine to name.
import { Clipboard, Scroll, Text, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { formatWorkspaceTarget, normalizeTargetString, workspaceHostLabel, type ConnectionState, type NamedWorkspace } from "../session";
import { colors, fontSize, layout, radius, space } from "../theme";
import { PanelHeader, StatusDot, type Activity } from "../ui";
import { endsHold, holdMenu } from "../ui/holdMenu";
import { px } from "../uiScale";
import { machineIcon } from "../window/FolderPicker";
import { machineLabel, machineOf } from "../window/machines";

const ROW = 26;

export type WorkspaceGroup = { machine: string; items: NamedWorkspace[] };

const namesMachines = (groups: WorkspaceGroup[]) => groups.some((group) => group.machine !== "");

/** The height that shows the whole list and no more, up to a third of a usual window. */
export function workspaceListHeight(groups: WorkspaceGroup[]): number {
  const rows = groups.reduce((count, group) => count + group.items.length + (namesMachines(groups) ? 1 : 0), 0);
  return layout.sidebarHeaderHeight + Math.min(Math.max(rows, 1), 9) * (px(ROW) + 1) + space.cozy;
}

export function WorkspaceList(props: {
  groups: WorkspaceGroup[];
  isActive: (item: NamedWorkspace) => boolean;
  disabled: boolean;
  /** The target that is being opened. */
  opening: string | null;
  /** What the agents of a workspace do. */
  activity: (target: string) => Activity | null;
  /** The connection to a machine, or null without one. */
  connection: (machine: string) => ConnectionState | null;
  onOpen: (item: NamedWorkspace) => void;
  /** Asks for a folder on a machine, or first for the machine. */
  onAdd: (machine: string | null) => void;
  onEdit: (item: NamedWorkspace) => void;
  onRemove: (item: NamedWorkspace) => void;
  onRemoveMachine: (machine: string) => void;
  onError: (failure: unknown) => void;
  /** The form, while it is open. */
  form: JSX.Element;
}) {
  const headed = () => namesMachines(props.groups);
  /** The machine on screen stays. */
  const keeps = (group: WorkspaceGroup) => group.machine === "" || group.items.some((item) => props.isActive(item));

  function machineMenu(group: WorkspaceGroup, at: { x: number; y: number }) {
    void Menu.popup([
      { label: t("machines.openFolder", { name: machineLabel(group.machine) }), onSelect: () => props.onAdd(group.machine) },
      { type: "separator" },
      { label: t("machines.remove", { name: machineLabel(group.machine) }), disabled: keeps(group), onSelect: () => props.onRemoveMachine(group.machine) },
    ], at).catch(props.onError);
  }

  function itemMenu(item: NamedWorkspace, at: { x: number; y: number }) {
    void Menu.popup([
      { label: t("machines.openFolder", { name: machineLabel(machineOf(item.target)) }), onSelect: () => props.onAdd(machineOf(item.target)) },
      { label: t("workspaces.copyPlace"), onSelect: () => { void Clipboard.writeText(item.target).catch(props.onError); } },
      { type: "separator" },
      { label: t("workspaces.edit", { name: item.name }), onSelect: () => props.onEdit(item) },
      { label: t("workspaces.remove", { name: item.name }), disabled: props.isActive(item), onSelect: () => props.onRemove(item) },
    ], at).catch(props.onError);
  }

  function machineRow(group: () => WorkspaceGroup) {
    const machine = () => group().machine;
    const name = () => machineLabel(machine());
    const state = () => props.connection(machine());
    return (
      <View class="group" testID={"workspace-machine-" + (machine() || "here")} {...holdMenu((at) => machineMenu(group(), at))}
        accessibilityLabel={state() === "connected" ? t("machines.connected", { name: name() }) : name()}
        style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(ROW), paddingLeft: space.cozy, paddingRight: space.tight }}>
        <Icon name={machineIcon(machine())} size={layout.iconXs} color={colors.subtle} />
        <Text class="truncate" style={{ flexShrink: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{name()}</Text>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row" }}>
          <If when={machine() && state()}>
            <StatusDot size={px(6)} activity={state() === "connected" ? "done" : state() === "stopped" || state() === "upgrade" ? "blocked" : "working"} />
          </If>
        </View>
        <IconButton testID={"workspace-machine-add-" + (machine() || "here")} onRowHover icon="plus" label={t("machines.openFolder", { name: name() })}
          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onAdd(machine())} />
        <If when={!keeps(group())}>
          <IconButton testID={"workspace-machine-remove-" + machine()} onRowHover icon="x" label={t("machines.remove", { name: name() })}
            size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onRemoveMachine(machine())} />
        </If>
      </View>
    );
  }

  return (
    <View testID="workspace-list" style={{ flex: 1, minHeight: 0 }}>
      <PanelHeader title={t("workspaces.title")} view="workspaces">
        <IconButton testID="workspace-list-add" icon="plus" label={t("workspaces.add")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.onAdd(null)} />
      </PanelHeader>
      <View style={{ paddingHorizontal: space.cozy }}>{props.form}</View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.cozy, gap: 1 }}>
          <Each of={props.groups} key={(group) => group.machine}>
            {(group) => (
              <View style={{ gap: 1 }}>
                <If when={headed()}>{machineRow(group)}</If>
                <Each of={group().items} key={(item) => item.target}>
                  {(item) => {
                    const active = () => props.isActive(item());
                    const opening = () => props.opening !== null && normalizeTargetString(props.opening) === normalizeTargetString(item().target);
                    const agents = () => props.activity(item().target);
                    const host = () => workspaceHostLabel(item().target);
                    return (
                      <View class="group" style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.base, paddingRight: space.tight, backgroundColor: active() ? colors.selected : "transparent" }}>
                        <Button testID={"workspace-list-open-" + item().name}
                          selected={active()} disabled={props.disabled}
                          accessibilityLabel={[item().name, host(), agents() === "blocked" ? t("agent.waitingForYou") : ""].filter(Boolean).join(", ")}
                          tooltip={formatWorkspaceTarget(item().target)}
                          onPress={() => { if (!endsHold()) props.onOpen(item()); }} {...holdMenu((at) => itemMenu(item(), at))}
                          hoverStyle={{ backgroundColor: active() ? colors.selected : colors.accent }}
                          style={{ flex: 1, minWidth: 0, height: px(ROW), flexDirection: "row", alignItems: "center", gap: space.cozy, paddingLeft: headed() ? space.cozy + space.section : space.cozy, paddingRight: space.cozy, borderRadius: radius.base }}>
                          <If when={opening()} else={<Icon name="folder" size={layout.iconSm} color={active() ? colors.primary : colors.muted} />}>
                            <View style={{ width: layout.iconSm, alignItems: "center" }}><StatusDot activity="working" testID="workspace-opening" /></View>
                          </If>
                          <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm, fontWeight: active() ? 600 : 400 }}>{item().name}</Text>
                          <If when={agents()}>
                            <StatusDot size={px(6)} activity={agents()!} testID={"workspace-agents-" + item().name} />
                          </If>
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
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
