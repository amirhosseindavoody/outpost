import { Clipboard, List, Scroll, Text, View, computed, effect, keymap, openUrl, signal } from "nsh";
import { Button, DiffView, Input, Popover, TextView } from "nsh/base";
import type { JSX } from "nsh";
import { parseHoverMarkdown } from "./hoverMarkdown";
import { resolveMarkdownTarget } from "./MarkdownPreview";
import { Icon, IconButton, type IconName } from "./Icon";
import { rtlLabel, t } from "./i18n";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import { Appear, popoverStyle } from "./ui";
import {
  agentAcceptsModel,
  agentModelChoices,
  agentTurnBusy,
  forkPointKey,
  isAgentTrustError,
  itemSeq,
  itemsAfter,
  lastUserMessage,
  permissionDenies,
  presentAgentDiff,
  relativeAge,
  sessionTitleText,
  workspaceFolderLabel,
  type AgentStatus,
  type AgentToolKind,
  type AgentToolStatus,
  type ConfiguredAgent,
  type TranscriptItem,
} from "./agentTranscript";
import { agentForkAvailable, allWorkspaceAgentsAvailable, type AgentScope, type AgentView, type StructuredAgents } from "./structuredAgents";
import { agentArtifacts, changedFiles, sessionTree, workspaceGroups, type AgentArtifact, type ChangedFile, type ChangeStatus, type TreeRow } from "./agentWork";

const STATUS_COLOR: Record<AgentStatus, string> = {
  starting: colors.info,
  resuming: colors.info,
  running: colors.success,
  waiting_approval: colors.warning,
  idle: colors.muted,
  done: colors.subtle,
  error: colors.destructive,
  canceled: colors.muted,
};

const TOOL_ICON: Record<AgentToolKind, IconName> = {
  read: "eye",
  edit: "file-pen",
  delete: "trash-2",
  move: "arrow-left-right",
  search: "search",
  execute: "terminal",
  think: "sparkles",
  fetch: "download",
  other: "command",
};

export function agentStatusLabel(status: AgentStatus): string {
  switch (status) {
    case "starting": return t("agent.status.starting");
    case "resuming": return t("agent.status.resuming");
    case "running": return t("agent.status.running");
    case "waiting_approval": return t("agent.status.waiting");
    case "idle": return t("agent.status.idle");
    case "done": return t("agent.status.done");
    case "error": return t("agent.status.error");
    case "canceled": return t("agent.status.canceled");
  }
}

function namedStatus(group: "agent.toolStatus" | "agent.planStatus", status: string): string {
  const normalized = status === "canceled" ? "cancelled" : status;
  const key = `${group}.${normalized}`;
  const label = t(key);
  return label === key ? status : label;
}

function ageLabel(updatedMs: number, nowMs: number): string {
  const age = relativeAge(updatedMs, nowMs);
  if (age.unit === "now") return t("agent.time.now");
  return t(`agent.time.${age.unit}`, { count: age.count });
}

export function sessionTitle(view: AgentView): string {
  return sessionTitleText(view.info.title, view.transcript.items) || t("agent.untitled");
}

