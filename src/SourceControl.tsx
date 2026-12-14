import { Scroll, Text, View, signal } from "nsh";
import { Button, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { FileIcon } from "./fileIcons";
import { GitGraph } from "./GitGraph";
import type { GitGraphRow } from "./gitReview";
import { buildGitTree, sectionItems, type GitEntry, type GitSection, type GitStatusSnapshot, type GitTreeNode } from "./gitTree";
import { Icon, IconButton } from "./Icon";
import { rtlLabel, t } from "./i18n";
import { GRAPH_MAX, GRAPH_MIN, clampSize, readResizeSize } from "./panelSize";
import { colors, font, fontSize, gitStatusColor, layout, radius, space } from "./theme";

const GRAPH_HANDLE = 5;
const GRAPH_LIST_MIN = 80;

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
  onShowHistory: () => void;
  graphRows: GitGraphRow[];
  graphHasMore: boolean;
  graphLoading: boolean;
  graphSelected: string | null;
  graphCollapsed: boolean;
  graphHeight: number;
  onGraphToggle: () => void;
  onGraphSelect: (sha: string) => void;
  onGraphLoadMore: () => void;
  onGraphRefresh: () => void;
  onGraphResize: (height: number) => void;
}) {
  const commitMessage = signal("");
  const collapsedDirs = signal(new Set<string>());
  const collapsedSections = signal(new Set<GitSection>());
  const graphSpace = signal(0);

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

  const graphMax = () => {
    if (graphSpace() < 1) return GRAPH_MAX;
    const room = graphSpace() - GRAPH_HANDLE - GRAPH_LIST_MIN - layout.treeRowHeight;
    return Math.max(GRAPH_MIN, Math.min(GRAPH_MAX, Math.round(room)));
  };
  const graphShown = () => clampSize(props.graphHeight, GRAPH_MIN, graphMax());

  function resizeGraph(event: unknown) {
    const size = readResizeSize(event);
    if (size === null) return;
    const next = clampSize(size - layout.treeRowHeight, GRAPH_MIN, graphMax());
    if (next !== props.graphHeight) props.onGraphResize(next);
  }

  function graph(collapsed: boolean, height: number) {
    return (
      <GitGraph
        rows={props.graphRows}
        hasMore={props.graphHasMore}
        loading={props.graphLoading}
        selected={props.graphSelected}
        collapsed={collapsed}
        height={height}
        onToggle={props.onGraphToggle}
        onSelect={props.onGraphSelect}
        onLoadMore={props.onGraphLoadMore}
        onRefresh={props.onGraphRefresh}
      />
    );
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
        const renamedFrom = () => fileNode().entry.original_path;
        const rowColor = () => gitStatusColor(fileNode().status, section === "staged");
        return (
          <View testID={"sc-item-" + fileNode().id} style={{
            flexDirection: "row", alignItems: "center", gap: space.tight, minHeight: layout.treeRowHeight,
            paddingLeft: space.cozy + fileNode().depth * space.section, paddingRight: space.tight, borderRadius: radius.base,
            backgroundColor: props.selectedDiffPath === fileNode().path ? colors.selected : "transparent",
          }}>
            <Button testID={"sc-open-" + fileNode().id} disabled={props.loading}
              onPress={() => props.onSelectDiff(fileNode().path)}
              style={{ flex: 1, minWidth: 0, minHeight: layout.treeRowHeight, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.snug, borderRadius: radius.base }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Text style={{ width: 12, color: rowColor(), fontSize: fontSize.label, fontWeight: 700, fontFamily: font.mono }}>
                {fileNode().status}
              </Text>
              <FileIcon name={fileNode().name} kind="file" size={layout.iconXs + 2} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text class="truncate" style={{ color: rowColor(), fontSize: fontSize.sm }}>{fileNode().name}</Text>
                <If when={section === "staged" && renamedFrom()}>
                  <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>← {renamedFrom()}</Text>
                </If>
              </View>
            </Button>
            <If when={section === "staged"} else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <IconButton testID={"sc-stage-" + fileNode().path} icon="plus" label={"Stage " + fileNode().path} tooltip="Stage changes"
                  color={colors.git.added} disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => props.onStage(fileNode().path)} />
                <IconButton testID={"sc-revert-" + fileNode().path} icon={fileNode().untracked ? "trash-2" : "rotate-ccw"}
                  label={(fileNode().untracked ? "Delete untracked " : "Revert ") + fileNode().path}
                  tooltip={fileNode().untracked ? "Delete untracked file" : "Discard changes"}
                  color={colors.destructive} disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => fileNode().untracked ? props.onRemoveUntracked(fileNode().entry) : props.onRevert(fileNode().entry)} />
              </View>
            }>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <IconButton testID={"sc-unstage-" + fileNode().path} icon="minus" label={"Unstage " + fileNode().path} tooltip="Unstage changes"
                  disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => props.onUnstage(fileNode().path)} />
                <IconButton testID={"sc-revert-staged-" + fileNode().path} icon="rotate-ccw" label={"Revert " + fileNode().path} tooltip="Discard changes"
                  color={colors.destructive} disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => props.onRevert(fileNode().entry)} />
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
                flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight,
                paddingLeft: space.cozy + dirNode().depth * space.section, paddingRight: space.base, borderRadius: radius.base,
              }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <Icon name={collapsedDirs().has(dirNode().id) ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
              <FileIcon name={dirNode().name} kind="directory" open={!collapsedDirs().has(dirNode().id)} size={layout.iconXs + 2} />
              <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{dirNode().name}</Text>
              <Text testID={"sc-count-" + dirNode().id} style={{ color: colors.muted, fontSize: fontSize.label }}>{dirNode().count}</Text>
            </Button>
          );
        })()}
      </If>
    );
  }

  function changeList() {
    return (
      <View style={{ padding: space.cozy, gap: space.tight }}>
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
            style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingHorizontal: space.cozy, borderRadius: radius.base }}
            hoverStyle={{ backgroundColor: colors.accent }}>
            <Icon name={collapsedSections().has("staged") ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
            <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>STAGED</Text>
            <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{stagedCount()}</Text>
          </Button>
          <If when={!collapsedSections().has("staged")}>
            <Each of={stagedNodes()} key={(node) => node.id}>
              {(node) => renderNode("staged", node)}
            </Each>
          </If>
        </If>
        <If when={changesCount() > 0}>
          <Button testID="sc-section-changes" onPress={() => toggleSection("changes")}
            style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingHorizontal: space.cozy, borderRadius: radius.base }}
            hoverStyle={{ backgroundColor: colors.accent }}>
            <Icon name={collapsedSections().has("changes") ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
            <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>CHANGES</Text>
            <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{changesCount()}</Text>
          </Button>
          <If when={!collapsedSections().has("changes")}>
            <Each of={changeNodes()} key={(node) => node.id}>
              {(node) => renderNode("changes", node)}
            </Each>
          </If>
        </If>
      </View>
    );
  }

  return (
    <View testID="source-control-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        height: layout.sidebarHeaderHeight,
        paddingHorizontal: space.section,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, ...rtlLabel }}>{t("panel.sourceControl")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
          <If when={props.status?.repo}>
            <IconButton testID="sc-history" icon="history" label="Git history" disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onShowHistory} />
            <IconButton testID="sc-pull" icon="download" label="Pull" disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onPull} />
            <IconButton testID="sc-push" icon="upload" label="Push" disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onPush} />
          </If>
          <IconButton testID="sc-refresh" icon="refresh-cw" label="Refresh Source Control" disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onRefresh} />
        </View>
      </View>
      <If when={props.status?.repo || !props.status}>
        <View style={{ paddingHorizontal: space.base, paddingVertical: space.cozy, gap: space.cozy, borderBottomWidth: 1, borderColor: colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy }}>
            <Icon name="git-branch" size={layout.iconXs} color={colors.muted} />
            <Text testID="sc-branch" class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
              {props.status ? (props.status.branch || "HEAD") : "Loading repository…"}
            </Text>
          </View>
          <If when={props.status?.repo}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
              <Input testID="sc-commit-message" value={commitMessage()} placeholder="Commit message" autoCorrect={false}
                onChange={({ value }) => commitMessage.set(value)} onSubmit={() => { void submitCommit(); }}
                style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.cozy, paddingVertical: space.snug, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
              <IconButton
                testID="sc-commit"
                icon="git-commit-horizontal"
                label="Commit"
                tooltip="Commit staged changes"
                disabled={props.loading || !stagedCount() || !commitMessage().trim()}
                color={stagedCount() && commitMessage().trim() ? colors.foreground : colors.subtle}
                size={layout.controlSm}
                iconSize={layout.iconSm}
                style={{ backgroundColor: colors.selected }}
                onPress={() => { void submitCommit(); }}
              />
            </View>
          </If>
        </View>
      </If>
      <If when={props.status?.repo} else={
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          {changeList()}
        </Scroll>
      }>
        <If when={props.graphCollapsed} else={
          <View
            style={{ flex: 1, minHeight: 0 }}
            onLayout={({ bounds }) => {
              const next = Math.round(bounds.size.height);
              if (next !== graphSpace()) graphSpace.set(next);
            }}
          >
            <ResizablePanelGroup
              axis="vertical"
              handleAccessibilityLabel="Resize git graph"
              handleStyle={{ height: GRAPH_HANDLE, backgroundColor: colors.border, cursor: "row-resize" }}
              renderHandle={() => (
                <View testID="git-graph-resize" style={{ height: GRAPH_HANDLE, alignSelf: "stretch", backgroundColor: colors.border, cursor: "row-resize" }} />
              )}
              style={{ flex: 1, minHeight: 0 }}
            >
              <ResizablePanel minSize={GRAPH_LIST_MIN}>
                <Scroll style={{ flex: 1, minHeight: 0 }}>
                  {changeList()}
                </Scroll>
              </ResizablePanel>
              <ResizablePanel
                size={graphShown() + layout.treeRowHeight}
                minSize={GRAPH_MIN + layout.treeRowHeight}
                maxSize={graphMax() + layout.treeRowHeight}
                fixed
                onResize={resizeGraph}
              >
                {graph(false, graphShown())}
              </ResizablePanel>
            </ResizablePanelGroup>
          </View>
        }>
          <View style={{ flex: 1, minHeight: 0 }}>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              {changeList()}
            </Scroll>
            {graph(true, props.graphHeight)}
          </View>
        </If>
      </If>
    </View>
  );
}
