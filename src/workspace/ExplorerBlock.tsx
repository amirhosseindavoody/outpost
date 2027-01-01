// An explorer as a dock block: a file tree that starts at any folder, with a
// path bar to move up, a button to reveal the active file, and the same rows
// as the sidebar Explorer.
import { endsHold, holdMenu } from "../ui/holdMenu";
import { Scroll, Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import { isMutedDirectory } from "../fileIcons";
import { Icon, IconButton } from "../Icon";
import type { FileTree } from "../state/fileTree";
import { colors, fontSize, gitStatusColor, layout, radius, space } from "../theme";
import { TREE_INDENT, TreeRowContent } from "./TreeRow";
import { dropFolder } from "../state/hosts";
import type { FileMark, FolderBadge } from "../state/agentTouches";
import { px } from "../uiScale";

export interface ExplorerBlockProps {
  /** For test ids: `files-<key>-…`. */
  id: string;
  tree: FileTree;
  workspaceName: string;
  activePath: () => string | null;
  gitStatus: (path: string, folder: boolean) => { code: string; staged: boolean } | null;
  onOpen: (path: string, preview: boolean) => void;
  onError: (failure: unknown) => void;
  /** Another host's target when the tree shows that host's files. */
  host?: string;
  /** Right click on an entry. */
  onEntryMenu?: (path: string, folder: boolean, at?: { x: number; y: number }) => void;
  /** An entry started to be dragged. */
  onDragEntry?: (path: string) => void;
  /** Whether an entry from another explorer is being dragged, to show where it would land. */
  dragActive?: () => boolean;
  /** The mouse was released over this tree during a drag: the folder it points at. */
  onDropOn?: (folder: string) => void;
  /** Files from the file manager were dropped on this tree. */
  onFilesDropped?: (uris: string[], folder: string) => void;
  /** What agent sessions did to a file lately, for the workspace's own tree. */
  agentMark?: (path: string) => FileMark | null;
  /** A folder where a busy agent session works. */
  agentBadge?: (path: string) => FolderBadge | null;
}

export function ExplorerBlock(props: ExplorerBlockProps) {
  const prefix = `files-${props.id}`;
  let lastPress = { path: "", time: 0 };
  const segments = () => {
    const root = props.tree.root();
    const parts = root ? root.split("/") : [];
    return [{ name: props.workspaceName, path: "" }, ...parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }))];
  };
  const act = (work: Promise<unknown>) => { void work.catch(props.onError); };
  /** The entry under the mouse, so a drop lands in its folder. */
  const hovered = signal<{ path: string; folder: boolean } | null>(null);
  const dropHere = () => {
    const row = hovered();
    return row ? dropFolder(row.path, row.folder) : props.tree.root();
  };
  return (
    <View
      testID={prefix}
      style={{ flex: 1, minHeight: 0, backgroundColor: colors.background, borderWidth: props.dragActive?.() ? 1 : 0, borderColor: colors.primary }}
      onMouseUp={() => props.onDropOn?.(dropHere())}
      onMouseLeave={() => hovered.set(null)}
      onFileDrop={(event) => { if (event.uris.length) props.onFilesDropped?.(event.uris, dropHere()); }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.base, height: px(32), borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
        <If when={props.host}>
          <View testID={`${prefix}-host`} style={{ flexDirection: "row", alignItems: "center", gap: px(4), paddingHorizontal: space.snug, paddingVertical: 1, borderRadius: radius.sm, backgroundColor: colors.accent }}>
            <Icon name="server" size={layout.iconXs} color={colors.muted} />
            <Text class="truncate" style={{ maxWidth: px(120), color: colors.muted, fontSize: fontSize.sm }}>{props.host}</Text>
          </View>
        </If>
        <IconButton testID={`${prefix}-up`} icon="chevron-up" label="Parent folder" disabled={props.tree.root() === ""} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => act(props.tree.up())} />
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: px(2), overflow: "hidden" }}>
          <Each of={segments()} key={(segment) => segment.path}>
            {(segment) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: px(2), flexShrink: segment().path === props.tree.root() ? 0 : 1, minWidth: 0 }}>
                <If when={segment().path !== ""}>
                  <Icon name="chevron-right" size={layout.iconXs} color={colors.subtle} />
                </If>
                <Button testID={`${prefix}-crumb-${segment().path || "."}`} onPress={() => act(props.tree.navigate(segment().path))}
                  hoverStyle={{ backgroundColor: colors.accent }} style={{ paddingHorizontal: space.snug, paddingVertical: px(2), borderRadius: radius.sm, minWidth: 0 }}>
                  <Text class="truncate" style={{ color: segment().path === props.tree.root() ? colors.foreground : colors.muted, fontSize: fontSize.sm, fontWeight: segment().path === props.tree.root() ? 600 : 400 }}>{segment().name}</Text>
                </Button>
              </View>
            )}
          </Each>
        </View>
        <IconButton testID={`${prefix}-reveal`} icon="eye" label="Reveal active file" disabled={!props.activePath()} size={layout.controlXs} iconSize={layout.iconSm}
          onPress={() => { const path = props.activePath(); if (path) act(props.tree.reveal(path)); }} />
        <IconButton testID={`${prefix}-refresh`} icon="refresh-cw" label="Refresh" size={layout.controlXs} iconSize={layout.iconSm} onPress={() => act(props.tree.refresh())} />
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View role="tree" style={{ padding: space.snug }}>
          <Each of={props.tree.rows()} key={(row) => row.path}>
            {(row) => {
              const isFolder = () => row().entry.kind === "directory";
              const git = () => props.gitStatus(row().path, isFolder());
              const nameColor = () => {
                const match = git();
                if (match) return gitStatusColor(match.code, match.staged);
                if (isFolder() && isMutedDirectory(row().entry.name)) return colors.subtle;
                return row().entry.kind === "other" ? colors.muted : colors.foreground;
              };
              const highlighted = () => props.tree.selected() === row().path || props.activePath() === row().path;
              return (
                <View
                  testID={`${prefix}-entry-${row().path}`}
                  role="treeitem"
                  accessibilityLabel={row().entry.name}
                  accessibilityLevel={row().depth + 1}
                  accessibilityState={{ selected: highlighted(), expanded: isFolder() ? row().open : undefined }}
                  disabled={row().entry.kind === "other"}
                  onMouseEnter={() => hovered.set({ path: row().path, folder: isFolder() })}
                  {...holdMenu((at) => props.onEntryMenu?.(row().path, isFolder(), at))}
                  onPanStart={() => props.onDragEntry?.(row().path)}
                  onPress={() => {
                    if (endsHold()) return;
                    const path = row().path;
                    props.tree.select(path);
                    if (isFolder()) { act(props.tree.toggle(path)); return; }
                    const now = Date.now();
                    const double = lastPress.path === path && now - lastPress.time < 1000;
                    lastPress = { path, time: now };
                    props.onOpen(path, !double);
                  }}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  selectedStyle={{ backgroundColor: colors.selected }}
                  style={{ height: layout.treeRowHeight, flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: space.snug + row().depth * px(TREE_INDENT), paddingRight: space.snug, borderRadius: radius.base }}
                >
                  <TreeRowContent row={row()} nameColor={nameColor()} git={git()?.code ?? null}
                    agent={isFolder() ? null : props.agentMark?.(row().path) ?? null}
                    badge={isFolder() ? props.agentBadge?.(row().path) ?? null : null} />
                </View>
              );
            }}
          </Each>
          <If when={!props.tree.rows().length}>
            <Text testID={`${prefix}-empty`} style={{ color: colors.muted, padding: space.base, fontSize: fontSize.base }}>This folder is empty</Text>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