const headerButton = {
  paddingHorizontal: space.cozy,
  height: layout.controlXs,
  borderRadius: radius.base,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

export function AgentSidebar(props: {
  store: StructuredAgents;
  root: string;
  connected: boolean;
  onSettings: () => void;
  onShowChat: () => void;
  /** Keeps the list's scope; without it the switch only changes the store. */
  onScope?: (scope: AgentScope) => void;
  /** Switches the window to `root` and opens session `id` there. */
  onOpenInWorkspace?: (root: string, id: string) => void;
  /** Opens session `id`'s context menu (Open to the Side) at `at`. */
  onSessionMenu?: (id: string, at?: { x: number; y: number }) => void;
  terminal: JSX.Element;
}) {
  const mode = signal<"sessions" | "terminal">("sessions");
  function openNew() {
    mode.set("sessions");
    props.onShowChat();
    props.store.openNew();
  }
  // Forks sit under the session they came from. Side questions show inside
  // their session, not as rows of their own.
  const folded = signal<ReadonlySet<string>>(new Set());
  const current = () => Object.values(props.store.views());
  const tree = () => sessionTree(current(), folded());
  const showAll = () => props.store.scope() === "all";
  // In "All workspaces" each workspace on the host is a group with its own
  // tree; the open workspace comes first.
  const groups = () => workspaceGroups(props.root, current(), props.store.others(), folded());
  const sessionCount = () => showAll()
    ? groups().reduce((total, group) => total + group.count, 0)
    : current().filter((view) => !view.info.side_of).length;
  const hasRows = () => sessionCount() > 0;
  function toggleFold(id: string) {
    const next = new Set(folded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    folded.set(next);
  }
  function setScope(scope: AgentScope) {
    if (props.onScope) props.onScope(scope);
    else props.store.setScope(scope);
  }
  // A session opened from elsewhere (a path, Artifacts) shows in the list:
  // the sessions above it unfold.
  effect(() => {
    const id = props.store.selectedId();
    if (!id || props.store.screen() !== "session") return;
    const above = props.store.ancestors(id).map((view) => view.info.id);
    const current = folded();
    if (!above.some((ancestor) => current.has(ancestor))) return;
    folded.set(new Set([...current].filter((ancestor) => !above.includes(ancestor))));
  });

  const ownRow = (treeRow: () => TreeRow<AgentView>) => (
    <SessionRow
      row={treeRow()}
      root={props.root}
      now={props.store.now()}
      selected={props.store.screen() === "session" && props.store.selectedId() === treeRow().view.info.id}
      busy={props.store.busy()}
      onOpen={() => { props.onShowChat(); props.store.openSession(treeRow().view.info.id); }}
      onMenu={props.onSessionMenu ? (at) => props.onSessionMenu?.(treeRow().view.info.id, at) : undefined}
      onFold={() => toggleFold(treeRow().view.info.id)}
      onDelete={() => { void props.store.close(treeRow().view.info.id); }}
    />
  );

  return (
    <View testID="agent-manager" style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        height: layout.sidebarHeaderHeight,
        paddingHorizontal: space.section,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, ...rtlLabel }}>{t("panel.agents")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
          <IconButton
            testID="agent-new-session"
            icon="plus"
            label={t("agent.new")}
            disabled={!props.connected || props.store.busy()}
            size={layout.controlXs}
            iconSize={layout.iconSm}
            onPress={openNew}
          />
          <IconButton
            testID="agent-refresh"
            icon="refresh-cw"
            label={t("agent.refresh")}
            disabled={!props.connected}
            size={layout.controlXs}
            iconSize={layout.iconSm}
            onPress={() => { void props.store.refresh(); }}
          />
          <IconButton
            testID="agent-settings"
            icon="sliders-horizontal"
            label={t("agent.settings")}
            size={layout.controlXs}
            iconSize={layout.iconSm}
            onPress={props.onSettings}
          />
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: space.tight, paddingHorizontal: space.cozy, paddingVertical: space.tight, borderBottomWidth: 1, borderColor: colors.border }}>
        <Button
          testID="agent-mode-sessions"
          selected={mode() === "sessions"}
          onPress={() => mode.set("sessions")}
          hoverStyle={{ backgroundColor: colors.accent }}
          style={{ ...headerButton, backgroundColor: mode() === "sessions" ? colors.selected : "transparent" }}
        >
          <Text style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 600 }}>{t("agent.sessions")}</Text>
        </Button>
        <Button
          testID="agent-mode-terminal"
          selected={mode() === "terminal"}
          onPress={() => mode.set("terminal")}
          hoverStyle={{ backgroundColor: colors.accent }}
          style={{ ...headerButton, backgroundColor: mode() === "terminal" ? colors.selected : "transparent" }}
        >
          <Text style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 600 }}>{t("agent.terminal")}</Text>
        </Button>
      </View>
      <If when={mode() === "sessions" && allWorkspaceAgentsAvailable()}>
        <View testID="agent-scope" accessibilityLabel={t("agent.scope.label")} style={{
          flexDirection: "row",
          gap: 2,
          marginHorizontal: space.cozy,
          marginTop: space.cozy,
          padding: 2,
          borderRadius: radius.base,
          backgroundColor: colors.elevated,
          borderWidth: 1,
          borderColor: colors.border,
        }}>
          <Button
            testID="agent-scope-workspace"
            selected={!showAll()}
            onPress={() => setScope("workspace")}
            hoverStyle={{ backgroundColor: showAll() ? colors.accent : colors.selected }}
            style={{ ...headerButton, flex: 1, backgroundColor: showAll() ? "transparent" : colors.selected }}
          >
            <Text class="truncate" style={{ color: showAll() ? colors.muted : colors.foreground, fontSize: fontSize.label, fontWeight: 600 }}>{t("agent.scope.workspace")}</Text>
          </Button>
          <Button
            testID="agent-scope-all"
            selected={showAll()}
            onPress={() => setScope("all")}
            hoverStyle={{ backgroundColor: showAll() ? colors.selected : colors.accent }}
            style={{ ...headerButton, flex: 1, backgroundColor: showAll() ? colors.selected : "transparent" }}
          >
            <Text class="truncate" style={{ color: showAll() ? colors.foreground : colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{t("agent.scope.all")}</Text>
          </Button>
        </View>
      </If>
      <If when={mode() === "terminal"} else={
        <If when={hasRows()} else={
          <View testID="agent-live-empty" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space.page, gap: space.comfy }}>
            <View style={{
              width: 40, height: 40, borderRadius: radius.lg, backgroundColor: colors.elevated,
              borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center",
            }}>
              <Icon name="bot" size={layout.activityIcon} color={colors.muted} />
            </View>
            <View style={{ alignItems: "center", gap: space.tight }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>{t("agent.emptyTitle")}</Text>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, textAlign: "center" }}>{showAll() ? t("agent.emptyBodyAll") : t("agent.emptyBody")}</Text>
            </View>
            <If when={props.store.picker().length > 0} else={
              <Button testID="agent-empty-settings" onPress={props.onSettings} style={emptyAction}>
                <Icon name="sliders-horizontal" size={layout.iconXs} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.configure")}</Text>
              </Button>
            }>
              <Button testID="agent-empty-new" disabled={!props.connected} onPress={openNew} style={emptyAction}>
                <Icon name="plus" size={layout.iconXs} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.new")}</Text>
              </Button>
            </If>
          </View>
        }>
          <Scroll testID="agent-live-list" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ padding: space.cozy }}>
              <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.cozy, paddingVertical: space.tight }}>
                {t("agent.sessionCount", { count: sessionCount() })}
              </Text>
              <If when={showAll()} else={
                <Each of={tree()} key={(row) => row.view.info.id}>
                  {(treeRow) => ownRow(treeRow)}
                </Each>
              }>
                <Each of={groups()} key={(group) => group.root}>
                  {(group) => (
                    <View testID={"agent-workspace-" + group().name} style={{ marginBottom: space.cozy }}>
                      <View testID={"agent-workspace-header-" + group().name} style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: space.snug,
                        paddingHorizontal: space.cozy,
                        paddingTop: space.cozy,
                        paddingBottom: space.tight,
                      }}>
                        <Icon name="folder-open" size={layout.iconXs} color={group().current ? colors.foreground : colors.muted} />
                        <Text class="truncate" style={{ color: group().current ? colors.foreground : colors.muted, fontSize: fontSize.label, fontWeight: 600, flexShrink: 1 }}>{group().name}</Text>
                        <If when={group().current}>
                          <View testID="agent-workspace-current" style={{ paddingHorizontal: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
                            <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>{t("agent.workspaceCurrent")}</Text>
                          </View>
                        </If>
                        <View style={{ flex: 1 }} />
                        <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{t("agent.workspaceSessions", { count: group().count })}</Text>
                      </View>
                      <Each of={group().rows} key={(row) => row.view.info.id}>
                        {(treeRow) => group().current ? ownRow(treeRow) : (
                          <SessionRow
                            row={treeRow()}
                            root={group().root}
                            now={props.store.now()}
                            selected={false}
                            busy={props.store.busy()}
                            elsewhere={t("agent.openInWorkspace", { name: group().name })}
                            onOpen={() => props.onOpenInWorkspace?.(group().root, treeRow().view.info.id)}
                            onFold={() => toggleFold(treeRow().view.info.id)}
                          />
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </If>
            </View>
          </Scroll>
        </If>
      }>
        <View style={{ flex: 1, minHeight: 0 }}>{props.terminal}</View>
      </If>
    </View>
  );
}

/**
 * One session in the list. A session of another workspace (`elsewhere`, its
 * tooltip) has no delete button: the window switches there to open it.
 */
function SessionRow(props: {
  row: TreeRow<AgentView>;
  root: string;
  now: number;
  selected: boolean;
  busy: boolean;
  elsewhere?: string;
  onOpen: () => void;
  onMenu?: (at?: { x: number; y: number }) => void;
  onFold: () => void;
  onDelete?: () => void;
}) {
  const info = () => props.row.view.info;
  const waiting = () => info().status === "waiting_approval";
  return (
    <View testID={"agent-tree-row-" + info().id} style={{
      flexDirection: "row",
      alignItems: "center",
      paddingRight: space.tight,
      borderRadius: radius.base,
      backgroundColor: waiting() ? colors.warningBg : props.selected ? colors.selected : "transparent",
    }}>
      <TreeGuides depth={props.row.depth} lines={props.row.lines} last={props.row.last} />
      <View style={{ width: TREE_STEP, alignSelf: "stretch", alignItems: "center", justifyContent: "center" }}>
        <If when={props.row.forks > 0} else={
          <If when={props.row.depth > 0}>
            <View style={{ alignSelf: "flex-start", width: TREE_STEP / 2, height: 1, backgroundColor: TREE_LINE }} />
          </If>
        }>
          <View style={{ flex: 1 }} />
          <IconButton
            testID={"agent-fold-" + info().id}
            icon={props.row.folded ? "chevron-right" : "chevron-down"}
            label={props.row.folded ? t("agent.unfold", { count: props.row.forks }) : t("agent.fold")}
            tooltip={props.row.folded ? t("agent.unfold", { count: props.row.forks }) : t("agent.fold")}
            size={TREE_STEP}
            iconSize={layout.iconXs}
            onPress={props.onFold}
          />
          <View style={{ flex: 1, width: 1, backgroundColor: props.row.folded ? "transparent" : TREE_LINE }} />
        </If>
      </View>
      <Button
        testID={"agent-row-" + info().id}
        selected={props.selected}
        accessibilityLabel={props.elsewhere}
        onPress={props.onOpen}
        onContextMenu={(event) => props.onMenu?.(event.pagePosition)}
        hoverStyle={{ backgroundColor: props.selected ? colors.selected : colors.accent }}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.base, paddingLeft: space.snug, paddingRight: space.base, paddingVertical: space.cozy, borderRadius: radius.base }}
      >
        <View testID={"agent-live-status-" + info().id} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: STATUS_COLOR[info().status] }} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, minWidth: 0 }}>
            <If when={info().forked_from}>
              <Icon testID={"agent-row-fork-" + info().id} name="git-fork" size={layout.iconXs} color={colors.muted} />
            </If>
            <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: props.selected ? 600 : 500, flex: 1 }}>{sessionTitle(props.row.view)}</Text>
            <If when={props.row.folded}>
              <Text testID={"agent-folded-count-" + info().id} style={{ color: colors.muted, fontSize: fontSize.label }}>+{props.row.forks}</Text>
            </If>
          </View>
          <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>
            {agentStatusLabel(info().status)} · {info().agent} · {workspaceFolderLabel(info().cwd, props.root)} · {ageLabel(info().updated_ms, props.now)}
          </Text>
        </View>
      </Button>
      <If when={props.onDelete} else={
        <IconButton
          testID={"agent-open-elsewhere-" + info().id}
          icon="arrow-left-right"
          label={props.elsewhere ?? ""}
          tooltip={props.elsewhere}
          size={layout.controlXs}
          iconSize={layout.iconXs}
          onPress={props.onOpen}
        />
      }>
        <IconButton
          testID={"agent-delete-" + info().id}
          icon="x"
          label={t("agent.delete")}
          disabled={props.busy}
          size={layout.controlXs}
          iconSize={layout.iconXs}
          onPress={() => props.onDelete?.()}
        />
      </If>
    </View>
  );
}

const TREE_STEP = 16;
const TREE_LINE = colors.subtle;
const TREE_CORNER = 6;

/**
 * The guide lines of a file tree, one column per level above the row: a line
 * passes through where an ancestor has more forks below, and the row's own
 * column has an elbow with a rounded corner to the row. Below the elbow the
 * line goes on to the next fork, and stops on a parent's last fork.
 */
function TreeGuides(props: { depth: number; lines: boolean[]; last: boolean }) {
  const levels = () => Array.from({ length: props.depth }, (_, level) => level);
  return (
    <If when={props.depth > 0}>
      <View style={{ flexDirection: "row", alignSelf: "stretch" }}>
        <Each of={levels()} key={(level) => String(level)}>
          {(level) => {
            const own = () => level() === props.depth - 1;
            const top = () => own() || props.lines[level()] === true;
            const bottom = () => own() ? !props.last : props.lines[level()] === true;
            const line = (shown: boolean) => ({ marginLeft: TREE_STEP / 2, width: 1, flex: 1, backgroundColor: shown ? TREE_LINE : "transparent" });
            return (
              <View testID={"agent-tree-guide-" + level()} style={{ width: TREE_STEP, alignSelf: "stretch" }}>
                <If when={own()} else={<View style={line(top())} />}>
                  {/* The elbow to the row bends on a rounded corner. */}
                  <View testID={"agent-tree-elbow-" + level()} style={{
                    flex: 1,
                    marginLeft: TREE_STEP / 2,
                    borderLeftWidth: 1,
                    borderBottomWidth: 1,
                    borderColor: TREE_LINE,
                    borderBottomLeftRadius: TREE_CORNER,
                  }} />
                </If>
                <View style={line(bottom())} />
              </View>
            );
          }}
        </Each>
      </View>
    </If>
  );
}

