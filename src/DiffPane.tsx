import { Text, View, signal } from "nsh";
import { Button, DiffView, type DiffStats } from "nsh/base";
import type { GitDiffSnapshot } from "./gitTree";

const color = {
  bar: "#191f28",
  border: "#2e3947",
  text: "#eaf0f6",
  muted: "#a4b3c4",
  accent: "#8be0c2",
  selected: "#263d3c",
  warnBg: "#3b2f1f",
  warn: "#e8c479",
};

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
    <View testID="diff-pane" style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8,
        backgroundColor: color.bar, borderBottomWidth: 1, borderColor: color.border,
      }}>
        <Text testID="diff-path" class="truncate" style={{ color: color.text, fontSize: 13, fontWeight: 700, flex: 1 }}>
          {props.diff.path}
        </Text>
        <Text style={{ color: color.muted, fontSize: 12 }}>{diffSummary(props.diff)}</Text>
        <If when={stats() && !props.diff.binary}>
          <Text testID="diff-stats" style={{ color: color.muted, fontSize: 12 }}>
            +{stats()!.added} −{stats()!.deleted}
          </Text>
        </If>
        <If when={!props.diff.binary}>
          <Button testID="diff-layout" onPress={() => layout.set(layout() === "split" ? "unified" : "split")}
            style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4, backgroundColor: color.selected }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>{layout() === "split" ? "Split" : "Unified"}</Text>
          </Button>
        </If>
        <If when={props.diff.new_exists && !props.diff.binary}>
          <Button testID="diff-open-file" onPress={() => props.onOpenFile(props.diff.path)}
            style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Open file</Text>
          </Button>
        </If>
        <Button testID="diff-close" onPress={props.onClose} style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 }}>
          <Text style={{ color: color.muted, fontSize: 12 }}>Close</Text>
        </Button>
      </View>
      <If when={props.diff.binary} else={
        <View style={{ flex: 1, minHeight: 0 }}>
          <If when={props.diff.truncated}>
            <View style={{ paddingHorizontal: 10, paddingVertical: 5, backgroundColor: color.warnBg }}>
              <Text testID="diff-truncated" style={{ color: color.warn, fontSize: 12 }}>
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
          <Text testID="diff-binary" style={{ color: color.muted, fontSize: 13 }}>
            Binary file changed — diff preview is unavailable
          </Text>
        </View>
      </If>
    </View>
  );
}
