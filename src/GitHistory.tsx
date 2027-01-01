import { effect, Scroll, Text, untracked, View, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { formatGitDate, type GitCommitFile, type GitLogEntry } from "./gitReview";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import { takeKeys, type Place } from "./vim/places";
import { px } from "./uiScale";

export function GitHistory(props: {
  title: string;
  entries: GitLogEntry[];
  hasMore: boolean;
  loading: boolean;
  selected: string | null;
  message: string;
  files: GitCommitFile[];
  onSelect: (sha: string) => void;
  onOpenFile: (file: GitCommitFile) => void;
  /** Every file of a commit in one tab. */
  onOpenChanges: (sha: string) => void;
  /** A commit and the working tree, in one tab. */
  onCompare: (sha: string) => void;
  onLoadMore: () => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const selectedEntry = () => props.entries.find((entry) => entry.sha === props.selected) ?? null;

  const rows = new Map<string, ViewRef>();
  const goTo = (index: number) => {
    const entry = props.entries[Math.max(0, Math.min(props.entries.length - 1, index))];
    if (!entry) return;
    if (entry.sha !== props.selected) props.onSelect(entry.sha);
    rows.get(entry.sha)?.reveal({ vertical: "nearest", animated: false });
  };
  const at = () => props.entries.findIndex((entry) => entry.sha === props.selected);
  const place: Place = {
    move: (steps) => goTo(at() + steps), half: (direction) => goTo(at() + direction * 6), edge: (end) => goTo(end ? props.entries.length - 1 : 0),
    open: () => { if (props.selected) props.onOpenChanges(props.selected); },
  };
  effect(() => {
    untracked(() => takeKeys(place));
    return () => takeKeys(null);
  });

  return (
    <View testID="git-history" onMouseUp={() => takeKeys(place)} style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.base,
        paddingHorizontal: space.comfy,
        paddingVertical: space.cozy,
        backgroundColor: colors.surface,
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Icon name="history" size={layout.iconSm} color={colors.primary} />
        <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontWeight: 600, fontSize: fontSize.base }}>{props.title}</Text>
        <IconButton testID="git-history-refresh" icon="refresh-cw" label="Refresh history" disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onRefresh} />
        <IconButton testID="git-history-close" icon="x" label="Close history" size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
      </View>
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        <Scroll testID="git-history-list" style={{ width: px(320), borderRightWidth: 1, borderColor: colors.border }}>
          <View style={{ padding: space.cozy, gap: space.tight }}>
            <If when={props.entries.length > 0} else={
              <Text testID="git-history-empty" style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>
                {props.loading ? "Loading history…" : "No commits"}
              </Text>
            }>
              <Each of={props.entries} key={(entry) => entry.sha}>
                {(entry) => {
                  const active = () => props.selected === entry().sha;
                  return (
                    <Button
                      ref={(ref) => { rows.set(entry().sha, ref); }}
                      testID={"git-history-commit-" + entry().short_sha}
                      selected={active()}
                      disabled={props.loading}
                      onPress={() => props.onSelect(entry().sha)}
                      hoverStyle={{ backgroundColor: colors.accent }}
                      style={{
                        alignItems: "flex-start",
                        gap: px(2),
                        paddingHorizontal: space.base,
                        paddingVertical: space.cozy,
                        borderRadius: radius.base,
                        backgroundColor: active() ? colors.selected : "transparent",
                      }}
                    >
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{entry().summary}</Text>
                      <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                        {entry().short_sha} · {entry().author} · {formatGitDate(entry().date_unix)}
                      </Text>
                      <If when={entry().refs.length > 0}>
                        <Text class="truncate" style={{ color: colors.primary, fontSize: fontSize.label }}>{entry().refs.join(" ")}</Text>
                      </If>
                    </Button>
                  );
                }}
              </Each>
              <If when={props.hasMore}>
                <Button testID="git-history-more" disabled={props.loading} onPress={props.onLoadMore} style={{ padding: space.cozy }}>
                  <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Load more</Text>
                </Button>
              </If>
            </If>
          </View>
        </Scroll>
        <Scroll style={{ flex: 1, minWidth: 0 }}>
          <View style={{ padding: space.comfy, gap: space.base }}>
            <If when={selectedEntry()} else={
              <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Select a commit to review its files.</Text>
            }>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.tight }}>
                <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>{selectedEntry()?.summary ?? ""}</Text>
                <IconButton testID="git-history-open-changes" icon="file-diff" label={t("history.openChanges")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onOpenChanges(selectedEntry()!.sha)} />
                <IconButton testID="git-history-compare" icon="arrow-left-right" label={t("history.compare")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onCompare(selectedEntry()!.sha)} />
              </View>
              <Text testID="git-history-message" style={{ color: colors.muted, fontSize: fontSize.sm, fontFamily: font.mono }}>{props.message}</Text>
              <Each of={props.files} key={(file) => file.path}>
                {(file) => (
                  <Button
                    testID={"git-history-file-" + file().path}
                    disabled={props.loading}
                    onPress={() => props.onOpenFile(file())}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: space.base,
                      paddingHorizontal: space.base,
                      paddingVertical: space.cozy,
                      borderRadius: radius.base,
                    }}
                  >
                    <Text style={{ width: px(16), color: colors.git.modified, fontFamily: font.mono, fontSize: fontSize.sm, fontWeight: 700 }}>{file().status}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{file().path}</Text>
                      <If when={file().original_path}>
                        <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>← {file().original_path}</Text>
                      </If>
                    </View>
                  </Button>
                )}
              </Each>
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
