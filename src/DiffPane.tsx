import { Text, View, signal } from "nsh";
import { Button, DiffView, type DiffStats } from "nsh/base";
import type { GitDiffSnapshot } from "./gitTree";
import { colors, fontSize, radius, space } from "./theme";

function diffSummary(diff: GitDiffSnapshot) {
  if (diff.binary) return "Binary";
  if (!diff.old_exists && diff.new_exists) return "Untracked / Added";
  if (diff.old_exists && !diff.new_exists) return "Deleted";
  return "HEAD vs working tree";
}

export function DiffPane(props: {
  diff: GitDiffSnapshot;
  onOpenFile: (path: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const layout = signal<"split" | "unified">("split");
  const stats = signal<DiffStats | null>(null);

  return (
    <View testID="diff-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{
        flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.base,
        backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border,
      }}>
        <Text testID="diff-path" class="truncate" style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600, flex: 1 }}>
          {props.diff.path}
        </Text>
        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{diffSummary(props.diff)}</Text>
        <If when={stats() && !props.diff.binary}>
          <Text testID="diff-stats" style={{ color: colors.muted, fontSize: fontSize.sm }}>
            +{stats()!.added} −{stats()!.deleted}
          </Text>
        </If>
        <If when={!props.diff.binary}>
          <Button testID="diff-layout" onPress={() => layout.set(layout() === "split" ? "unified" : "split")}
            style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{layout() === "split" ? "Split" : "Unified"}</Text>
          </Button>
        </If>
        <If when={props.diff.new_exists && !props.diff.binary}>
          <Button testID="diff-open-file" onPress={() => props.onOpenFile(props.diff.path)}
            style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}
            hoverStyle={{ backgroundColor: colors.accent }}>
            <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Open file</Text>
          </Button>
        </If>
        <Button testID="diff-close" onPress={props.onClose}
          style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}
          hoverStyle={{ backgroundColor: colors.accent }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Close</Text>
        </Button>
      </View>
      <If when={props.diff.binary} else={
        <View style={{ flex: 1, minHeight: 0 }}>
          <If when={props.diff.truncated}>
            <View style={{ paddingHorizontal: space.comfy, paddingVertical: space.snug, backgroundColor: colors.warningBg }}>
              <Text testID="diff-truncated" style={{ color: colors.warning, fontSize: fontSize.sm }}>
                Showing the first 1 MiB of each side
              </Text>
            </View>
          </If>
          <DiffView testID="diff-view" oldValue={props.diff.old_text} newValue={props.diff.new_text}
            language={props.diff.path.split("/").pop()} layout={layout()}
            onStatsChange={({ stats: next }) => stats.set(next)}
            style={{ flex: 1, minHeight: 0 }} />
        </View>
      }>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text testID="diff-binary" style={{ color: colors.muted, fontSize: fontSize.base }}>
            Binary file changed — diff preview is unavailable
          </Text>
        </View>
      </If>
    </View>
  );
}
