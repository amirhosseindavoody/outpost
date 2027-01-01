import { Menu } from "nsh/desktop";
import { PanelHeader, Tick } from "./ui";
import { Scroll, Text, View, signal, type Signal } from "nsh";
import { Button, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { FileIcon } from "./fileIcons";
import { BranchTree } from "./git/BranchTree";
import type { BranchesState } from "./git/branches";
import { GitGraph } from "./GitGraph";
import type { GitGraphRow } from "./gitReview";
import { buildGitTree, sectionItems, tickedAtFirst, type GitEntry, type GitSection, type GitStatusSnapshot, type GitTreeNode } from "./gitTree";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { GRAPH_MAX, GRAPH_MIN, clampSize, readResizeSize } from "./panelSize";
import { colors, fontSize, gitStatusColor, layout, radius, space } from "./theme";
import { px } from "./uiScale";

const GRAPH_HANDLE = 5;
const GRAPH_LIST_MIN = 80;

export function SourceControl(props: {
  status: GitStatusSnapshot | null;
  /** The repository shown, when the workspace has several. */
  repository: string | null;
  onPickRepository: () => void;
  /** What is typed so far. It is kept outside, because the view starts again when it moves to the other sidebar. */
  message: Signal<string>;
  loading: boolean;
  selectedDiffPath: string | null;
  onRefresh: () => void | Promise<void>;
  onSelectDiff: (path: string) => void | Promise<void>;
  onStage: (path: string) => void | Promise<void>;
  onUnstage: (path: string) => void | Promise<void>;
  onRevert: (entry: GitEntry) => void | Promise<void>;
  onRemoveUntracked: (entry: GitEntry) => void | Promise<void>;
  onCommit: (message: string) => Promise<boolean>;
  /** Commits are made of ticked files instead of what is staged. */
  ticks: boolean;
  onTicks: (on: boolean) => void;
  onCommitPaths: (message: string, paths: string[]) => Promise<boolean>;
  onOpenChanges: (section: GitSection) => void;
  onPull: () => void | Promise<void>;
  onPush: () => void | Promise<void>;
  onShowHistory: () => void;
  branches: BranchesState;
  /** The branch the graph is of, or null for every branch. */
  graphBranch: string | null;
  onGraphBranch: (name: string | null) => void;
  onCompare: (sha: string) => void;
  onError: (failure: unknown) => void;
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
  const commitMessage = props.message;
  const collapsedDirs = signal(new Set<string>());
  const collapsedSections = signal(new Set<GitSection>());
  const graphSpace = signal(0);

  const stagedCount = () => props.status ? sectionItems(props.status.entries, "staged").length : 0;
  const changesCount = () => props.status ? sectionItems(props.status.entries, "changes").length : 0;
  /** Files ticked or unticked by hand; the rest follow `tickedAtFirst`. */
  const ticked = signal<Record<string, boolean>>({});
  const isTicked = (entry: GitEntry) => ticked()[entry.path] ?? tickedAtFirst(entry);
  const tickedPaths = () => (props.status?.entries ?? []).filter(isTicked).map((entry) => entry.path);
  const canCommit = () => Boolean(commitMessage().trim()) && !props.loading && (props.ticks ? tickedPaths().length : stagedCount()) > 0;
  const allNodes = () => props.status ? buildGitTree(props.status.entries, "all", collapsedDirs()) : [];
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
    if (graphSpace() < 1) return px(GRAPH_MAX);
    const room = graphSpace() - px(GRAPH_HANDLE) - px(GRAPH_LIST_MIN) - layout.treeRowHeight;
    return Math.max(px(GRAPH_MIN), Math.min(px(GRAPH_MAX), Math.round(room)));
  };
  const graphShown = () => clampSize(props.graphHeight, px(GRAPH_MIN), graphMax());

  function resizeGraph(event: unknown) {
    const size = readResizeSize(event);
    if (size === null) return;
    const next = clampSize(size - layout.treeRowHeight, px(GRAPH_MIN), graphMax());
    if (next !== props.graphHeight) props.onGraphResize(next);
  }

  function graph(collapsed: boolean, height: number) {
    return (
      <GitGraph
        rows={props.graphRows}
        hasMore={props.graphHasMore}
        loading={props.graphLoading}
        branch={props.graphBranch}
        onAllBranches={() => props.onGraphBranch(null)}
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

  function openMore() {
    const off = !props.status?.repo || props.loading;
    void Menu.popup([
      { label: t("sc.pull"), disabled: off, onSelect: () => { void props.onPull(); } },
      { label: t("sc.push"), disabled: off, onSelect: () => { void props.onPush(); } },
      { type: "separator" },
      { label: t("sc.openChanges"), disabled: off || !props.status?.entries.length, onSelect: () => props.onOpenChanges("all") },
      { label: t("sc.ticks"), checked: props.ticks, onSelect: () => props.onTicks(!props.ticks) },
      { type: "separator" },
      { label: t("sc.showHistory"), disabled: off, onSelect: props.onShowHistory },
    ]);
  }

  async function submitCommit() {
    const message = commitMessage().trim();
    if (!canCommit()) return;
    if (!await (props.ticks ? props.onCommitPaths(message, tickedPaths()) : props.onCommit(message))) return;
    commitMessage.set("");
    ticked.set({});
  }

  function renderNode(section: GitSection, node: () => GitTreeNode) {
    return (
      <If when={node().kind === "dir"} else={(() => {
        const fileNode = () => node() as Extract<GitTreeNode, { kind: "file" }>;
        const renamedFrom = () => fileNode().entry.original_path;
        const rowColor = () => gitStatusColor(fileNode().status, section === "staged");
        return (
          <View class="group" testID={"sc-item-" + fileNode().id} style={{
            flexDirection: "row", alignItems: "center", gap: space.tight, minHeight: layout.treeRowHeight,
            paddingLeft: space.cozy + fileNode().depth * space.section, paddingRight: space.tight, borderRadius: radius.base,
            backgroundColor: props.selectedDiffPath === fileNode().path ? colors.selected : "transparent",
          }}>
            <If when={section === "all"}>
              <Tick testID={"sc-tick-" + fileNode().path} label={t("sc.include", { path: fileNode().path })}
                checked={isTicked(fileNode().entry)} disabled={props.loading}
                onChange={(checked) => ticked.set({ ...ticked(), [fileNode().path]: checked })} />
            </If>
            <Button testID={"sc-open-" + fileNode().id} disabled={props.loading}
              onPress={() => props.onSelectDiff(fileNode().path)}
              style={{ flex: 1, minWidth: 0, minHeight: layout.treeRowHeight, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.snug, borderRadius: radius.base }}
              hoverStyle={{ backgroundColor: colors.accent }}>
              <FileIcon name={fileNode().name} kind="file" size={layout.iconXs + 2} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text class="truncate" style={{ color: rowColor(), fontSize: fontSize.sm }}>{fileNode().name}</Text>
                <If when={section !== "changes" && renamedFrom()}>
                  <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>← {renamedFrom()}</Text>
                </If>
              </View>
            </Button>
            <If when={section === "staged"} else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <If when={section === "changes"}>
                  <IconButton onRowHover testID={"sc-stage-" + fileNode().path} icon="plus" label={"Stage " + fileNode().path} tooltip={t("sc.stage")}
                    disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                    onPress={() => props.onStage(fileNode().path)} />
                </If>
                <IconButton onRowHover testID={"sc-revert-" + fileNode().path} icon={fileNode().untracked ? "trash-2" : "rotate-ccw"}
                  label={(fileNode().untracked ? "Delete untracked " : "Revert ") + fileNode().path}
                  tooltip={fileNode().untracked ? "Delete untracked file" : "Discard changes"}
                  disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => fileNode().untracked ? props.onRemoveUntracked(fileNode().entry) : props.onRevert(fileNode().entry)} />
              </View>
            }>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <IconButton onRowHover testID={"sc-unstage-" + fileNode().path} icon="minus" label={"Unstage " + fileNode().path} tooltip={t("sc.unstage")}
                  disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => props.onUnstage(fileNode().path)} />
                <IconButton onRowHover testID={"sc-revert-staged-" + fileNode().path} icon="rotate-ccw" label={"Revert " + fileNode().path} tooltip={t("sc.discard")}
                  disabled={props.loading} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => props.onRevert(fileNode().entry)} />
              </View>
            </If>
            <Text style={{ width: px(14), textAlign: "center", color: rowColor(), fontSize: fontSize.label, fontWeight: 600 }}>
              {fileNode().untracked ? "U" : fileNode().status}
            </Text>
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
              <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>{dirNode().name}</Text>
              <Text testID={"sc-count-" + dirNode().id} style={{ color: colors.muted, fontSize: fontSize.label }}>{dirNode().count}</Text>
            </Button>
          );
        })()}
      </If>
    );
  }

  /** A section's title: a press folds it, and its button shows its files in one tab. */
  function sectionHeader(section: GitSection, title: string, count: () => number) {
    return (
      <Button class="group" testID={"sc-section-" + section} onPress={() => toggleSection(section)}
        style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingLeft: space.cozy, paddingRight: space.tight, borderRadius: radius.base }}
        hoverStyle={{ backgroundColor: colors.accent }}>
        <Icon name={collapsedSections().has(section) ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
        <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{title}</Text>
        <IconButton onRowHover testID={"sc-open-changes-" + section} icon="file-diff" label={t("sc.openChanges")} disabled={props.loading}
          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onOpenChanges(section)} />
        <Text style={{ minWidth: px(14), textAlign: "center", color: colors.subtle, fontSize: fontSize.label }}>{count()}</Text>
      </Button>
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
        <If when={props.ticks && props.status?.entries.length}>
          {sectionHeader("all", t("sc.changes"), () => props.status?.entries.length ?? 0)}
          <If when={!collapsedSections().has("all")}>
            <Each of={allNodes()} key={(node) => node.id}>
              {(node) => renderNode("all", node)}
            </Each>
          </If>
        </If>
        <If when={!props.ticks && stagedCount() > 0}>
          {sectionHeader("staged", t("sc.staged"), stagedCount)}
          <If when={!collapsedSections().has("staged")}>
            <Each of={stagedNodes()} key={(node) => node.id}>
              {(node) => renderNode("staged", node)}
            </Each>
          </If>
        </If>
        <If when={!props.ticks && changesCount() > 0}>
          {sectionHeader("changes", t("sc.changes"), changesCount)}
          <If when={!collapsedSections().has("changes")}>
            <Each of={changeNodes()} key={(node) => node.id}>
              {(node) => renderNode("changes", node)}
            </Each>
          </If>
        </If>
        <If when={props.status?.repo}>
          <BranchTree branches={props.branches} selected={props.graphBranch} disabled={props.loading}
            onSelect={props.onGraphBranch} onCompare={props.onCompare} onError={props.onError} />
        </If>
      </View>
    );
  }

  return (
    <View testID="source-control-panel" style={{ flex: 1, minHeight: 0 }}>
      <PanelHeader view="git" title={t("activity.sourceControl")}>
        <IconButton testID="sc-refresh" icon="refresh-cw" label={t("ui.refresh")} disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onRefresh} />
        <IconButton testID="sc-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={openMore} />
      </PanelHeader>
      <If when={props.repository}>
        <Button testID="sc-repository" accessibilityLabel={t("repositories.pick")} hasPopup onPress={props.onPickRepository}
          hoverStyle={{ backgroundColor: colors.accent }}
          style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, marginHorizontal: space.cozy, marginBottom: space.snug, paddingHorizontal: space.cozy, borderRadius: radius.base }}>
          <Icon name="folder-open" size={layout.iconXs} color={colors.muted} />
          <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm }}>{props.repository!}</Text>
          <Icon name="chevron-down" size={layout.iconXs} color={colors.muted} />
        </Button>
      </If>
      <If when={props.status?.repo || !props.status}>
        <View style={{ paddingHorizontal: space.base, paddingBottom: space.cozy, gap: space.cozy }}>
          <If when={props.status?.repo}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
              <Input testID="sc-commit-message" value={commitMessage()} placeholder={props.status?.branch ? t("sc.messageOn", { branch: props.status.branch }) : t("sc.message")} autoCorrect={false}
                onChange={({ value }) => commitMessage.set(value)} onSubmit={() => { void submitCommit(); }}
                style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.cozy, paddingVertical: space.snug, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
              <IconButton
                testID="sc-commit"
                icon="check"
                label="Commit"
                tooltip={props.ticks ? t("sc.commitTicked", { count: tickedPaths().length }) : "Commit staged changes"}
                disabled={!canCommit()}
                color={canCommit() ? colors.foreground : colors.subtle}
                size={layout.controlSm}
                iconSize={layout.iconSm}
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
              handleStyle={{ height: px(GRAPH_HANDLE), cursor: "row-resize" }}
              renderHandle={() => (
                <View testID="git-graph-resize" style={{ height: px(GRAPH_HANDLE), alignSelf: "stretch", borderTopWidth: 1, borderColor: colors.border, cursor: "row-resize" }} />
              )}
              style={{ flex: 1, minHeight: 0 }}
            >
              <ResizablePanel minSize={px(GRAPH_LIST_MIN)}>
                <Scroll style={{ flex: 1, minHeight: 0 }}>
                  {changeList()}
                </Scroll>
              </ResizablePanel>
              <ResizablePanel
                size={graphShown() + layout.treeRowHeight}
                minSize={px(GRAPH_MIN) + layout.treeRowHeight}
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
