// What one row of a file tree draws: indent guides, the disclosure chevron,
// the file's icon, its name and its git letter. The sidebar Explorer and every
// explorer block in the dock draw their rows with this, so they look alike.
import { Text, View } from "nsh";
import type { ExplorerTreeRow } from "../explorerOps";
import { FileIcon } from "../fileIcons";
import { Icon } from "../Icon";
import { colors, fontSize, layout, space } from "../theme";

export const TREE_INDENT = 12;
export const TREE_CHEVRON = 12;

/** The letter a changed file shows at the end of its row. */
export function gitBadge(code: string): string {
  if (code === "?") return "U";
  if (code === "U") return "!";
  return code;
}

export function TreeRowContent(props: {
  row: ExplorerTreeRow;
  nameColor: string;
  /** The git status code, or null for none. */
  git: string | null;
  testID?: string;
}) {
  const isFolder = () => props.row.entry.kind === "directory";
  return (
    <>
      <Each of={Array.from({ length: props.row.depth }, (_, level) => level)} key={(level) => String(level)}>
        {(level) => (
          <View style={{ position: "absolute", top: 0, bottom: 0, left: space.snug + level() * TREE_INDENT + TREE_CHEVRON / 2, width: 1, backgroundColor: colors.border }} />
        )}
      </Each>
      <View style={{ width: TREE_CHEVRON, alignItems: "center", justifyContent: "center" }}>
        <If when={isFolder()}>
          <Icon name={props.row.open ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
        </If>
      </View>
      <FileIcon testID={props.testID ? "entry-icon-" + props.testID : undefined} name={props.row.entry.name} kind={props.row.entry.kind} open={props.row.open} size={layout.icon} />
      <Text class="truncate" style={{ flex: 1, marginLeft: space.tight, color: props.nameColor, fontSize: fontSize.base }}>{props.row.entry.name}</Text>
      <If when={props.git !== null}>
        <If when={isFolder()} else={
          <Text testID={props.testID ? "entry-git-" + props.testID : undefined} style={{ color: props.nameColor, fontSize: fontSize.label, fontFamily: "Geist Mono", fontWeight: 600, minWidth: 12, textAlign: "center" }}>
            {gitBadge(props.git ?? "")}
          </Text>
        }>
          <View testID={props.testID ? "entry-git-" + props.testID : undefined} style={{ width: 6, height: 6, marginHorizontal: 3, borderRadius: 3, backgroundColor: props.nameColor }} />
        </If>
      </If>
    </>
  );
}
