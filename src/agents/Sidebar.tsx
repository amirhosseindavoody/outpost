// The sessions in the sidebar: those that wait for the user on top, then a
// group for each workspace of each machine, or only those of the open one.
import { endsHold, holdMenu } from "../ui/holdMenu";
import { Menu, type MenuItem } from "nsh/desktop";
import { Scroll, Text, View, effect, signal } from "nsh";
import { Button } from "nsh/base";
import type { JSX } from "nsh";
import { workspaceFolderLabel } from "../agentTranscript";
import { allSessions, sessionTree, type SessionPlace, type TreeRow, type WaitingSession } from "../agentWork";
import { Icon, IconButton, type IconName } from "../Icon";
import { t } from "../i18n";
import type { AgentListScope } from "../session";
import type { AgentView, StructuredAgents } from "../structuredAgents";
import { colors, fontSize, layout, radius, space } from "../theme";
import { hint, PanelHeader, StatusDot } from "../ui";
import { px } from "../uiScale";
import { ageLabel, agentStatusLabel, sessionTitle, STATUS_COLOR } from "./look";

export function AgentSidebar(props: {
  store: StructuredAgents;
  root: string;
  connected: boolean;
  onSettings: () => void;
  onShowChat: () => void;
  scope: AgentListScope;
  onScope: (scope: AgentListScope) => void;
  /** The open workspace in the list of all, and the others that have sessions. */
  place: Omit<SessionPlace<AgentView>, "sessions">;
  others: SessionPlace<AgentView>[];
  /** Shows the workspace `target` and opens session `id` there. */
  onOpenElsewhere: (target: string, id: string) => void;
  /** Opens session `id`'s context menu (Open to the Side) at `at`. */
  onSessionMenu?: (id: string, at?: { x: number; y: number }) => void;
  /** The terminal agents panel, given the entries that lead back to the sessions. */
  terminal: (menu: MenuItem[]) => JSX.Element;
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
  const showAll = () => props.scope === "all";
  const all = () => allSessions({ ...props.place, sessions: current() }, props.others, folded());
  /** No other workspace has sessions, so there is nothing to tell apart. */
  const alone = () => props.others.length === 0 && all().waiting.length === 0;
  const sessionCount = () => showAll()
    ? all().groups.reduce((total, group) => total + group.count, all().waiting.length)
    : current().filter((view) => !view.info.side_of).length;
  const hasRows = () => sessionCount() > 0;
  function toggleFold(id: string) {
    const next = new Set(folded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    folded.set(next);
  }
  function modeMenu(): MenuItem[] {
    return [
      { label: t("agent.scope.workspace"), checked: mode() === "sessions" && !showAll(), onSelect: () => { mode.set("sessions"); props.onScope("workspace"); } },
      { label: t("agent.scope.all"), checked: mode() === "sessions" && showAll(), onSelect: () => { mode.set("sessions"); props.onScope("all"); } },
      { label: t("agent.terminalAgents"), checked: mode() === "terminal", onSelect: () => mode.set("terminal") },
      { type: "separator" },
    ];
  }
  function openMore() {
    void Menu.popup([
      ...modeMenu(),
      { label: t("ui.refresh"), disabled: !props.connected, onSelect: () => { void props.store.refresh(); } },
      { label: t("agent.configure"), onSelect: props.onSettings },
    ]);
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

  const ownRow = (treeRow: () => TreeRow<AgentView>, place?: string) => (
    <SessionRow
      row={treeRow()}
      place={place}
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

  const otherRow = (treeRow: () => TreeRow<AgentView>, at: () => { target: string; name: string }, place?: string) => (
    <SessionRow
      row={treeRow()}
      place={place}
      root={treeRow().view.info.cwd}
      now={props.store.now()}
      selected={false}
      busy={props.store.busy()}
      elsewhere={t("agent.openInWorkspace", { name: at().name })}
      onOpen={() => props.onOpenElsewhere(at().target, treeRow().view.info.id)}
      onFold={() => toggleFold(treeRow().view.info.id)}
    />
  );

  function waitingRow(item: () => WaitingSession<AgentView>) {
    const row = (): TreeRow<AgentView> => ({ view: item().view, depth: 0, lines: [], last: true, forks: 0, folded: false });
    const place = () => [item().name, item().machine].filter(Boolean).join(" · ");
    return item().current ? ownRow(row, place()) : otherRow(row, item, place());
  }

  return (
    <View testID="agent-manager" style={{ flex: 1, minHeight: 0 }}>
      <If when={mode() !== "terminal"}>
      <PanelHeader view="agents" title={t("agent.sessions")}>
        <IconButton testID="agent-new-session" icon="plus" label={t("agent.new")} disabled={!props.connected || props.store.busy()} size={layout.controlXs} iconSize={layout.iconSm} onPress={openNew} />
        <IconButton testID="agent-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={openMore} />
      </PanelHeader>
      </If>
      <If when={mode() === "terminal"} else={
        <If when={hasRows()} else={
          <View testID="agent-live-empty" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space.page, gap: space.comfy }}>
            <View style={{
              width: px(40), height: px(40), borderRadius: radius.lg, backgroundColor: colors.elevated,
              borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center",
            }}>
              <Icon name="bot" size={layout.activityIcon} color={colors.muted} />
            </View>
            <View style={{ alignItems: "center", gap: space.tight }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>{t("agent.emptyTitle")}</Text>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, textAlign: "center" }}>{showAll() ? t("agent.emptyBodyAll") : t("agent.emptyBody")}</Text>
            </View>
            <If when={props.store.picker().length > 0} else={
              <Button testID="agent-empty-settings" onPress={props.onSettings} style={emptyAction()}>
                <Icon name="sliders-horizontal" size={layout.iconXs} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.configure")}</Text>
              </Button>
            }>
              <Button testID="agent-empty-new" disabled={!props.connected} onPress={openNew} style={emptyAction()}>
                <Icon name="plus" size={layout.iconXs} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.new")}</Text>
              </Button>
            </If>
          </View>
        }>
          <Scroll testID="agent-live-list" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.cozy }}>
              <If when={showAll()} else={
                <Each of={tree()} key={(row) => row.view.info.id}>
                  {(treeRow) => ownRow(treeRow)}
                </Each>
              }>
                <If when={all().waiting.length > 0}>
                  <View testID="agent-waiting" style={{ marginBottom: space.cozy }}>
                    <GroupHeader icon="bell" name={t("agent.waitingForYou")} lit />
                    <Each of={all().waiting} key={(item) => `${item.target} ${item.view.info.id}`}>
                      {(item) => waitingRow(item)}
                    </Each>
                  </View>
                </If>
                <Each of={all().groups} key={(group) => group.target}>
                  {(group) => (
                    <View testID={"agent-workspace-" + group().name} style={{ marginBottom: space.cozy }}>
                      <If when={!alone()}><GroupHeader testID={"agent-workspace-header-" + group().name} icon="folder-open" name={group().name} place={group().machine} lit={group().current}
                        current={group().current} count={t("agent.workspaceSessions", { count: group().count })} /></If>
                      <Each of={group().rows} key={(row) => row.view.info.id}>
                        {(treeRow) => group().current ? ownRow(treeRow) : otherRow(treeRow, group)}
                      </Each>
                    </View>
                  )}
                </Each>
              </If>
            </View>
          </Scroll>
        </If>
      }>
        <View style={{ flex: 1, minHeight: 0 }}>{props.terminal(modeMenu())}</View>
      </If>
    </View>
  );
}

