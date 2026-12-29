import { endsHold, holdMenu } from "../ui/holdMenu";
import { Clipboard, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../theme";
import { branchRows, type BranchRow } from "./branchNodes";
import type { BranchesState } from "./branches";

/** The repository's branches as a tree, folded until its title is pressed. */
export function BranchTree(props: {
  branches: BranchesState;
  /** The branch the graph below is of. */
  selected: string | null;
  disabled: boolean;
  onSelect: (name: string) => void;
  onCompare: (sha: string) => void;
  onError: (failure: unknown) => void;
}) {
  const rows = () => branchRows(props.branches.list()?.branches ?? [], props.branches.toggled(), { tags: t("branches.tags") });

  function openMenu(row: Extract<BranchRow, { kind: "branch" }>, at: { x: number; y: number }) {
    const { name, sha, is_current, elsewhere } = row.branch;
    void Menu.popup([
      { label: t("branches.switchTo", { name }), disabled: is_current || elsewhere, onSelect: () => { void props.branches.switchTo(name); } },
      { label: t("branches.compare"), onSelect: () => props.onCompare(sha) },
      { type: "separator" },
      { label: t("branches.copyName"), onSelect: () => { void Clipboard.writeText(name).catch(props.onError); } },
    ], at).catch(props.onError);
  }

  const rowStyle = (depth: number) => ({
    flexDirection: "row" as const, alignItems: "center" as const, gap: space.cozy, height: layout.treeRowHeight,
    paddingLeft: space.cozy + (depth + 1) * space.section, paddingRight: space.tight, borderRadius: radius.base,
  });

  function branchRow(row: () => Extract<BranchRow, { kind: "branch" }>) {
    const branch = () => row().branch;
    const active = () => props.selected === branch().name;
    return (
      <Button class="group" testID={"branch-row-" + branch().name} selected={active()} accessibilityLabel={branch().name}
        onPress={() => { if (!endsHold()) props.onSelect(branch().name); }} {...holdMenu((at) => openMenu(row(), at))}
        hoverStyle={{ backgroundColor: colors.accent }}
        style={{ ...rowStyle(row().depth), backgroundColor: active() ? colors.selected : "transparent" }}>
        <Icon name={branch().is_current ? "check" : branch().kind === "tag" ? "pin" : "git-branch"} size={layout.iconXs} color={branch().is_current ? colors.primary : colors.muted} />
        <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm, fontWeight: branch().is_current ? 600 : 400 }}>{row().name}</Text>
        <If when={branch().ahead || branch().behind}>
          <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{branch().behind}↓ {branch().ahead}↑</Text>
        </If>
        <IconButton onRowHover testID={"branch-switch-" + branch().name} icon="arrow-left-right" label={t("branches.switchTo", { name: branch().name })}
          disabled={props.disabled || branch().is_current || branch().elsewhere} size={layout.controlXs} iconSize={layout.iconXs}
          onPress={() => { void props.branches.switchTo(branch().name); }} />
      </Button>
    );
  }

  return (
    <View testID="branch-tree">
      <Button testID="branch-tree-header" onPress={() => { void props.branches.toggle().catch(props.onError); }}
        hoverStyle={{ backgroundColor: colors.accent }}
        style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingHorizontal: space.cozy, borderRadius: radius.base }}>
        <Icon name={props.branches.open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
        <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{t("branches.title")}</Text>
      </Button>
      <If when={props.branches.open()}>
        <Each of={rows()} key={(row) => row.id}>
          {(row) => (
            <If when={row().kind === "folder"} else={branchRow(row as () => Extract<BranchRow, { kind: "branch" }>)}>
              <Button testID={"branch-folder-" + row().id} onPress={() => props.branches.toggleFolder(row().id)}
                hoverStyle={{ backgroundColor: colors.accent }} style={rowStyle(row().depth)}>
                <Icon name={(row() as Extract<BranchRow, { kind: "folder" }>).open ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
                <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm }}>{row().name}</Text>
              </Button>
            </If>
          )}
        </Each>
      </If>
    </View>
  );
}
