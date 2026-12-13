import { Scroll, Text, View, signal } from "nsh";
import { Button, Input } from "nsh/base";
import { entryGlyph } from "./fileGlyphs";
import { buildGitTree, sectionItems, type GitEntry, type GitSection, type GitStatusSnapshot, type GitTreeNode } from "./gitTree";

const color = {
  canvas: "#11151b",
  bar: "#1e2631",
  border: "#2e3947",
  text: "#eaf0f6",
  muted: "#a4b3c4",
  accent: "#8be0c2",
  selected: "#263d3c",
  warn: "#e8c479",
  danger: "#ffb9a8",
  info: "#7ec4f6",
};

function statusColor(status: string) {
  if (status === "M") return color.warn;
  if (status === "D" || status === "U") return color.danger;
  if (status === "R" || status === "C") return color.info;
  return color.accent;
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
            flexDirection: "row", alignItems: "center", gap: 3,
            paddingLeft: 8 + fileNode().depth * 12, paddingRight: 4, borderRadius: 4,
            backgroundColor: props.selectedDiffPath === fileNode().path ? color.selected : "transparent",
          }}>
            <Button testID={"sc-open-" + fileNode().id} disabled={props.loading}
              onPress={() => props.onSelectDiff(fileNode().path)}
              style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 4, borderRadius: 4 }}
              hoverStyle={{ backgroundColor: color.bar }}>
              <Text style={{ width: 12, color: statusColor(fileNode().status), fontSize: 11, fontWeight: 700, fontFamily: "monospace" }}>
                {fileNode().status}
              </Text>
              <Text style={{ width: 18, color: glyph().color, fontSize: 11, fontWeight: 700, fontFamily: "monospace" }}>
                {glyph().glyph}
              </Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text class="truncate" style={{ color: color.text, fontSize: 12 }}>{fileNode().name}</Text>
                <If when={section === "staged" && renamedFrom()}>
                  <Text class="truncate" style={{ color: color.muted, fontSize: 10 }}>← {renamedFrom()}</Text>
                </If>
              </View>
            </Button>
            <If when={section === "staged"} else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Button testID={"sc-stage-" + fileNode().path} accessibilityLabel={"Stage " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onStage(fileNode().path)}
                  style={{ paddingHorizontal: 5, paddingVertical: 4, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                  <Text style={{ color: color.accent, fontSize: 13, fontWeight: 700 }}>+</Text>
                </Button>
                <Button testID={"sc-revert-" + fileNode().path}
                  accessibilityLabel={(fileNode().untracked ? "Delete untracked " : "Revert ") + fileNode().path}
                  disabled={props.loading}
                  onPress={() => fileNode().untracked ? props.onRemoveUntracked(fileNode().entry) : props.onRevert(fileNode().entry)}
                  style={{ paddingHorizontal: 5, paddingVertical: 4, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                  <Text style={{ color: color.danger, fontSize: 12, fontWeight: 700 }}>↺</Text>
                </Button>
              </View>
            }>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Button testID={"sc-unstage-" + fileNode().path} accessibilityLabel={"Unstage " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onUnstage(fileNode().path)}
                  style={{ paddingHorizontal: 5, paddingVertical: 4, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                  <Text style={{ color: color.muted, fontSize: 13, fontWeight: 700 }}>−</Text>
                </Button>
                <Button testID={"sc-revert-staged-" + fileNode().path} accessibilityLabel={"Revert " + fileNode().path}
                  disabled={props.loading} onPress={() => props.onRevert(fileNode().entry)}
                  style={{ paddingHorizontal: 5, paddingVertical: 4, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                  <Text style={{ color: color.danger, fontSize: 12, fontWeight: 700 }}>↺</Text>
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
                flexDirection: "row", alignItems: "center", gap: 6,
                paddingLeft: 8 + dirNode().depth * 12, paddingRight: 8, paddingVertical: 6, borderRadius: 4,
              }}
              hoverStyle={{ backgroundColor: color.bar }}>
              <Text style={{ width: 12, color: color.accent, fontSize: 11 }}>
                {collapsedDirs().has(dirNode().id) ? "▸" : "▾"}
              </Text>
              <Text class="truncate" style={{ flex: 1, color: color.text, fontSize: 12, fontWeight: 600 }}>{dirNode().name}</Text>
              <Text testID={"sc-count-" + dirNode().id} style={{ color: color.muted, fontSize: 11 }}>{dirNode().count}</Text>
            </Button>
          );
        })()}
      </If>
    );
  }

  return (
    <View testID="source-control-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: 11, gap: 7, borderBottomWidth: 1, borderColor: color.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
          <Text testID="sc-branch" class="truncate" style={{ flex: 1, color: color.text, fontSize: 12, fontWeight: 700 }}>
            {props.status ? (props.status.repo ? (props.status.branch || "HEAD") : "No Git repository") : "Source Control"}
          </Text>
          <If when={props.status?.repo}>
            <Button testID="sc-pull" onPress={props.onPull} disabled={props.loading} style={{ padding: 4 }}>
              <Text style={{ color: color.accent, fontSize: 12 }}>Pull</Text>
            </Button>
            <Button testID="sc-push" onPress={props.onPush} disabled={props.loading} style={{ padding: 4 }}>
              <Text style={{ color: color.accent, fontSize: 12 }}>Push</Text>
            </Button>
          </If>
          <Button testID="sc-refresh" onPress={props.onRefresh} disabled={props.loading} style={{ padding: 4 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Refresh</Text>
          </Button>
        </View>
        <If when={props.status?.repo}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Input testID="sc-commit-message" value={commitMessage()} placeholder="Commit message" autoCorrect={false}
              onChange={({ value }) => commitMessage.set(value)} onSubmit={() => { void submitCommit(); }}
              style={{ flex: 1, color: color.text, fontSize: 12, paddingHorizontal: 7, paddingVertical: 5, backgroundColor: color.canvas, borderRadius: 4 }} />
            <Button testID="sc-commit" disabled={props.loading || !stagedCount() || !commitMessage().trim()}
              onPress={() => { void submitCommit(); }}
              style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4, backgroundColor: color.selected }}>
              <Text style={{ color: stagedCount() && commitMessage().trim() ? color.accent : color.muted, fontSize: 12 }}>Commit</Text>
            </Button>
          </View>
        </If>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: 7, gap: 4 }}>
          <If when={!props.status}>
            <Text style={{ color: color.muted, padding: 8, fontSize: 12 }}>
              {props.loading ? "Loading Git status…" : "Open Source Control to inspect changes"}
            </Text>
          </If>
          <If when={props.status && !props.status.repo}>
            <Text testID="sc-not-repo" style={{ color: color.muted, padding: 8, fontSize: 12 }}>Not a Git repository</Text>
          </If>
          <If when={props.status?.repo && !props.status.entries.length}>
            <Text testID="sc-clean" style={{ color: color.muted, padding: 8, fontSize: 12 }}>Working tree clean</Text>
          </If>
          <If when={stagedCount() > 0}>
            <Button testID="sc-section-staged" onPress={() => toggleSection("staged")}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6, paddingVertical: 5, borderRadius: 4 }}
              hoverStyle={{ backgroundColor: color.bar }}>
              <Text style={{ color: color.muted, fontSize: 11, fontWeight: 700 }}>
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
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6, paddingVertical: 5, borderRadius: 4 }}
              hoverStyle={{ backgroundColor: color.bar }}>
              <Text style={{ color: color.muted, fontSize: 11, fontWeight: 700 }}>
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