const emptyAction = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  paddingHorizontal: space.section,
  height: layout.controlMd,
  borderRadius: radius.base,
  backgroundColor: colors.accent,
  borderWidth: 1,
  borderColor: colors.border,
};

export function AgentChat(props: {
  store: StructuredAgents;
  root: string;
  connected: boolean;
  onOpenTerminal: (agentName: string) => void;
  onOpenFile: (path: string) => void;
  onSettings: () => void;
  onTrustWorkspace?: () => void;
  /** Shows this session whatever the store has selected: a session's own block in the dock. */
  sessionId?: string;
  /** What the transcript's back button does; the store's list by default. */
  onBack?: () => void;
}) {
  return (
    <View testID={props.sessionId ? "agent-chat-" + props.sessionId : "agent-chat"} style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <If when={!props.sessionId && props.store.screen() === "new"} else={
        <If when={props.sessionId || (props.store.screen() === "session" && props.store.selectedId())}>
          {() => {
            const id = () => props.sessionId ?? props.store.selectedId() ?? "";
            const view = () => props.store.views()[id()];
            return (
              <If when={view()}>
                {() => (
                  <AgentTranscript
                    store={props.store}
                    view={() => view()!}
                    root={props.root}
                    connected={props.connected}
                    onOpenTerminal={props.onOpenTerminal}
                    onOpenFile={props.onOpenFile}
                    onTrustWorkspace={props.onTrustWorkspace}
                    onBack={props.onBack}
                  />
                )}
              </If>
            );
          }}
        </If>
      }>
        <AgentComposer store={props.store} root={props.root} connected={props.connected} onSettings={props.onSettings} />
      </If>
    </View>
  );
}

function AgentComposer(props: {
  store: StructuredAgents;
  root: string;
  connected: boolean;
  onSettings: () => void;
}) {
  const agentName = signal("");
  const model = signal("");
  const folder = signal("");
  const prompt = signal("");
  const agentMenu = signal(false);
  const modelOpen = signal(false);
  const modelHighlight = signal(0);
  const modelArmed = signal(false);

  effect(() => {
    const list = props.store.picker();
    if (!agentName() || !list.some((agent) => agent.name === agentName())) agentName.set(list[0]?.name ?? "");
  });

  const chosen = () => props.store.picker().find((agent) => agent.name === agentName()) ?? null;
  const models = () => {
    const agent = chosen();
    return agent ? agentModelChoices(agent, Object.values(props.store.views()).map((view) => view.info)) : [];
  };

  effect(() => {
    const list = models();
    if (list.length === 0) return;
    if (model() && !list.includes(model())) model.set(list[0] ?? "");
    else if (!model() && list.length === 1) model.set(list[0] ?? "");
  });

  const canStart = () => Boolean(chosen()) && prompt().trim().length > 0 && props.connected && !props.store.busy();

  function chooseModel(name: string) {
    model.set(name);
    modelOpen.set(false);
  }

  function moveModelHighlight(delta: number) {
    const list = models();
    if (list.length === 0) return;
    if (!modelOpen()) {
      modelHighlight.set(delta < 0 ? list.length - 1 : 0);
      modelOpen.set(true);
      return;
    }
    modelHighlight.set((modelHighlight() + delta + list.length) % list.length);
  }

  effect(() => {
    if (!modelArmed()) return;
    return keymap.bind({
      down: () => moveModelHighlight(1),
      up: () => moveModelHighlight(-1),
      enter: () => {
        if (!modelOpen()) return;
        const name = models()[modelHighlight()];
        if (name) chooseModel(name);
      },
      escape: () => modelOpen.set(false),
    }, { when: "notEditing", overFocused: true });
  });

  async function start() {
    const agent = chosen();
    if (!agent || !canStart()) return;
    const ok = await props.store.start({
      agent: agent.name,
      model: model().trim() || undefined,
      cwd: folder().trim() || undefined,
      prompt: prompt().trim(),
      backend: agent.backend,
    });
    if (ok) prompt.set("");
  }

  return (
    <View testID="agent-new-form" style={{ flex: 1, minHeight: 0 }}>
      <View style={chatHeader}>
        <IconButton testID="agent-form-back" icon="chevron-left" label={t("agent.back")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.store.closeView()} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600, flex: 1 }}>{t("agent.new")}</Text>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.group, gap: space.section, maxWidth: 720 }}>
        <If when={props.store.picker().length > 0} else={
          <View style={{ gap: space.comfy }}>
            <Text testID="agent-no-agents" style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("agent.form.noAgents")}</Text>
            <Button testID="agent-form-settings" onPress={props.onSettings} style={emptyAction}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{t("agent.configure")}</Text>
            </Button>
          </View>
        }>
          <Field label={t("agent.form.agent")}>
            <Popover
              open={agentMenu()}
              onOpenChange={({ open }) => agentMenu.set(open)}
              placement="bottom"
              align="start"
              offset={4}
              popupStyle={popoverStyle({ padding: space.tight, gap: 0, width: 280 })}
              trigger={
                <Button testID="agent-pick-agent" style={fieldButton}>
                  <Icon name="bot" size={layout.iconXs} color={colors.primary} />
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{chosen()?.name || t("agent.form.agent")}</Text>
                  <Icon name="chevron-down" size={layout.iconXs} color={colors.muted} />
                </Button>
              }
            >
              <Appear>
              <Each of={props.store.picker()} key={(agent) => agent.name}>
                {(agent) => (
                  <Button
                    testID={"agent-choice-" + agent().name}
                    onPress={() => { agentName.set(agent().name); model.set(""); agentMenu.set(false); }}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, borderRadius: radius.base }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{agent().name}</Text>
                  </Button>
                )}
              </Each>
              </Appear>
            </Popover>
          </Field>
          <If when={chosen()?.syntheticMock}>
            <Text testID="agent-mock-hint" style={{ color: colors.warning, fontSize: fontSize.sm }}>{t("agent.form.mockHint")}</Text>
          </If>
          <If when={chosen() ? agentAcceptsModel(chosen()!) : false}>
            <Field label={t("agent.form.model")}>
              <If when={models().length > 0} else={
                <Input
                  testID="agent-model"
                  value={model()}
                  placeholder={t("agent.form.modelPlaceholder")}
                  autoCorrect={false}
                  onChange={({ value }) => model.set(value)}
                  style={fieldInput}
                />
              }>
                <View style={{ gap: space.tight }}>
                  <View
                    testID="agent-pick-model"
                    focusable
                    accessibilityLabel={t("agent.form.model")}
                    onPress={() => {
                      modelArmed.set(true);
                      if (!modelOpen()) {
                        const index = Math.max(0, models().indexOf(model()));
                        modelHighlight.set(model() ? index : 0);
                      }
                      modelOpen.set(!modelOpen());
                    }}
                    onFocus={() => modelArmed.set(true)}
                    style={{ ...fieldButton, pointerEvents: "box-only" }}
                  >
                    <Text style={{ color: model() ? colors.foreground : colors.muted, fontSize: fontSize.sm, flex: 1 }}>{model() || t("agent.form.modelPlaceholder")}</Text>
                    <Icon name="chevron-down" size={layout.iconXs} color={colors.muted} />
                  </View>
                  <If when={modelOpen()}>
                    <View testID="agent-model-menu" style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.elevated, padding: space.tight, gap: space.tight }}>
                      <Each of={models()} key={(item) => item}>
                        {(item) => (
                          <Button
                            testID={"agent-model-" + item()}
                            onPress={() => chooseModel(item())}
                            style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, borderRadius: radius.base, backgroundColor: models()[modelHighlight()] === item() ? colors.selected : "transparent" }}
                          >
                            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{item()}</Text>
                          </Button>
                        )}
                      </Each>
                      <Button testID="agent-model-default" onPress={() => chooseModel("")} style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, borderRadius: radius.base }}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("agent.form.modelPlaceholder")}</Text>
                      </Button>
                    </View>
                  </If>
                </View>
              </If>
            </Field>
          </If>
          <Field label={t("agent.form.folder")}>
            <Input
              testID="agent-folder"
              value={folder()}
              placeholder={props.root || t("agent.form.folderPlaceholder")}
              autoCorrect={false}
              onChange={({ value }) => folder.set(value)}
              style={fieldInput}
            />
          </Field>
          <Field label={t("agent.form.prompt")}>
            <Input
              testID="agent-prompt"
              multiline
              value={prompt()}
              placeholder={t("agent.form.promptPlaceholder")}
              autoCorrect={false}
              submitBehavior="newline"
              onChange={({ value }) => prompt.set(value)}
              style={{ ...fieldInput, minHeight: 96 }}
            />
          </Field>
          <Button testID="agent-start" disabled={!canStart()} onPress={() => { void start(); }} style={{ ...emptyAction, alignSelf: "flex-start", backgroundColor: colors.primary, opacity: canStart() ? 1 : 0.55 }}>
            <Icon name="sparkles" size={layout.iconXs} color={colors.background} />
            <Text style={{ color: colors.background, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.form.start")}</Text>
          </Button>
        </If>
      </Scroll>
    </View>
  );
}

