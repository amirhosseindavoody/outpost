// What one row of a file tree draws: indent guides, the disclosure chevron,
// the file's icon, its name and its git letter. The sidebar Explorer and every
// explorer block in the dock draw their rows with this, so they look alike.
import { Text, View } from "nsh";
import type { ExplorerTreeRow } from "../explorerOps";
import type { FileMark, FolderBadge } from "../state/agentTouches";
import { FileIcon } from "../fileIcons";
import { Icon } from "../Icon";
import { colors, fontSize, layout, space } from "../theme";
import { opacityTransition } from "../ui/tokens";
import { StatusDot } from "../ui/marks";
import { px } from "../uiScale";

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
  /** What agent sessions did to this file lately, if anything. */
  agent?: FileMark | null;
  /** For a folder: a busy agent session is working in it, or waits on approval. */
  badge?: FolderBadge | null;
  testID?: string;
}) {
  const isFolder = () => props.row.entry.kind === "directory";
  return (
    <>
      <Each of={Array.from({ length: props.row.depth }, (_, level) => level)} key={(level) => String(level)}>
        {(level) => (
          <View style={{ position: "absolute", top: 0, bottom: 0, left: space.snug + level() * px(TREE_INDENT) + px(TREE_CHEVRON) / 2, width: 1, backgroundColor: colors.border }} />
        )}
      </Each>
      <View style={{ width: px(TREE_CHEVRON), alignItems: "center", justifyContent: "center" }}>
        <If when={isFolder()}>
          <Icon name={props.row.open ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
        </If>
      </View>
      <FileIcon testID={props.testID ? "entry-icon-" + props.testID : undefined} name={props.row.entry.name} kind={props.row.entry.kind} open={props.row.open} size={layout.icon} />
      <Text class="truncate" style={{ flex: 1, marginLeft: space.tight, color: props.nameColor, fontSize: fontSize.base }}>{props.row.entry.name}</Text>
      <If when={props.agent}>
        <View
          testID={props.testID ? "entry-agent-" + props.testID : undefined}
          accessibilityLabel={`${props.agent!.kind === "edited" ? "Edited" : "Read"} by ${props.agent!.sessions.join(", ")}`}
          style={{ opacity: props.agent!.strength, ...opacityTransition() }}
        >
          <Icon name={props.agent!.kind === "edited" ? "file-pen" : "eye"} size={layout.iconXs} color={props.agent!.kind === "edited" ? colors.primary : colors.subtle} />
        </View>
      </If>
      <If when={props.badge}>
        <View
          testID={props.testID ? "entry-agent-badge-" + props.testID : undefined}
          accessibilityLabel={props.badge === "blocked" ? "An agent session here waits for approval" : "An agent session is working here"}
          style={{ flexDirection: "row", alignItems: "center", gap: px(3), paddingHorizontal: px(4), height: px(14), borderRadius: px(7), backgroundColor: props.badge === "blocked" ? colors.warningBg : colors.primaryBg }}
        >
          <Icon name="bot" size={px(10)} color={props.badge === "blocked" ? colors.warning : colors.primary} />
          <StatusDot activity={props.badge === "blocked" ? "blocked" : "working"} size={px(5)} />
        </View>
      </If>
      <If when={props.git !== null}>
        <If when={isFolder()} else={
          <Text testID={props.testID ? "entry-git-" + props.testID : undefined} style={{ color: props.nameColor, fontSize: fontSize.label, fontFamily: "Geist Mono", fontWeight: 600, minWidth: px(12), textAlign: "center" }}>
            {gitBadge(props.git ?? "")}
          </Text>
        }>
          <View testID={props.testID ? "entry-git-" + props.testID : undefined} style={{ width: px(6), height: px(6), marginHorizontal: px(3), borderRadius: px(3), backgroundColor: props.nameColor }} />
        </If>
      </If>
    </>
  );
}