function GroupHeader(props: { testID?: string; icon: IconName; name: string; place?: string; lit?: boolean; current?: boolean; count?: string }) {
  const color = () => (props.lit ? colors.foreground : colors.muted);
  return (
    <View testID={props.testID} style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.cozy, paddingTop: space.cozy, paddingBottom: space.tight }}>
      <Icon name={props.icon} size={layout.iconXs} color={color()} />
      <Text class="truncate" style={{ color: color(), fontSize: fontSize.label, fontWeight: 600, flexShrink: 1 }}>{props.name}</Text>
      <If when={props.place}>
        <Text class="truncate" style={{ color: colors.subtle, fontSize: fontSize.label, flexShrink: 2 }}>{props.place}</Text>
      </If>
      <If when={props.current}>
        <View testID="agent-workspace-current" style={{ paddingHorizontal: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>{t("agent.workspaceCurrent")}</Text>
        </View>
      </If>
      <View style={{ flex: 1 }} />
      <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{props.count ?? ""}</Text>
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
  /** Its workspace, where the row stands outside of its group. */
  place?: string;
  onOpen: () => void;
  onMenu?: (at?: { x: number; y: number }) => void;
  onFold: () => void;
  onDelete?: () => void;
}) {
  const info = () => props.row.view.info;
  const waiting = () => info().status === "waiting_approval";
  return (
    <View class="group" testID={"agent-tree-row-" + info().id} style={{
      flexDirection: "row",
      alignItems: "center",
      paddingRight: space.tight,
      borderRadius: radius.base,
      backgroundColor: waiting() ? colors.warningBg : props.selected ? colors.selected : "transparent",
    }}>
      <TreeGuides depth={props.row.depth} lines={props.row.lines} last={props.row.last} />
      <View style={{ width: px(TREE_STEP), alignSelf: "stretch", alignItems: "center", justifyContent: "center" }}>
        <If when={props.row.forks > 0} else={
          <If when={props.row.depth > 0}>
            <View style={{ alignSelf: "flex-start", width: px(TREE_STEP) / 2, height: 1, backgroundColor: TREE_LINE }} />
          </If>
        }>
          <View style={{ flex: 1 }} />
          <IconButton
            testID={"agent-fold-" + info().id}
            icon={props.row.folded ? "chevron-right" : "chevron-down"}
            label={props.row.folded ? t("agent.unfold", { count: props.row.forks }) : t("agent.fold")}
            tooltip={props.row.folded ? t("agent.unfold", { count: props.row.forks }) : t("agent.fold")}
            size={px(TREE_STEP)}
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
        tooltip={hint(`${agentStatusLabel(info().status)} · ${info().agent} · ${workspaceFolderLabel(info().cwd, props.root)}`)}
        onPress={() => { if (!endsHold()) props.onOpen(); }} {...holdMenu((at) => props.onMenu?.(at))}
        hoverStyle={{ backgroundColor: props.selected ? colors.selected : colors.accent }}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.base, paddingLeft: space.snug, paddingRight: space.base, paddingVertical: space.cozy, borderRadius: radius.base }}
      >
        <View testID={"agent-live-status-" + info().id} accessibilityLabel={agentStatusLabel(info().status)} style={{ width: px(7), height: px(7), borderRadius: px(4), backgroundColor: STATUS_COLOR[info().status] }} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, minWidth: 0 }}>
            <If when={info().forked_from}>
              <Icon testID={"agent-row-fork-" + info().id} name="git-fork" size={layout.iconXs} color={colors.muted} />
            </If>
            <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: props.selected ? 600 : 500, flex: 1 }}>{sessionTitle(props.row.view)}</Text>
            <If when={props.row.folded}>
              <Text testID={"agent-folded-count-" + info().id} style={{ color: colors.muted, fontSize: fontSize.label }}>+{props.row.forks}</Text>
            </If>
            <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{ageLabel(info().updated_ms, props.now)}</Text>
          </View>
          <If when={waiting() || info().status === "error"}>
            <Text class="truncate" style={{ color: waiting() ? colors.warning : colors.destructive, fontSize: fontSize.label }}>{props.place ?? agentStatusLabel(info().status)}</Text>
          </If>
        </View>
      </Button>
      <If when={props.onDelete} else={
        <IconButton
          onRowHover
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
          onRowHover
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
            const line = (shown: boolean) => ({ marginLeft: px(TREE_STEP) / 2, width: 1, flex: 1, backgroundColor: shown ? TREE_LINE : "transparent" });
            return (
              <View testID={"agent-tree-guide-" + level()} style={{ width: px(TREE_STEP), alignSelf: "stretch" }}>
                <If when={own()} else={<View style={line(top())} />}>
                  {/* The elbow to the row bends on a rounded corner. */}
                  <View testID={"agent-tree-elbow-" + level()} style={{
                    flex: 1,
                    marginLeft: px(TREE_STEP) / 2,
                    borderLeftWidth: 1,
                    borderBottomWidth: 1,
                    borderColor: TREE_LINE,
                    borderBottomLeftRadius: px(TREE_CORNER),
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

const emptyAction = () => ({
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  paddingHorizontal: space.section,
  height: layout.controlMd,
  borderRadius: radius.base,
  backgroundColor: colors.accent,
  borderWidth: 1,
  borderColor: colors.border,
});