function Field(props: { label: string; children: JSX.Element }) {
  return (
    <View style={{ gap: space.tight }}>
      <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{props.label}</Text>
      {props.children}
    </View>
  );
}

function AgentTranscript(props: {
  store: StructuredAgents;
  view: () => AgentView;
  root: string;
  connected: boolean;
  onOpenTerminal: (agentName: string) => void;
  onOpenFile: (path: string) => void;
  onTrustWorkspace?: () => void;
  onBack?: () => void;
}) {
  const openRows = signal<Record<string, boolean>>({});
  const tab = signal<"chat" | "changes" | "artifacts">("chat");
  const aside = signal(false);
  const info = () => props.view().info;
  const items = () => props.view().transcript.items;
  const draft = () => props.store.drafts()[info().id] ?? "";
  const setDraft = (text: string) => props.store.setDraft(info().id, text);
  const busy = () => agentTurnBusy(info().status) || props.store.busy();
  const files = computed(() => changedFiles(items(), props.root));
  const artifacts = computed(() => agentArtifacts(items(), props.root));
  const forkPoint = computed(() => forkPointKey(items(), info().copied_seq));
  const sideId = signal<string | null>(null);
  const sides = () => props.store.sideViews(info().id);
  const side = () => sides().find((view) => view.info.id === sideId());
  const forks = () => props.store.forksOf(info().id);
  const path = () => props.store.ancestors(info().id);
  const source = () => {
    const from = info().forked_from;
    return from ? props.store.views()[from] : undefined;
  };
  const canFork = () => agentForkAvailable() && props.connected && !props.store.busy();
  // Another session opens on its conversation, with the side question off.
  let shownId = "";
  effect(() => {
    const id = info().id;
    if (id === shownId) return;
    shownId = id;
    tab.set("chat");
    aside.set(false);
    sideId.set(null);
  });
  const bannerError = () => {
    const message = info().error ?? "";
    if (!message) return "";
    const shown = props.view().transcript.items.some((item) => item.kind === "error");
    return shown ? "" : message;
  };
  const composerLocked = () => aside() ? props.store.busy() : busy();
  const canSend = () => draft().trim().length > 0 && props.connected && !composerLocked();
  const expanded = (key: string, fallback: boolean) => {
    const stored = openRows()[key];
    return stored === undefined ? fallback : stored;
  };
  const toggleExpanded = (key: string, fallback: boolean) => {
    const current = openRows();
    const value = current[key] === undefined ? fallback : current[key] === true;
    openRows.set({ ...current, [key]: !value });
  };

  async function send() {
    const text = draft().trim();
    if (!text || composerLocked()) return;
    const id = info().id;
    props.store.setDraft(id, "");
    let ok: boolean;
    if (aside()) {
      // Each side question starts its own side session. Follow-ups are asked
      // in its panel.
      const asked = await props.store.askSide(id, text);
      ok = Boolean(asked);
      if (asked) {
        sideId.set(asked);
        aside.set(false);
      }
    } else {
      ok = await props.store.prompt(id, text);
    }
    if (!ok) props.store.setDraft(id, text);
  }

  function openSide(id: string) {
    sideId.set(id);
    tab.set("chat");
  }

  function deleteSide(id: string) {
    if (sideId() === id) sideId.set(null);
    void props.store.close(id);
  }

  /// A fork of a running session leaves the running turn out and puts its
  /// message in the fork's box, ready to send again.
  function forkConversation() {
    if (!canFork()) return;
    const last = agentTurnBusy(info().status) ? lastUserMessage(items()) : null;
    void props.store.fork(info().id, last?.seq, last?.text);
  }

  function forkFrom(seq: number, text: string) {
    if (canFork()) void props.store.fork(info().id, seq, text);
  }

  function hideSide() {
    sideId.set(null);
  }

  return (
    <View testID="agent-session-view" style={{ flex: 1, minHeight: 0 }}>
      <View style={chatHeader}>
        <IconButton testID="agent-back" icon="chevron-left" label={t("agent.back")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onBack ? props.onBack() : props.store.closeView()} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>{sessionTitle(props.view())}</Text>
          <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>
            {info().agent}{info().model ? ` · ${info().model}` : ""} · {agentStatusLabel(info().status)} · {workspaceFolderLabel(info().cwd, props.root)}
          </Text>
        </View>
        <If when={agentTurnBusy(info().status)}>
          <Button
            testID="agent-stop"
            onPress={() => { void props.store.cancel(info().id); }}
            style={quietButton}
          >
            <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>{t("agent.stop")}</Text>
          </Button>
        </If>
        <If when={source()}>
          <IconButton
            testID="agent-open-parent"
            icon="arrow-up"
            label={t("agent.openParent")}
            tooltip={t("agent.openParent")}
            size={layout.controlSm}
            iconSize={layout.iconSm}
            onPress={() => { const from = info().forked_from; if (from) props.store.openSession(from); }}
          />
        </If>
        <If when={agentForkAvailable()}>
          <IconButton
            testID="agent-fork"
            icon="git-fork"
            label={t("agent.fork")}
            disabled={!canFork()}
            size={layout.controlSm}
            iconSize={layout.iconSm}
            onPress={forkConversation}
          />
        </If>
        <Button
          testID="agent-open-terminal"
          disabled={!props.connected || !info().agent}
          onPress={() => props.onOpenTerminal(info().agent)}
          style={quietButton}
        >
          <Icon name="terminal" size={layout.iconXs} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{t("agent.openTerminal")}</Text>
        </Button>
      </View>
      <View testID="agent-tabs" style={{ flexDirection: "row", gap: space.tight, paddingHorizontal: space.cozy, paddingVertical: space.tight, borderBottomWidth: 1, borderColor: colors.border }}>
        <TabButton testID="agent-tab-chat" icon="bot" label={t("agent.tab.chat")} selected={tab() === "chat"} onPress={() => tab.set("chat")} />
        <TabButton testID="agent-tab-changes" icon="file-diff" label={t("agent.tab.changes")} count={files().length} selected={tab() === "changes"} onPress={() => tab.set("changes")} />
        <TabButton testID="agent-tab-artifacts" icon="package" label={t("agent.tab.artifacts")} count={artifacts().length + sides().length + forks().length} selected={tab() === "artifacts"} onPress={() => tab.set("artifacts")} />
      </View>
      <If when={info().forked_from}>
        <View testID="agent-breadcrumb" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.snug, marginHorizontal: space.section, marginTop: space.cozy }}>
          <Icon name="git-fork" size={layout.iconXs} color={colors.muted} />
          <If when={source()} else={
            <Text testID="agent-forked-from" style={{ color: colors.muted, fontSize: fontSize.label }}>{t("agent.forkedFromClosed")}</Text>
          }>
            <Each of={path()} key={(view) => view.info.id}>
              {(view) => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, maxWidth: 220 }}>
                  <Button
                    testID={"agent-crumb-" + view().info.id}
                    onPress={() => props.store.openSession(view().info.id)}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{ paddingHorizontal: space.tight, borderRadius: radius.sm, minWidth: 0, flexShrink: 1 }}
                  >
                    <Text class="truncate" style={{ color: colors.primary, fontSize: fontSize.label }}>{sessionTitle(view())}</Text>
                  </Button>
                  <Icon name="chevron-right" size={layout.iconXs} color={colors.subtle} />
                </View>
              )}
            </Each>
          </If>
          <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 600, flexShrink: 1 }}>{t("agent.thisFork")}</Text>
        </View>
      </If>
      <If when={bannerError()}>
        {(message) => (
          <View style={{ marginHorizontal: space.section, marginTop: space.cozy }}>
            <ErrorNotice testID="agent-session-error" message={message()} agent={info().agent} onTrust={props.onTrustWorkspace} />
          </View>
        )}
      </If>
      <If when={info().status === "done" && tab() === "chat"}>
        <Text
          testID="agent-stopped"
          style={{ color: colors.muted, fontSize: fontSize.sm, marginHorizontal: space.section, marginTop: space.cozy }}
        >
          {info().copied_seq && !items().some((item) => (itemSeq(item) ?? 0) > (info().copied_seq ?? 0) && item.kind === "user")
            ? t("agent.forkReady")
            : t("agent.stopped")}
        </Text>
      </If>
      <If when={tab() === "chat"}>
        <List
          testID="agent-transcript"
          each={props.view().transcript.items}
          keyExtractor={(item) => item.key}
          initialScrollAtEnd
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 64 }}
          estimatedItemSize={72}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ padding: space.section, gap: space.comfy }}
        >
          {(item) => (
            <TranscriptRow
              item={item}
              expanded={expanded}
              onToggle={toggleExpanded}
              onOpenFile={props.onOpenFile}
              onPermission={(requestId, optionId) => { void props.store.permission(info().id, requestId, optionId); }}
              busy={props.store.busy()}
              agent={info().agent}
              onTrust={props.onTrustWorkspace}
              onForkFrom={agentForkAvailable() ? forkFrom : undefined}
              forkDisabled={!canFork()}
              forkPoint={forkPoint() === item().key}
            />
          )}
        </List>
      </If>
      <If when={tab() === "changes"}>
        <ChangesView files={files()} onOpenFile={props.onOpenFile} />
      </If>
      <If when={tab() === "artifacts"}>
        <ArtifactsView
          artifacts={artifacts()}
          sides={sides()}
          forks={forks()}
          now={props.store.now()}
          busy={props.store.busy()}
          onOpenFile={props.onOpenFile}
          onOpenSide={openSide}
          onDeleteSide={deleteSide}
          onOpenSession={(id) => props.store.openSession(id)}
        />
      </If>
      <If when={tab() === "chat" ? side() : undefined}>
        {(open) => (
          <SidePanel
            view={open}
            busy={props.store.busy()}
            onOpenFile={props.onOpenFile}
            onPermission={(requestId, optionId) => { void props.store.permission(open().info.id, requestId, optionId); }}
            onStop={() => { void props.store.cancel(open().info.id); }}
            onSend={(text) => props.store.prompt(open().info.id, text)}
            onClose={hideSide}
          />
        )}
      </If>
      <View style={{ borderTopWidth: 1, borderColor: colors.border, padding: space.section, gap: space.cozy }}>
        <Input
          testID="agent-follow-up"
          multiline
          submitBehavior="submit"
          readonly={composerLocked()}
          value={draft()}
          placeholder={aside() ? t("agent.side.placeholder") : t("agent.followUpPlaceholder")}
          autoCorrect={false}
          onChange={({ value }) => setDraft(value)}
          onSubmit={() => { void send(); }}
          style={{ ...fieldInput, minHeight: 44, maxHeight: 140, borderColor: aside() ? colors.info : colors.border }}
        />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.cozy }}>
          <If when={agentForkAvailable()} else={<View />}>
            <Button
              testID="agent-side-toggle"
              selected={aside()}
              onPress={() => aside.set(!aside())}
              hoverStyle={{ backgroundColor: colors.accent }}
              style={{ ...quietButton, backgroundColor: aside() ? colors.selected : "transparent", borderColor: aside() ? colors.info : colors.border }}
            >
              <Icon name="message-circle-question-mark" size={layout.iconXs} color={aside() ? colors.info : colors.muted} />
              <Text style={{ color: aside() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>{t("agent.side.toggle")}</Text>
            </Button>
          </If>
          <Button testID="agent-send" disabled={!canSend()} onPress={() => { void send(); }} style={{ ...emptyAction, backgroundColor: aside() ? colors.info : colors.primary, opacity: canSend() ? 1 : 0.55 }}>
            <Text style={{ color: colors.background, fontSize: fontSize.sm, fontWeight: 600 }}>{aside() ? t("agent.side.ask") : t("agent.send")}</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

function TabButton(props: { testID: string; icon: IconName; label: string; count?: number; selected: boolean; onPress: () => void }) {
  return (
    <Button
      testID={props.testID}
      selected={props.selected}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: colors.accent }}
      style={{ ...headerButton, flexDirection: "row", gap: space.snug, backgroundColor: props.selected ? colors.selected : "transparent" }}
    >
      <Icon name={props.icon} size={layout.iconXs} color={props.selected ? colors.foreground : colors.muted} />
      <Text style={{ color: props.selected ? colors.foreground : colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{props.label}</Text>
      <If when={(props.count ?? 0) > 0}>
        <View style={{ minWidth: 16, paddingHorizontal: 4, height: 16, borderRadius: 8, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" }}>
          <Text testID={props.testID + "-count"} style={{ color: colors.foreground, fontSize: fontSize.label }}>{String(props.count ?? 0)}</Text>
        </View>
      </If>
    </Button>
  );
}

const CHANGE_COLOR: Record<ChangeStatus, string> = {
  added: colors.git.added,
  modified: colors.info,
  deleted: colors.git.deleted,
  moved: colors.warning,
};

function ChangesView(props: { files: ChangedFile[]; onOpenFile: (path: string) => void }) {
  const open = signal<Record<string, boolean>>({});
  const totals = () => props.files.reduce(
    (sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
    { additions: 0, deletions: 0 },
  );
  return (
    <If when={props.files.length > 0} else={
      <EmptyNote testID="agent-changes-empty" icon="file-diff" text={t("agent.changes.empty")} />
    }>
      <Scroll testID="agent-changes" style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.section, gap: space.cozy }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy }}>
          <Text testID="agent-changes-summary" style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, flex: 1 }}>
            {t("agent.changes.summary", { count: props.files.length })}
          </Text>
          <Text style={{ color: colors.git.added, fontSize: fontSize.label, fontFamily: font.mono }}>+{totals().additions}</Text>
          <Text style={{ color: colors.git.deleted, fontSize: fontSize.label, fontFamily: font.mono }}>−{totals().deletions}</Text>
        </View>
        <Each of={props.files} key={(file) => file.label}>
          {(file) => {
            const shown = () => open()[file().label] === true;
            return (
              <View testID={"agent-change-" + file().label} style={card}>
                <View style={{ ...cardHeader, paddingRight: space.tight }}>
                  <Button
                    testID={"agent-change-toggle-" + file().label}
                    onPress={() => open.set({ ...open(), [file().label]: !shown() })}
                    style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.cozy }}
                  >
                    <Icon name={shown() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
                    <Text style={{ color: CHANGE_COLOR[file().status], fontSize: fontSize.label, fontWeight: 700, minWidth: 64 }}>
                      {t(`agent.changes.${file().status}`)}
                    </Text>
                    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono, flex: 1 }}>{file().label}</Text>
                    <If when={file().edits.some((edit) => edit.running)}>
                      <Text style={{ color: colors.info, fontSize: fontSize.label }}>{t("agent.toolStatus.in_progress")}</Text>
                    </If>
                    <If when={file().additions + file().deletions > 0}>
                      <Text style={{ color: colors.git.added, fontSize: fontSize.label, fontFamily: font.mono }}>+{file().additions}</Text>
                      <Text style={{ color: colors.git.deleted, fontSize: fontSize.label, fontFamily: font.mono }}>−{file().deletions}</Text>
                    </If>
                  </Button>
                  <IconButton
                    testID={"agent-change-open-" + file().label}
                    icon="file-text"
                    label={t("agent.changes.open")}
                    disabled={file().status === "deleted"}
                    size={layout.controlXs}
                    iconSize={layout.iconXs}
                    onPress={() => props.onOpenFile(file().path)}
                  />
                </View>
                <If when={shown()}>
                  <View style={{ paddingHorizontal: space.comfy, paddingBottom: space.cozy, gap: space.cozy }}>
                    <Each of={file().edits} key={(edit) => edit.toolId}>
                      {(edit) => (
                        <View style={{ gap: space.tight }}>
                          <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{edit().title}</Text>
                          <If when={edit().diff} else={
                            <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{t("agent.changes.noDiff")}</Text>
                          }>
                            {(diff) => <AgentDiff testID={"agent-change-diff-" + edit().toolId} diff={diff()} />}
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>
    </If>
  );
}

function ArtifactsView(props: {
  artifacts: AgentArtifact[];
  sides: AgentView[];
  forks: AgentView[];
  now: number;
  busy: boolean;
  onOpenFile: (path: string) => void;
  onOpenSide: (id: string) => void;
  onDeleteSide: (id: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const copied = signal<string | null>(null);
  const filesOf = () => props.artifacts.flatMap((artifact) => artifact.kind === "file" ? [artifact] : []);
  const codeOf = () => props.artifacts.flatMap((artifact) => artifact.kind === "code" ? [artifact] : []);
  const linksOf = () => props.artifacts.flatMap((artifact) => artifact.kind === "link" ? [artifact] : []);
  function copy(key: string, code: string) {
    void Clipboard.writeText(code).then(() => copied.set(key)).catch(() => {});
  }
  return (
    <If when={props.artifacts.length + props.sides.length + props.forks.length > 0} else={
      <EmptyNote testID="agent-artifacts-empty" icon="package" text={t("agent.artifacts.empty")} />
    }>
      <Scroll testID="agent-artifacts" style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.section, gap: space.section }}>
        <If when={props.sides.length > 0}>
          <View style={{ gap: space.cozy }}>
            <SectionLabel text={t("agent.artifacts.sides")} />
            <Each of={props.sides} key={(view) => view.info.id}>
              {(view) => (
                <View style={{ ...card, flexDirection: "row", alignItems: "center", paddingRight: space.tight }}>
                  <Button
                    testID={"agent-artifact-side-" + view().info.id}
                    onPress={() => props.onOpenSide(view().info.id)}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.comfy, paddingVertical: space.cozy }}
                  >
                    <Icon name="message-circle-question-mark" size={layout.iconXs} color={colors.info} />
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{sessionTitle(view())}</Text>
                      <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>
                        {agentTurnBusy(view().info.status) ? t("agent.side.answering") : sideAnswer(view()) || agentStatusLabel(view().info.status)}
                      </Text>
                    </View>
                    <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{t("agent.side.turns", { count: Math.max(1, sideQuestionCount(view())) })}</Text>
                  </Button>
                  <IconButton
                    testID={"agent-artifact-side-delete-" + view().info.id}
                    icon="trash-2"
                    label={t("agent.side.delete")}
                    disabled={props.busy}
                    size={layout.controlXs}
                    iconSize={layout.iconXs}
                    onPress={() => props.onDeleteSide(view().info.id)}
                  />
                </View>
              )}
            </Each>
          </View>
        </If>
        <If when={props.forks.length > 0}>
          <View style={{ gap: space.cozy }}>
            <SectionLabel text={t("agent.artifacts.forks")} />
            <Each of={props.forks} key={(view) => view.info.id}>
              {(view) => (
                <Button
                  testID={"agent-artifact-fork-" + view().info.id}
                  onPress={() => props.onOpenSession(view().info.id)}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ ...card, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.comfy, paddingVertical: space.cozy }}
                >
                  <Icon name="git-fork" size={layout.iconXs} color={colors.primary} />
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{sessionTitle(view())}</Text>
                    <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>
                      {agentStatusLabel(view().info.status)} · {ageLabel(view().info.updated_ms, props.now)}
                    </Text>
                  </View>
                  <Text style={{ color: colors.primary, fontSize: fontSize.label }}>{t("agent.artifacts.open")}</Text>
                </Button>
              )}
            </Each>
          </View>
        </If>
        <If when={filesOf().length > 0}>
          <View style={{ gap: space.cozy }}>
            <SectionLabel text={t("agent.artifacts.files")} />
            <Each of={filesOf()} key={(file) => file.key}>
              {(file) => (
                <Button
                  testID={"agent-artifact-file-" + file().label}
                  onPress={() => props.onOpenFile(file().path)}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ ...card, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.comfy, paddingVertical: space.cozy }}
                >
                  <Icon name="file-plus" size={layout.iconXs} color={colors.git.added} />
                  <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono, flex: 1 }}>{file().label}</Text>
                  <Text style={{ color: colors.primary, fontSize: fontSize.label }}>{t("agent.artifacts.open")}</Text>
                </Button>
              )}
            </Each>
          </View>
        </If>
        <If when={codeOf().length > 0}>
          <View style={{ gap: space.cozy }}>
            <SectionLabel text={t("agent.artifacts.code")} />
            <Each of={codeOf()} key={(block) => block.key}>
              {(block) => (
                <View testID="agent-artifact-code" style={card}>
                  <View style={{ ...cardHeader, paddingRight: space.tight }}>
                    <Icon name="code" size={layout.iconXs} color={colors.primary} />
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{block().language || t("agent.artifacts.snippet")}</Text>
                    <Text style={{ color: colors.muted, fontSize: fontSize.label, flex: 1 }}>{t("agent.artifacts.lines", { count: block().lines })}</Text>
                    <If when={copied() === block().key}>
                      <Text testID="agent-artifact-copied" style={{ color: colors.success, fontSize: fontSize.label }}>{t("agent.artifacts.copied")}</Text>
                    </If>
                    <IconButton
                      testID="agent-artifact-copy"
                      icon="copy"
                      label={t("agent.artifacts.copy")}
                      size={layout.controlXs}
                      iconSize={layout.iconXs}
                      onPress={() => copy(block().key, block().code)}
                    />
                  </View>
                  <Scroll style={{ maxHeight: 220, backgroundColor: colors.surface }}>
                    <View style={{ padding: space.cozy }}>
                      <Text style={{ fontFamily: font.mono, fontSize: fontSize.sm, color: colors.codeText }}>{block().code}</Text>
                    </View>
                  </Scroll>
                </View>
              )}
            </Each>
          </View>
        </If>
        <If when={linksOf().length > 0}>
          <View style={{ gap: space.cozy }}>
            <SectionLabel text={t("agent.artifacts.links")} />
            <Each of={linksOf()} key={(link) => link.key}>
              {(link) => (
                <Button
                  testID="agent-artifact-link"
                  onPress={() => { void openUrl(link().url); }}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ ...card, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.comfy, paddingVertical: space.cozy }}
                >
                  <Icon name="link" size={layout.iconXs} color={colors.primary} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{link().label}</Text>
                    <If when={link().label !== link().url}>
                      <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>{link().url}</Text>
                    </If>
                  </View>
                </Button>
              )}
            </Each>
          </View>
        </If>
      </Scroll>
    </If>
  );
}

