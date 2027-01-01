// An agent's diff in the editor's diff view, or as colored lines when it is
// not a patch.
import { Text, View, computed } from "nsh";
import { DiffView } from "nsh/base";
import { presentAgentDiff } from "../agentTranscript";
import { colors, font, fontSize, radius, space } from "../theme";
import { px } from "../uiScale";

const MAX_HEIGHT = 280;
const rowHeight = () => Math.round(fontSize.sm * 1.7);

/** The rows two texts take as a diff: what differs, three lines around it, and the line that says where. */
export function changedRows(before: string, after: string): number {
  const old = before.trimEnd().split("\n");
  const now = after.trimEnd().split("\n");
  const least = Math.min(old.length, now.length);
  let start = 0;
  while (start < least && old[start] === now[start]) start++;
  let end = 0;
  while (end < least - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  return 1 + Math.min(3, start) + (old.length - start - end) + (now.length - start - end) + Math.min(3, end);
}

export function AgentDiff(props: { testID: string; diff: string; maxHeight?: number; /** No frame of its own, for a diff inside a card. */ bare?: boolean }) {
  const most = () => px(props.maxHeight ?? MAX_HEIGHT);
  const diff = computed(() => {
    const shown = presentAgentDiff(props.diff);
    if (shown.mode === "lines") return { lines: shown.lines };
    const rows = shown.mode === "patch"
      ? Math.max(1, shown.patch.trimEnd().split("\n").filter((text) => !/^(diff |index |--- |\+\+\+ )/.test(text)).length)
      : changedRows(shown.oldText, shown.newText);
    return {
      editor: {
        rows,
        oldValue: shown.mode === "texts" ? shown.oldText : undefined,
        newValue: shown.mode === "texts" ? shown.newText : undefined,
        patch: shown.mode === "patch" ? shown.patch : undefined,
        // The view starts a patch with a row for its first "@@", which is
        // empty when git names no function there.
        skipped: shown.mode === "patch" && /^@@ [^@]* @@\s*$/.test(shown.patch.split("\n").find((text) => text.startsWith("@@")) ?? "") ? 1 : 0,
      },
    };
  });
  return (
    <View>
      <If when={diff().editor}>
        {(editor) => (
          <View style={{ height: Math.min(most(), (editor().rows - editor().skipped) * rowHeight() + 4), ...(props.bare ? {} : { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md }), overflow: "hidden" }}>
            <DiffView
              testID={props.testID}
              oldValue={editor().oldValue}
              newValue={editor().newValue}
              patch={editor().patch}
              layout="unified"
              fontFamily={font.mono}
              fontSize={fontSize.sm}
              lineHeight={rowHeight()}
              style={{ flex: 1, marginTop: -editor().skipped * rowHeight() }}
            />
          </View>
        )}
      </If>
      <If when={diff().lines}>
        {(lines) => (
          <View testID={props.testID} style={{ backgroundColor: colors.surface, borderRadius: radius.md, padding: space.cozy }}>
            <Each of={lines()} key={(_line, index) => index}>
              {(line) => (
                <Text style={{
                  fontFamily: font.mono,
                  fontSize: fontSize.sm,
                  color: line().kind === "add" ? colors.git.added : line().kind === "del" ? colors.git.deleted : colors.muted,
                }}>{line().text || " "}</Text>
              )}
            </Each>
          </View>
        )}
      </If>
    </View>
  );
}

/** `+12 −3`, in the colors of a diff, and nothing for no lines. */
export function LineCounts(props: { additions: number; deletions: number; testID?: string }) {
  return (
    <View testID={props.testID} style={{ flexDirection: "row", gap: space.snug }}>
      <If when={props.additions > 0}>
        <Text style={{ color: colors.git.added, fontSize: fontSize.label, fontFamily: font.mono }}>+{props.additions}</Text>
      </If>
      <If when={props.deletions > 0}>
        <Text style={{ color: colors.git.deleted, fontSize: fontSize.label, fontFamily: font.mono }}>−{props.deletions}</Text>
      </If>
    </View>
  );
}
