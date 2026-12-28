import { Text, View, signal } from "nsh";
import { Button, DiffView, type DiffFile, type DiffStats, type DiffViewRef } from "nsh/base";
import { FileIcon } from "../fileIcons";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, font, fontSize, gitStatusColor, layout, space } from "../theme";
import { changesTitle, type Changes } from "./changes";

const LETTER: Record<DiffFile["status"], string> = { modified: "M", added: "A", deleted: "D", renamed: "R", copied: "C" };

/** Every changed file of a comparison in one scrolling view. */
export function ChangesPane(props: {
  changesKey: string;
  changes: Changes | null;
  fontSize: number;
  onOpenFile: (path: string) => void;
  onRefresh: () => void;
}) {
  const split = signal(true);
  const stats = signal<DiffStats | null>(null);
  const allCollapsed = signal(false);
  const empty = () => props.changes !== null && !props.changes.patch;
  const against = () => !props.changesKey.startsWith("commit:");
  let view: DiffViewRef | undefined;

  async function toggleAll() {
    const collapse = !allCollapsed();
    for (const file of await view?.files() ?? []) collapse ? view?.collapseFile(file.path) : view?.expandFile(file.path);
    allCollapsed.set(collapse);
  }

  function fileHeader(file: DiffFile) {
    const color = () => gitStatusColor(LETTER[file.status], false);
    return (
      <View class="group" testID={"changes-file-" + file.path} style={{ flex: 1, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface, paddingRight: space.cozy }}>
        <Button accessibilityLabel={file.path} onPress={() => view?.toggleFile(file.path)}
          style={{ flex: 1, minWidth: 0, height: "100%", flexDirection: "row", alignItems: "center", gap: space.cozy, paddingLeft: space.cozy }}>
          <Icon name={file.collapsed ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
          <FileIcon name={file.path.split("/").pop() || file.path} kind="file" size={layout.iconXs + 2} />
          <Text class="truncate" style={{ flexShrink: 1, minWidth: 0, color: color(), fontSize: fontSize.sm }}>
            {file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}
          </Text>
          <Text style={{ color: colors.git.added, fontSize: fontSize.label }}>{file.binary ? t("changes.binary") : `+${file.added}`}</Text>
          <If when={!file.binary}>
            <Text style={{ color: colors.git.deleted, fontSize: fontSize.label }}>−{file.deleted}</Text>
          </If>
        </Button>
        <If when={against() && file.status !== "deleted"}>
          <IconButton onRowHover testID={"changes-open-" + file.path} icon="file-text" label={t("diff.openFile")} size={layout.controlXs} iconSize={layout.iconXs}
            onPress={() => props.onOpenFile(file.path)} />
        </If>
      </View>
    );
  }

  return (
    <View testID="changes-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight, height: layout.tabBarHeight, paddingLeft: space.comfy, paddingRight: space.base, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text class="truncate" style={{ flexShrink: 1, color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>{changesTitle(props.changesKey)}</Text>
        <If when={!empty() && stats()}>
          <Text testID="changes-added" style={{ color: colors.git.added, fontSize: fontSize.label, marginLeft: space.cozy }}>+{stats()!.added}</Text>
          <Text testID="changes-deleted" style={{ color: colors.git.deleted, fontSize: fontSize.label, marginLeft: space.snug }}>−{stats()!.deleted}</Text>
        </If>
        <View style={{ flex: 1 }} />
        <If when={!empty()}>
          <IconButton testID="changes-previous" icon="arrow-up" label={t("diff.previousHunk")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void view?.previousHunk(); }} />
          <IconButton testID="changes-next" icon="arrow-down" label={t("diff.nextHunk")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void view?.nextHunk(); }} />
          <IconButton testID="changes-collapse" icon={allCollapsed() ? "chevrons-up-down" : "chevrons-down-up"} label={allCollapsed() ? t("changes.expand") : t("changes.collapse")}
            size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void toggleAll(); }} />
          <IconButton testID="changes-layout" icon={split() ? "rows-2" : "columns-2"} label={split() ? t("diff.unified") : t("diff.split")}
            size={layout.controlSm} iconSize={layout.iconSm} onPress={() => split.set(!split())} />
        </If>
        <IconButton testID="changes-refresh" icon="refresh-cw" label={t("ui.refresh")} size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onRefresh} />
      </View>
      <If when={props.changes?.omitted.length}>
        <Text testID="changes-omitted" style={{ color: colors.muted, backgroundColor: colors.surface, fontSize: fontSize.label, paddingHorizontal: space.comfy, paddingVertical: space.snug, borderBottomWidth: 1, borderColor: colors.border }}>
          {t("changes.omitted", { files: props.changes!.omitted.slice(0, 5).join(", ") + (props.changes!.omitted.length > 5 ? ` +${props.changes!.omitted.length - 5}` : "") })}
        </Text>
      </If>
      <If when={props.changes?.patch} else={
        <Text testID="changes-empty" style={{ color: colors.muted, padding: space.comfy, fontSize: fontSize.sm }}>
          {props.changes ? t("changes.none") : t("changes.loading")}
        </Text>
      }>
        <DiffView
          testID="changes-view"
          ref={(ref) => { view = ref; }}
          patch={props.changes!.patch}
          layout={split() ? "split" : "unified"}
          inline="word"
          fontFamily={font.mono}
          fontSize={props.fontSize}
          renderFileHeader={fileHeader}
          onStatsChange={({ stats: next }) => stats.set(next)}
          style={{ flex: 1, minHeight: 0 }}
        />
      </If>
    </View>
  );
}