function SidePanel(props: {
  view: () => AgentView;
  busy: boolean;
  onOpenFile: (path: string) => void;
  onPermission: (requestId: string, optionId?: string) => void;
  onStop: () => void;
  onSend: (text: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const openRows = signal<Record<string, boolean>>({});
  const draft = signal("");
  const info = () => props.view().info;
  const answering = () => agentTurnBusy(info().status);
  const own = computed(() => itemsAfter(props.view().transcript.items, info().copied_seq));
  const expanded = (key: string, fallback: boolean) => openRows()[key] ?? fallback;
  const toggle = (key: string, fallback: boolean) => openRows.set({ ...openRows(), [key]: !(openRows()[key] ?? fallback) });
  const canSend = () => draft().trim().length > 0 && !answering() && !props.busy;
  async function send() {
    const text = draft().trim();
    if (!text || !canSend()) return;
    draft.set("");
    if (!await props.onSend(text)) draft.set(text);
  }
  return (
    <View testID="agent-side-panel" style={{ ...card, borderColor: colors.info, marginHorizontal: space.section, marginBottom: space.cozy, maxHeight: 340 }}>
      <View style={{ ...cardHeader, paddingRight: space.tight, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name="message-circle-question-mark" size={layout.iconXs} color={colors.info} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.side.title")}</Text>
        <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label, flex: 1 }}>
          {answering() ? t("agent.side.answering") : t("agent.side.hint")}
        </Text>
        <If when={answering()}>
          <Button testID="agent-side-stop" onPress={props.onStop} style={{ paddingHorizontal: space.cozy }}>
            <Text style={{ color: colors.destructive, fontSize: fontSize.label }}>{t("agent.stop")}</Text>
          </Button>
        </If>
        <IconButton testID="agent-side-close" icon="x" label={t("agent.side.close")} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
      </View>
      <Scroll testID="agent-side-transcript" style={{ minHeight: 0, flexShrink: 1 }} contentStyle={{ padding: space.comfy, gap: space.cozy }}>
        <Each of={own()} key={(item) => item.key}>
          {(item) => (
            <TranscriptRow
              item={item}
              expanded={expanded}
              onToggle={toggle}
              onOpenFile={props.onOpenFile}
              onPermission={props.onPermission}
              busy={props.busy}
              agent={info().agent}
            />
          )}
        </Each>
      </Scroll>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: space.cozy, padding: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
        <Input
          testID="agent-side-follow-up"
          multiline
          submitBehavior="submit"
          readonly={answering()}
          value={draft()}
          placeholder={t("agent.side.followUp")}
          autoCorrect={false}
          onChange={({ value }) => draft.set(value)}
          onSubmit={() => { void send(); }}
          style={{ ...fieldInput, flex: 1, minHeight: 36, maxHeight: 96 }}
        />
        <Button testID="agent-side-send" disabled={!canSend()} onPress={() => { void send(); }} style={{ ...emptyAction, backgroundColor: colors.info, opacity: canSend() ? 1 : 0.55 }}>
          <Text style={{ color: colors.background, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.side.ask")}</Text>
        </Button>
      </View>
    </View>
  );
}

/** The newest answer in a side question, for its row in Artifacts. */
function sideAnswer(view: AgentView): string {
  const own = itemsAfter(view.transcript.items, view.info.copied_seq);
  for (let index = own.length - 1; index >= 0; index--) {
    const item = own[index];
    if (item?.kind === "assistant" && item.text.trim()) return item.text.trim().split(/\r?\n/, 1)[0] ?? "";
  }
  return "";
}

function sideQuestionCount(view: AgentView): number {
  return itemsAfter(view.transcript.items, view.info.copied_seq).filter((item) => item.kind === "user").length;
}

function SectionLabel(props: { text: string }) {
  return <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{props.text}</Text>;
}

function EmptyNote(props: { testID: string; icon: IconName; text: string }) {
  return (
    <View testID={props.testID} style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space.page, gap: space.comfy }}>
      <Icon name={props.icon} size={layout.activityIcon} color={colors.subtle} />
      <Text style={{ color: colors.muted, fontSize: fontSize.sm, textAlign: "center" }}>{props.text}</Text>
    </View>
  );
}

function ErrorNotice(props: { message: string; agent: string; onTrust?: () => void; testID: string }) {
  const trust = () => isAgentTrustError(props.message);
  return (
    <View testID={props.testID} style={{ padding: space.comfy, borderRadius: radius.base, backgroundColor: colors.destructiveBg, gap: space.cozy }}>
      <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>
        {trust() ? t("agent.trustRequired", { agent: props.agent || t("agent.form.agent") }) : props.message}
      </Text>
      <If when={trust() && Boolean(props.onTrust)}>
        <Button
          testID="agent-trust-workspace"
          onPress={() => props.onTrust?.()}
          style={{ alignSelf: "flex-start", paddingHorizontal: space.cozy, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}
        >
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{t("trust.trust")}</Text>
        </Button>
      </If>
    </View>
  );
}

function liveText(item: TranscriptItem): string {
  return item.kind === "user" || item.kind === "assistant" || item.kind === "thought" ? item.text : "";
}

function liveMessage(item: TranscriptItem): string {
  return item.kind === "error" ? item.message : "";
}

function liveStop(item: TranscriptItem): string {
  return item.kind === "done" && item.stopReason && item.stopReason !== "end_turn" ? item.stopReason : "";
}

function liveTool(item: TranscriptItem): Extract<TranscriptItem, { kind: "tool" }> | null {
  return item.kind === "tool" ? item : null;
}

function livePlan(item: TranscriptItem): { content: string; status: string; priority?: string }[] {
  return item.kind === "plan" ? item.entries : [];
}

function livePermission(item: TranscriptItem): Extract<TranscriptItem, { kind: "permission" }> | null {
  return item.kind === "permission" ? item : null;
}

function toolOpenByDefault(row: Extract<TranscriptItem, { kind: "tool" }>): boolean {
  return row.status === "in_progress" || row.status === "pending" || row.status === "failed";
}

function TranscriptRow(props: {
  item: () => TranscriptItem;
  busy: boolean;
  expanded: (key: string, fallback: boolean) => boolean;
  onToggle: (key: string, fallback: boolean) => void;
  onOpenFile: (path: string) => void;
  onPermission: (requestId: string, optionId?: string) => void;
  agent: string;
  onTrust?: () => void;
  /** Forks the conversation from before this user message. */
  onForkFrom?: (seq: number, text: string) => void;
  forkDisabled?: boolean;
  /** The last row a fork copied; its own turns start below. */
  forkPoint?: boolean;
}) {
  const item = props.item;
  return (
    <View>
      <If when={item().kind === "user"}>
        {() => (
          <View style={{ alignItems: "flex-end", gap: 2 }}>
            <View testID="agent-user" style={{ maxWidth: "85%", backgroundColor: colors.primaryBg, borderRadius: radius.lg, paddingHorizontal: space.comfy, paddingVertical: space.cozy }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.base }}>{liveText(item())}</Text>
            </View>
            <If when={props.onForkFrom && itemSeq(item()) !== null}>
              <IconButton
                testID={"agent-fork-from-" + String(itemSeq(item()))}
                icon="git-fork"
                label={t("agent.forkFrom")}
                tooltip={t("agent.forkFrom")}
                disabled={props.forkDisabled}
                size={layout.controlXs}
                iconSize={layout.iconXs}
                onPress={() => {
                  const seq = itemSeq(item());
                  if (seq !== null) props.onForkFrom?.(seq, liveText(item()));
                }}
              />
            </If>
          </View>
        )}
      </If>
      <If when={item().kind === "assistant"}>
        {() => (
          <View testID="agent-assistant" style={{ maxWidth: "100%" }}>
            <AgentMarkdown markdown={liveText(item())} onOpenFile={props.onOpenFile} />
          </View>
        )}
      </If>
      <If when={item().kind === "thought"}>
        {() => (
          <ThoughtRow
            text={() => liveText(item())}
            rowKey={() => item().key}
            open={() => props.expanded(item().key, false)}
            onToggle={() => props.onToggle(item().key, false)}
          />
        )}
      </If>
      <If when={item().kind === "tool"}>
        {() => (
          <ToolCard
            item={() => liveTool(item())}
            open={() => {
              const row = liveTool(item());
              return row ? props.expanded(row.key, toolOpenByDefault(row)) : false;
            }}
            onToggle={() => {
              const row = liveTool(item());
              if (row) props.onToggle(row.key, toolOpenByDefault(row));
            }}
          />
        )}
      </If>
      <If when={item().kind === "plan"}>
        {() => (
          <PlanCard
            entries={() => livePlan(item())}
            open={() => props.expanded(item().key, true)}
            onToggle={() => props.onToggle(item().key, true)}
          />
        )}
      </If>
      <If when={item().kind === "permission"}>
        {() => (
          <PermissionCard
            item={() => livePermission(item())}
            busy={() => props.busy}
            onChoose={(optionId) => {
              const row = livePermission(item());
              if (row) props.onPermission(row.requestId, optionId);
            }}
          />
        )}
      </If>
      <If when={item().kind === "error"}>
        {() => (
          <ErrorNotice testID="agent-error" message={liveMessage(item())} agent={props.agent} onTrust={props.onTrust} />
        )}
      </If>
      <If when={liveStop(item())}>
        {(reason) => (
          <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{t("agent.done", { reason: reason() })}</Text>
        )}
      </If>
      <If when={props.forkPoint}>
        <View testID="agent-fork-point" style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, marginTop: space.comfy }}>
          <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
          <Icon name="git-fork" size={layout.iconXs} color={colors.muted} />
          <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{t("agent.forkPoint")}</Text>
          <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
        </View>
      </If>
    </View>
  );
}

