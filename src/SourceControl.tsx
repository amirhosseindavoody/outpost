import { Scroll, Text, View, signal } from "nsh";
import { Button, Input } from "nsh/base";
import { entryGlyph } from "./fileGlyphs";
import { buildGitTree, sectionItems, type GitEntry, type GitSection, type GitStatusSnapshot, type GitTreeNode } from "./gitTree";
import { colors, font, fontSize, radius, space } from "./theme";

function statusColor(status: string) {
  if (status === "M") return colors.git.modified;
  if (status === "D" || status === "U") return colors.git.deleted;
  if (status === "R" || status === "C") return colors.git.renamed;
  if (status === "?") return colors.git.untracked;
  return colors.git.added;
}

export function SourceControl(props: {
  status: GitStatusSnapshot | null;
  loading: boolean;
  selectedDiffPath: string | null;
  onRefresh: () => void | Promise<void>;
  onSelectDiff: (path: string) => void | Promise<void>;
  onStage: (path: string) => void | Promise<void>;
  onUnstage: (path: string) => void | Promise<void>;
  onRevert: (entry: GitEntry) => void | Promise<void>;
  onRemoveUntracked: (entry: GitEntry) => void | Promise<void>;
  onCommit: (message: string) => Promise<boolean>;
  onPull: () => void | Promise<void>;
  onPush: () => void | Promise<void>;
}) {
  const commitMessage = signal("");
  const collapsedDirs = signal(new Set<string>());
  const collapsedSections = signal(new Set<GitSection>());

  const stagedCount = () => props.status ? sectionItems(props.status.entries, "staged").length : 0;
  const changesCount = () => props.status ? sectionItems(props.status.entries, "changes").length : 0;
  const stagedNodes = () => props.status ? buildGitTree(props.status.entries, "staged", collapsedDirs()) : [];
  const changeNodes = () => props.status ? buildGitTree(props.status.entries, "changes", collapsedDirs()) : [];

  function toggleDir(id: string) {
    const next = new Set(collapsedDirs());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    collapsedDirs.set(next);
  }

  function toggleSection(section: GitSection) {
    const next = new Set(collapsedSections());
    if (next.has(section)) next.delete(section);
    else next.add(section);
    collapsedSections.set(next);
  }

  async function submitCommit() {
    const message = commitMessage().trim();
    if (!message || !stagedCount() || props.loading) return;
    if (await props.onCommit(message)) commitMessage.set("");
  }

  function renderNode(section: GitSection, node: () => GitTreeNode) {
    return (
      <If when={node().kind === "dir"} else={(() => {
        const fileNode = () => node() as Extract<GitTreeNode, { kind: "file" }>;
        const glyph = () => entryGlyph(fileNode().name, "file");
        const renamedFrom = () => fileNode().entry.original_path;
        return (
          <View testID={"sc-item-" + fileNode().id} style={{
            flexDirection: "row", alignItems: "center", gap: space.snug,
            paddingLeft: space.base + fileNode().depth * space.section, paddingRight: space.snug, borderRadius: radius.base,
            backgroundColor: props.selectedDiffPath === fileNode().path ? colors.selected : "transparent",
          }}>
            <Button testID={"sc-open-" + fileNode().id} disabled={props.loading}
              onPress={() => props.onSelectDiff(fileNode().path)}
              style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingVertical: space.snug, paddingHorizontal: space.snug, borderRadius: radius.base }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Text style={{ width: 12, color: statusColor(fileNode().status), fontSize: fontSize.label, fontWeight: 700, fontFamily: font.mono }}>
                {fileNode().status}
              </Text>
              <Text style={{ width: 18, color: glyph().color, fontSize: fontSize.label, fontWeight: 700, fontFamily: font.mono }}>
                {glyph().glyph}
              </Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text class="truncate" style={{ color: statusColor(fileNode().status), fontSize: fontSize.sm }}>{fileNode().name}</Text>
                <If when={section === "staged" && renamedFrom()}>
                  <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>← {renamedFrom()}</Text>
                </If>
              </View>
            </Button>
            <If when={section === "staged"} else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <Button testID={"sc-stage-" + fileNode().path} accessibilityLabel={"Stage " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onStage(fileNode().path)}
                  style={{ paddingHorizontal: space.snug, paddingVertical: space.snug, borderRadius: radius.base }} hoverStyle={{ backgroundColor: colors.accent }}>
                  <Text style={{ color: colors.git.added, fontSize: fontSize.base, fontWeight: 700 }}>+</Text>
                </Button>
                <Button testID={"sc-revert-" + fileNode().path}
                  accessibilityLabel={(fileNode().untracked ? "Delete untracked " : "Revert ") + fileNode().path}
                  disabled={props.loading}
                  onPress={() => fileNode().untracked ? props.onRemoveUntracked(fileNode().entry) : props.onRevert(fileNode().entry)}
                  style={{ paddingHorizontal: space.snug, paddingVertical: space.snug, borderRadius: radius.base }} hoverStyle={{ backgroundColor: colors.accent }}>
                  <Text style={{ color: colors.destructive, fontSize: fontSize.sm, fontWeight: 700 }}>↺</Text>
                </Button>
              </View>
            }>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <Button testID={"sc-unstage-" + fileNode().path} accessibilityLabel={"Unstage " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onUnstage(fileNode().path)}
                  style={{ paddingHorizontal: space.snug, paddingVertical: space.snug, borderRadius: radius.base }} hoverStyle={{ backgroundColor: colors.accent }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.base, fontWeight: 700 }}>−</Text>
                </Button>
                <Button testID={"sc-revert-staged-" + fileNode().path} accessibilityLabel={"Revert " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onRevert(fileNode().entry)}
                  style={{ paddingHorizontal: space.snug, paddingVertical: space.snug, borderRadius: radius.base }} hoverStyle={{ backgroundColor: colors.accent }}>
                  <Text style={{ color: colors.destructive, fontSize: fontSize.sm, fontWeight: 700 }}>↺</Text>
                </Button>
              </View>
            </If>
          </View>
        );
      })()}>
        {(() => {
          const dirNode = () => node() as Extract<GitTreeNode, { kind: "dir" }>;
          return (
            <Button testID={"sc-dir-" + dirNode().id} onPress={() => toggleDir(dirNode().id)}
              style={{
                flexDirection: "row", alignItems: "center", gap: space.cozy,
                paddingLeft: space.base + dirNode().depth * space.section, paddingRight: space.base, paddingVertical: space.snug, borderRadius: radius.base,
              }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Text style={{ width: 12, color: colors.muted, fontSize: fontSize.label }}>
                {collapsedDirs().has(dirNode().id) ? "▸" : "▾"}
              </Text>
              <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{dirNode().name}</Text>
              <Text testID={"sc-count-" + dirNode().id} style={{ color: colors.muted, fontSize: fontSize.label }}>{dirNode().count}</Text>
            </Button>
          );
        })()}
      </If>
    );
  }

  return (
    <View testID="source-control-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: space.comfy, gap: space.cozy, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.snug }}>
          <Text testID="sc-branch" class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
            {props.status ? (props.status.repo ? (props.status.branch || "HEAD") : "No Git repository") : "Source Control"}
          </Text>
          <If when={props.status?.repo}>
            <Button testID="sc-pull" onPress={props.onPull} disabled={props.loading} style={{ padding: space.snug }}>
              <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Pull</Text>
            </Button>
            <Button testID="sc-push" onPress={props.onPush} disabled={props.loading} style={{ padding: space.snug }}>
              <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Push</Text>
            </Button>
          </If>
          <Button testID="sc-refresh" onPress={props.onRefresh} disabled={props.loading} style={{ padding: space.snug }}>
            <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Refresh</Text>
          </Button>
        </View>
        <If when={props.status?.repo}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
            <Input testID="sc-commit-message" value={commitMessage()} placeholder="Commit message" autoCorrect={false}
              onChange={({ value }) => commitMessage.set(value)} onSubmit={() => { void submitCommit(); }}
              style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.cozy, paddingVertical: space.snug, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
            <Button testID="sc-commit" disabled={props.loading || !stagedCount() || !commitMessage().trim()}
              onPress={() => { void submitCommit(); }}
              style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
              <Text style={{ color: stagedCount() && commitMessage().trim() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>Commit</Text>
            </Button>
          </View>
        </If>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: space.cozy, gap: space.snug }}>
          <If when={!props.status}>
            <Text style={{ color: colors.muted, padding: space.base, fontSize: fontSize.sm }}>
              {props.loading ? "Loading Git status…" : "Open Source Control to inspect changes"}
            </Text>
          </If>
          <If when={props.status && !props.status.repo}>
            <Text testID="sc-not-repo" style={{ color: colors.muted, padding: space.base, fontSize: fontSize.sm }}>Not a Git repository</Text>
          </If>
          <If when={props.status?.repo && !props.status.entries.length}>
            <Text testID="sc-clean" style={{ color: colors.muted, padding: space.base, fontSize: fontSize.sm }}>Working tree clean</Text>
          </If>
          <If when={stagedCount() > 0}>
            <Button testID="sc-section-staged" onPress={() => toggleSection("staged")}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.cozy, paddingVertical: space.snug, borderRadius: radius.base }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 700 }}>
                {collapsedSections().has("staged") ? "▸" : "▾"} STAGED ({stagedCount()})
              </Text>
            </Button>
            <If when={!collapsedSections().has("staged")}>
              <Each of={stagedNodes()} key={(node) => node.id}>
                {(node) => renderNode("staged", node)}
              </Each>
            </If>
          </If>
          <If when={changesCount() > 0}>
            <Button testID="sc-section-changes" onPress={() => toggleSection("changes")}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.cozy, paddingVertical: space.snug, borderRadius: radius.base }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 700 }}>
                {collapsedSections().has("changes") ? "▸" : "▾"} CHANGES ({changesCount()})
              </Text>
            </Button>
            <If when={!collapsedSections().has("changes")}>
              <Each of={changeNodes()} key={(node) => node.id}>
                {(node) => renderNode("changes", node)}
              </Each>
            </If>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