function ThoughtRow(props: { text: () => string; rowKey: () => string; open: () => boolean; onToggle: () => void }) {
  return (
    <View testID={"agent-thought-" + props.rowKey()} style={card}>
      <Button onPress={props.onToggle} style={cardHeader}>
        <Icon name={props.open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
        <Icon name="sparkles" size={layout.iconXs} color={colors.muted} />
        <Text style={{ color: colors.muted, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.thought")}</Text>
      </Button>
      <If when={props.open()}>
        <View style={{ paddingHorizontal: space.comfy, paddingBottom: space.cozy }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{props.text()}</Text>
        </View>
      </If>
    </View>
  );
}

function ToolCard(props: {
  item: () => Extract<TranscriptItem, { kind: "tool" }> | null;
  open: () => boolean;
  onToggle: () => void;
}) {
  return (
    <If when={props.item()}>
      {(tool) => (
        <View testID={"agent-tool-" + tool().id} style={card}>
          <Button testID={"agent-tool-toggle-" + tool().id} onPress={props.onToggle} style={cardHeader}>
            <Icon name={props.open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
            <Icon name={TOOL_ICON[tool().toolKind] ?? "command"} size={layout.iconXs} color={colors.primary} />
            <InlineTitle text={tool().title} />
            <Text style={{ color: toolStatusColor(tool().status), fontSize: fontSize.label }}>{namedStatus("agent.toolStatus", tool().status)}</Text>
          </Button>
          <If when={props.open()}>
            <View style={{ paddingHorizontal: space.comfy, paddingBottom: space.cozy, gap: space.cozy }}>
              <If when={tool().command || tool().rawInput}>
                <View style={{ backgroundColor: colors.surface, padding: space.cozy, borderRadius: radius.base }}>
                  <Text style={{ fontFamily: font.mono, fontSize: fontSize.sm, color: colors.codeText }}>
                    {tool().command || tool().rawInput}
                  </Text>
                </View>
              </If>
              <If when={tool().locations.length > 0}>
                <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{tool().locations.join("  ")}</Text>
              </If>
              <If when={tool().output}>
                <Scroll style={{ maxHeight: 160, backgroundColor: colors.surface, borderRadius: radius.base }}>
                  <View style={{ padding: space.cozy }}>
                    <Text style={{ fontFamily: font.mono, fontSize: fontSize.sm, color: colors.foreground }}>{tool().output}</Text>
                  </View>
                </Scroll>
              </If>
              <If when={tool().diff}>
                {(diff) => <AgentDiff testID={"agent-diff-" + tool().id} diff={diff()} />}
              </If>
            </View>
          </If>
        </View>
      )}
    </If>
  );
}

/** An agent's diff in the editor diff view, or as colored lines when it is not a patch. */
function AgentDiff(props: { testID: string; diff: string }) {
  const diff = computed(() => {
    const shown = presentAgentDiff(props.diff);
    if (shown.mode === "lines") return { lines: shown.lines };
    return {
      editor: {
        height: agentDiffHeight(shown),
        oldValue: shown.mode === "texts" ? shown.oldText : undefined,
        newValue: shown.mode === "texts" ? shown.newText : undefined,
        patch: shown.mode === "patch" ? shown.patch : undefined,
      },
    };
  });
  return (
    <View>
      <If when={diff().editor}>
        {(editor) => (
          <View style={{ height: editor().height, maxHeight: AGENT_DIFF_MAX_HEIGHT, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, overflow: "hidden" }}>
            <DiffView
              testID={props.testID}
              oldValue={editor().oldValue}
              newValue={editor().newValue}
              patch={editor().patch}
              layout="unified"
              fontFamily={font.mono}
              fontSize={fontSize.sm}
              style={{ flex: 1 }}
            />
          </View>
        )}
      </If>
      <If when={diff().lines}>
        {(lines) => (
          <View testID={props.testID} style={{ backgroundColor: colors.surface, borderRadius: radius.base, padding: space.cozy }}>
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

const AGENT_DIFF_ROW = Math.round(fontSize.sm * 1.7);
const AGENT_DIFF_MAX_HEIGHT = 280;

function agentDiffHeight(shown: { mode: "texts"; oldText: string; newText: string } | { mode: "patch"; patch: string }): number {
  const lines = shown.mode === "patch"
    ? Math.max(1, shown.patch.split("\n").length)
    : Math.max(shown.oldText.split("\n").length, shown.newText.split("\n").length, 1);
  return Math.min(AGENT_DIFF_MAX_HEIGHT, lines * AGENT_DIFF_ROW + 4);
}

function InlineTitle(props: { text: string }) {
  const spans = computed(() => {
    const text = props.text;
    const block = parseHoverMarkdown(text)[0];
    return block?.kind === "paragraph" ? block.spans : [{ text }];
  });
  return (
    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600, flex: 1 }}>
      {spans().map((span) => span.code
        ? <Text style={{ fontFamily: font.mono, fontWeight: 500, backgroundColor: colors.accent, color: colors.codeText }}>{span.text}</Text>
        : span.text)}
    </Text>
  );
}

function toolStatusColor(status: AgentToolStatus): string {
  if (status === "completed") return colors.success;
  if (status === "failed") return colors.destructive;
  if (status === "in_progress") return colors.info;
  return colors.muted;
}

function PlanCard(props: {
  entries: () => { content: string; status: string; priority?: string }[];
  open: () => boolean;
  onToggle: () => void;
}) {
  return (
    <View testID="agent-plan" style={card}>
      <Button onPress={props.onToggle} style={cardHeader}>
        <Icon name={props.open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
        <Icon name="list-checks" size={layout.iconXs} color={colors.primary} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.plan")}</Text>
      </Button>
      <If when={props.open()}>
        <View style={{ paddingHorizontal: space.comfy, paddingBottom: space.cozy, gap: space.tight }}>
          <Each of={props.entries()} key={(entry, index) => `${index}:${entry.content}`}>
            {(entry) => {
              const done = () => entry().status === "completed";
              return (
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.cozy }}>
                  <View style={{
                    width: 14, height: 14, marginTop: 2, borderRadius: radius.sm, borderWidth: 1,
                    borderColor: done() ? colors.success : colors.border,
                    backgroundColor: done() ? colors.success : "transparent",
                    alignItems: "center", justifyContent: "center",
                  }}>
                    <If when={done()}>
                      <Icon name="check" size={10} color={colors.background} />
                    </If>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: done() ? colors.muted : colors.foreground, fontSize: fontSize.sm, textDecorationLine: done() ? "line-through" : "none" }}>{entry().content}</Text>
                    <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{namedStatus("agent.planStatus", entry().status)}{entry().priority ? ` · ${entry().priority}` : ""}</Text>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

function PermissionCard(props: {
  item: () => Extract<TranscriptItem, { kind: "permission" }> | null;
  busy: () => boolean;
  onChoose: (optionId?: string) => void;
}) {
  return (
    <If when={props.item()}>
      {(request) => {
        const denied = () => request().resolved && permissionDenies(request().optionId, request().options);
        const chosen = () => request().options.find((option) => option.id === request().optionId);
        const showDeny = () => !request().options.some((option) => permissionDenies(option.id, request().options));
        return (
          <View testID={"agent-permission-" + request().requestId} style={{ ...card, borderColor: request().resolved ? colors.border : colors.warning }}>
            <View style={cardHeader}>
              <Icon name="shield-alert" size={layout.iconXs} color={colors.warning} />
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600, flex: 1 }}>{request().title}</Text>
            </View>
            <If when={!request().resolved} else={
              <Text testID="agent-permission-resolved" style={{ color: denied() ? colors.destructive : colors.success, fontSize: fontSize.sm, paddingHorizontal: space.comfy, paddingBottom: space.cozy }}>
                {denied() ? t("agent.permission.denied") : t("agent.permission.allowed", { name: chosen()?.name || request().optionId || "" })}
              </Text>
            }>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.cozy, paddingHorizontal: space.comfy, paddingBottom: space.cozy }}>
                <Each of={request().options} key={(option) => option.id}>
                  {(option) => {
                    const reject = () => permissionDenies(option().id, request().options);
                    return (
                      <Button
                        testID={"agent-permission-option-" + option().id}
                        disabled={props.busy()}
                        onPress={() => props.onChoose(option().id)}
                        style={{
                          paddingHorizontal: space.comfy,
                          height: layout.controlMd,
                          borderRadius: radius.base,
                          backgroundColor: reject() ? colors.destructiveBg : colors.primary,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ color: reject() ? colors.destructive : colors.background, fontSize: fontSize.sm, fontWeight: 600 }}>{option().name}</Text>
                      </Button>
                    );
                  }}
                </Each>
                <If when={showDeny()}>
                  <Button
                    testID="agent-permission-deny"
                    disabled={props.busy()}
                    onPress={() => props.onChoose(undefined)}
                    style={{ paddingHorizontal: space.comfy, height: layout.controlMd, borderRadius: radius.base, backgroundColor: colors.destructiveBg, alignItems: "center", justifyContent: "center" }}
                  >
                    <Text style={{ color: colors.destructive, fontSize: fontSize.sm, fontWeight: 600 }}>{t("agent.permission.deny")}</Text>
                  </Button>
                </If>
              </View>
            </If>
          </View>
        );
      }}
    </If>
  );
}

function AgentMarkdown(props: { markdown: string; onOpenFile: (path: string) => void }) {
  return (
    <TextView
      markdown={props.markdown}
      selectable
      links="report"
      onLinkPress={({ url }) => {
        const target = resolveMarkdownTarget("agent.md", url);
        if (target.kind === "workspace") props.onOpenFile(target.location?.path ?? target.path);
      }}
      styles={{
        root: { color: colors.foreground, fontSize: fontSize.base, lineHeight: 20, gap: space.cozy },
        heading: { color: colors.foreground, fontWeight: 700 },
        link: { color: colors.primary },
        code: { fontFamily: font.mono, fontSize: fontSize.sm, backgroundColor: colors.accent, color: colors.codeText },
        codeBlock: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md },
        codeBlockCode: { fontFamily: font.mono, fontSize: fontSize.sm, color: colors.codeText, padding: space.cozy },
        blockquote: { borderLeftWidth: 3, borderColor: colors.border, paddingLeft: space.section, color: colors.muted },
      }}
    />
  );
}

const chatHeader = {
  minHeight: layout.tabBarHeight,
  paddingHorizontal: space.section,
  paddingVertical: space.cozy,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  borderBottomWidth: 1,
  borderColor: colors.border,
};

const fieldButton = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  height: layout.controlLg,
  paddingHorizontal: space.comfy,
  borderRadius: radius.base,
  borderWidth: 1,
  borderColor: colors.border,
  backgroundColor: colors.surface,
};

const fieldInput = {
  color: colors.foreground,
  fontSize: fontSize.base,
  backgroundColor: colors.surface,
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: radius.base,
  paddingHorizontal: space.comfy,
  paddingVertical: space.cozy,
};

const quietButton = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.snug,
  paddingHorizontal: space.cozy,
  height: layout.controlSm,
  borderRadius: radius.base,
  borderWidth: 1,
  borderColor: colors.border,
};

const card = {
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: radius.md,
  backgroundColor: colors.elevated,
  overflow: "hidden" as const,
};

const cardHeader = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  paddingHorizontal: space.comfy,
  paddingVertical: space.cozy,
};
