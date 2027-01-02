// One session: its conversation, what it waits for, its message box, and its
// changes and facts beside them.
import { List, Overlay, Text, View, computed, effect, keymap, signal, type InputRef, type ListRef } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { agentTurnBusy, itemSeq, lastUserMessage, pendingRequests, type AgentPlanEntry } from "../agentTranscript";
import { agentArtifacts, changedFiles } from "../agentWork";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { agentForkAvailable, type AgentView, type StructuredAgents } from "../structuredAgents";
import { colors, fontSize, layout, radius, space } from "../theme";
import { hint, shadow, WorkingDots } from "../ui";
import { px } from "../uiScale";
import { chatRows, openPlan, rowsWith, type ChatRow } from "./activity";
import { changeTotals, ChangesPane, fileChanges } from "./Changes";
import { Composer, type ComposerContext } from "./Composer";
import { LineCounts } from "./Diff";
import { card, cardRow, column, floating, sessionTitle } from "./look";
import { quoted } from "./mentions";
import { ChatRowView, type Passage, type UserItem } from "./Messages";
import { PlanCard } from "./PlanCard";
import type { AgentMessage, AgentReviewFile } from "./protocol";
import { RequestCard, stepOf } from "./Requests";
import { FailedCard, InstallCard, SignInCard } from "./Setup";
import { SideColumn } from "./SideColumn";
import { SideQuestion } from "./SideQuestion";
import type { OpenRows } from "./Steps";
import { useHost } from "../host";

/** From this width on, changes and facts go beside the conversation. */
const WIDE = 860;

export type SessionHost = {
  root: string;
  /** The remote host's name, or empty for this computer. */
  host: string;
  branch: string;
  connected: boolean;
  context: ComposerContext;
  onOpenFile: (path: string) => void;
  onOpenTerminal: (agentName: string) => void;
  onShowTerminal: (id: string) => void;
  onSettings: () => void;
  onTrustWorkspace?: () => void;
  onError: (failure: unknown) => void;
};

export function SessionView(props: SessionHost & { store: StructuredAgents; view: () => AgentView; onBack?: () => void }) {
  const workspaceHost = useHost();
  let list: ListRef | undefined;
  let findInput: InputRef | undefined;
  const store = props.store;
  const info = () => props.view().info;
  const id = () => info().id;
  const items = () => props.view().transcript.items;
  const live = () => info().live;
  const running = () => agentTurnBusy(info().status);

  const width = signal(0);
  const wide = () => width() >= px(WIDE);
  const page = signal<"chat" | "changes" | "facts">("chat");
  const focusFile = signal<string | null>(null);
  const aside = signal(false);
  const sideId = signal<string | null>(null);
  const openRows = signal<Record<string, boolean>>({});
  const review = signal<AgentReviewFile[]>([]);
  const atEnd = signal(true);
  const passage = signal<Passage | null>(null);
  const renaming = signal<string | null>(null);
  const finding = signal<string | null>(null);
  const foundAt = signal(0);
  const inside = signal(false);

  // Another session opens on its conversation.
  let shownId = "";
  effect(() => {
    const now = id();
    if (now === shownId) return;
    shownId = now;
    page.set("chat");
    aside.set(false);
    sideId.set(null);
    review.set([]);
    passage.set(null);
    renaming.set(null);
    finding.set(null);
  });

  const clock = signal(Date.now());
  effect(() => {
    if (!running()) return;
    clock.set(Date.now());
    const timer = setInterval(() => clock.set(Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const pending = computed(() => (running() ? pendingRequests(props.view().transcript) : []));
  const plan = computed(() => openPlan(items(), running()));
  /** The plan for the side column: a finished one goes when the next turn starts. */
  const lastPlan = computed<AgentPlanEntry[]>(() => {
    if (plan()) return [];
    let later = false;
    for (let index = items().length - 1; index >= 0; index--) {
      const item = items()[index]!;
      if (item.kind === "user") later = true;
      if (item.kind === "plan") return later && item.entries.every((entry) => entry.status === "completed") ? [] : item.entries;
    }
    return [];
  });
  const signIn = () => live()?.sign_in;
  const rows = computed<ChatRow[]>((before) => {
    const all = chatRows(items(), before ?? [], plan());
    // The card above the message box says it, with what to do about it.
    const last = all[all.length - 1];
    return signIn() && last?.kind === "item" && last.item.kind === "error" ? all.slice(0, -1) : all;
  });
  const lastKey = () => rows()[rows().length - 1]?.key;
  /** The last row that this fork copied. */
  const forkPoint = computed(() => {
    const copied = info().copied_seq;
    if (!copied) return null;
    return rows().findLast((row) => (itemSeq(row.kind === "item" ? row.item : row.steps[row.steps.length - 1]!) ?? 0) <= copied)?.key ?? null;
  });
  const ownMessages = () => items().some((item) => item.kind === "user" && (itemSeq(item) ?? 0) > (info().copied_seq ?? 0));
  const open: OpenRows = {
    shown: (key) => openRows()[key] === true,
    toggle: (key) => openRows.set({ ...openRows(), [key]: !openRows()[key] }),
  };

  const changed = computed(() => changedFiles(items(), props.root));
  const files = computed(() => fileChanges(changed(), review()));
  const artifacts = computed(() => agentArtifacts(items(), props.root));
  // What is left to review changes when a call ends, and with the turn.
  const reviewKey = computed(() => `${id()} ${running()} ${changed().reduce((count, file) => count + file.edits.filter((edit) => !edit.running).length, 0)}`);
  async function loadReview() {
    const of = id();
    try {
      const left = await store.review(of);
      if (of === id()) review.set(left);
    } catch {
      // The conversation still says what was changed.
    }
  }
  effect(() => {
    reviewKey();
    if (!props.connected || changed().length === 0) return;
    const timer = setTimeout(() => { void loadReview(); }, 150);
    return () => clearTimeout(timer);
  });

  const sides = () => store.sideViews(id());
  const side = () => sides().find((view) => view.info.id === sideId());
  const forks = () => store.forksOf(id());
  const canFork = () => agentForkAvailable(workspaceHost) && props.connected && !store.busy();
  const entry = () => store.catalog().find((agent) => agent.name === info().agent);
  const missing = () => { const agent = entry(); return agent && agent.state !== "ready" && !running() ? agent : null; };
  /** The session failed before it said why in the conversation. */
  const failure = () => {
    const message = info().error ?? "";
    return message && !signIn() && !items().some((item) => item.kind === "error") ? message : "";
  };

  async function send(message: AgentMessage, now: boolean) {
    const to = id();
    const before = store.draftOf(to);
    store.setDraft(to, "", []);
    list?.scrollToEnd({ animated: false });
    let sent = false;
    if (aside()) {
      // Each side question starts a session of its own. What follows is asked in its panel.
      const asked = await store.askSide(to, message.text);
      if (asked) {
        sideId.set(asked);
        aside.set(false);
        sent = true;
      }
    } else sent = await store.send(to, message, now);
    if (!sent && !store.draftOf(to).text) store.setDraft(to, before.text, before.attachments);
  }

  async function sendWaitingNow(index: number) {
    const message = await store.unqueue(id(), index);
    if (message) await store.send(id(), message, true);
  }
  async function takeBack(index: number, edit: boolean) {
    const message = await store.unqueue(id(), index);
    if (message && edit) store.setDraft(id(), message.text, message.attachments ?? []);
  }

  /// A fork of a running session leaves the running turn out and puts its
  /// message in the fork's box, ready to send again.
  function forkConversation() {
    if (!canFork()) return;
    const last = running() ? lastUserMessage(items()) : null;
    void store.fork(id(), last?.seq, last ? { text: last.text } : undefined);
  }
  function forkFrom(message: UserItem) {
    const seq = itemSeq(message);
    if (seq !== null && canFork()) void store.fork(id(), seq, { text: message.text, attachments: message.attachments });
  }

  async function restore(message: UserItem) {
    const seq = itemSeq(message);
    if (seq === null) return;
    try {
      const would = await store.restore(id(), seq, true);
      const left = would.skipped.length ? `\n\n${t("agent.restoreSkipped")}\n${would.skipped.join("\n")}` : "";
      const answer = await AlertDialog.show(would.files.length ? {
        title: t("agent.restoreTitle", { count: would.files.length }),
        description: would.files.join("\n") + left,
        actions: [
          { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
          { id: "restore", label: t("agent.restoreConfirm"), role: "destructive" },
        ],
      } : { title: t("agent.restoreNothing"), description: left.trim(), actions: [{ id: "cancel", label: t("ui.close"), role: "cancel" }] });
      if (answer.action !== "restore") return;
      await store.restore(id(), seq);
      await loadReview();
    } catch (failure) {
      props.onError(failure);
    }
  }

  async function settle(keep: boolean, path?: string, hunk?: string) {
    const left = await store.settle(id(), keep, path, hunk);
    if (left) review.set(left);
    else await loadReview();
  }

  function rename() {
    const title = renaming()?.trim();
    renaming.set(null);
    if (title && title !== sessionTitle(props.view())) void store.rename(id(), title);
  }

  const found = computed(() => rowsWith(rows(), finding() ?? ""));
  effect(() => {
    const hits = found();
    const at = hits[Math.min(foundAt(), hits.length - 1)];
    if (at !== undefined) list?.scrollToIndex({ index: at, viewPosition: 0.3, animated: false });
  });
  const step = (by: number) => { const count = found().length; if (count) foundAt.set((Math.min(foundAt(), count - 1) + by + count) % count); };
  function openFind() {
    if (finding() === null) finding.set("");
    page.set("chat");
    setTimeout(() => findInput?.focus(), 0);
  }
  effect(() => {
    if (!inside() || !workspaceHost.shown()) return;
    return keymap.bind({ "mod+f": openFind }, { when: "always", overFocused: true });
  });
  effect(() => {
    if (finding() === null || !workspaceHost.shown()) return;
    return keymap.bind({ escape: () => finding.set(null) }, { when: "always", overFocused: true });
  });

  function openMore() {
    const from = info().forked_from;
    const others = store.picker().filter((agent) => agent.name !== info().agent);
    void Menu.popup([
      { label: t("agent.find"), onSelect: openFind },
      { label: t("agent.rename"), onSelect: () => renaming.set(sessionTitle(props.view())) },
      ...(agentForkAvailable(workspaceHost) ? [{ label: t("agent.fork"), disabled: !canFork(), onSelect: forkConversation }] : []),
      ...(others.length ? [{
        label: t("agent.handOver"),
        disabled: !canFork(),
        submenu: others.map((agent) => ({ label: agent.name, onSelect: () => { void store.handOver(id(), agent.name); } })),
      }] : []),
      ...(from && store.views()[from] ? [{ label: t("agent.openParent"), onSelect: () => store.openSession(from) }] : []),
      { label: t("agent.openTerminal"), disabled: !props.connected || !info().agent, onSelect: () => props.onOpenTerminal(info().agent) },
      ...(live()?.sign_out ? [{ label: t("agent.signOut", { agent: info().agent }), onSelect: () => { void store.signOut(id()); } }] : []),
      { type: "separator" as const },
      { label: t("ui.close"), onSelect: () => (props.onBack ? props.onBack() : store.closeView()) },
    ]).catch(props.onError);
  }

  function openReview(label: string | null) {
    focusFile.set(label);
    page.set("changes");
  }

  const showChat = () => wide() || page() === "chat";
  const showFacts = () => (wide() ? page() !== "changes" && store.sideColumn() : page() === "facts");
  const totals = () => changeTotals(files());

  return (
    <View testID="agent-session-view" onLayout={({ bounds }) => width.set(bounds.size.width)} onFocusIn={() => inside.set(true)} onFocusOut={() => inside.set(false)} style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight, height: px(34), paddingLeft: space.section, paddingRight: space.base }}>
        <If when={renaming() !== null} else={<Title store={store} view={props.view()} onRename={() => renaming.set(sessionTitle(props.view()))} />}>
          <Input testID="agent-rename" autoFocus selectTextOnFocus value={renaming() ?? ""} autoCorrect={false} onChange={({ value }) => renaming.set(value)} onSubmit={rename} onBlur={rename}
            style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.primary, borderRadius: radius.base, paddingHorizontal: space.cozy, height: layout.controlSm }} />
        </If>
        <If when={files().length > 0}>
          <Button testID="agent-tab-changes" accessibilityLabel={`${t("agent.tab.changes")}: ${files().length}`} tooltip={hint(t("agent.changes.summary", { count: files().length }))} selected={page() === "changes"}
            onPress={() => { focusFile.set(null); page.set(page() === "changes" ? "chat" : "changes"); }} hoverStyle={{ backgroundColor: colors.accent }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, height: layout.controlSm, paddingHorizontal: space.cozy, borderRadius: radius.base, backgroundColor: page() === "changes" ? colors.selected : "transparent" }}>
            <Icon name="file-diff" size={layout.iconXs} color={colors.muted} />
            <LineCounts additions={totals().additions} deletions={totals().deletions} />
          </Button>
        </If>
        <IconButton testID="agent-facts-toggle" icon="panel-right" label={t("agent.box.toggle")} selected={showFacts()} size={layout.controlSm} iconSize={layout.iconSm}
          onPress={() => {
            if (!wide()) page.set(page() === "facts" ? "chat" : "facts");
            else if (page() === "changes") { page.set("chat"); store.sideColumn.set(true); }
            else store.sideColumn.set(!store.sideColumn());
          }} />
        <IconButton testID="agent-session-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlSm} iconSize={layout.iconSm} onPress={openMore} />
      </View>
      <If when={finding() !== null}>
        <View testID="agent-find" style={{ flexDirection: "row", alignItems: "center", gap: space.tight, marginHorizontal: space.base, marginBottom: space.snug, paddingLeft: space.base, paddingRight: space.tight, height: layout.controlMd, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <Icon name="search" size={layout.iconXs} color={colors.muted} />
          <Input ref={(node) => { findInput = node; }} testID="agent-find-input" value={finding() ?? ""} placeholder={t("agent.find")} autoCorrect={false} submitBehavior="submit"
            onChange={({ value }) => { finding.set(value); foundAt.set(0); }} onSubmit={() => step(1)}
            style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, backgroundColor: "transparent", paddingHorizontal: space.cozy, height: layout.controlSm }} />
          <Text testID="agent-find-count" style={{ color: colors.subtle, fontSize: fontSize.label }}>{finding() ? `${found().length ? Math.min(foundAt(), found().length - 1) + 1 : 0}/${found().length}` : ""}</Text>
          <IconButton testID="agent-find-previous" icon="chevron-up" label={t("agent.findPrevious")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => step(-1)} />
          <IconButton testID="agent-find-next" icon="chevron-down" label={t("agent.findNext")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => step(1)} />
          <IconButton testID="agent-find-close" icon="x" label={t("ui.close")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => finding.set(null)} />
        </View>
      </If>
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        <If when={showChat()}>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <View style={{ flex: 1, minHeight: 0 }}>
              <List
                ref={(node) => { list = node; }}
                testID="agent-transcript"
                each={rows()}
                keyExtractor={(row) => row.key}
                initialScrollAtEnd
                maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 64 }}
                estimatedItemSize={px(48)}
                scrollEventThrottle={100}
                onScroll={({ offset, contentSize, size }) => atEnd.set(contentSize.height - offset.y - size.height < px(80))}
                style={{ flex: 1, minHeight: 0 }}
                contentStyle={{ paddingHorizontal: space.group, paddingTop: space.cozy, paddingBottom: space.group, gap: space.section }}
                footer={() => (
                  <View style={{ ...column(), height: running() ? px(26) : 0, justifyContent: "flex-end" }}>
                    <If when={running() && pending().length === 0 && rows()[rows().length - 1]?.kind !== "work"}><WorkingDots testID="agent-working" color={colors.subtle} /></If>
                  </View>
                )}
              >
                {(row, index) => (
                  <ChatRowView
                    row={row()}
                    live={running() && row().key === lastKey()}
                    lastError={!running() && row().key === lastKey()}
                    forkPoint={forkPoint() === row().key}
                    find={finding() ?? ""}
                    found={Boolean(finding()) && found()[Math.min(foundAt(), found().length - 1)] === index()}
                    root={props.root}
                    open={open}
                    now={clock}
                    waiting={(call) => pending().some((one) => one.kind === "permission" && one.toolCallId === call)}
                    onOpenFile={props.onOpenFile}
                    onSelect={(next) => passage.set(next)}
                    onTrust={props.onTrustWorkspace}
                    onRetry={() => { void store.retry(id()); }}
                    onFork={agentForkAvailable(workspaceHost) ? forkFrom : undefined}
                    onRestore={changed().length > 0 ? (message) => { void restore(message); } : undefined}
                    busy={() => store.busy() || !props.connected}
                    agent={() => info().agent}
                  />
                )}
              </List>
              <If when={!atEnd() && rows().length > 0}>
                <View style={{ position: "absolute", left: 0, right: 0, bottom: space.base, alignItems: "center", pointerEvents: "box-none" }}>
                  <IconButton testID="agent-to-end" icon="arrow-down" label={t("agent.toEnd")} tooltipPlacement="top" size={layout.controlMd} iconSize={layout.iconSm} onPress={() => list?.scrollToEnd({ animated: true })}
                    style={{ borderRadius: layout.controlMd / 2, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.border, boxShadow: shadow.toast }} />
                </View>
              </If>
            </View>
            <View style={{ paddingHorizontal: space.group, paddingBottom: space.section }}>
              <View style={{ ...column(), gap: space.cozy }}>
                <If when={failure()}>
                  {(message) => <FailedCard testID="agent-session-error" message={message()} agent={info().agent} busy={store.busy()} onTrust={props.onTrustWorkspace} onRetry={items().some((item) => item.kind === "user") ? () => { void store.retry(id()); } : undefined} />}
                </If>
                <If when={missing()}>{(agent) => <InstallCard agent={agent()} host={props.host} busy={store.busy()} onInstall={() => { void store.install(agent()); }} onSettings={props.onSettings} />}</If>
                <If when={signIn()}>
                  {(need) => <SignInCard agent={info().agent} signIn={need()} busy={store.busy()} onSignIn={(method) => { void store.signIn(id(), method); }} onShowTerminal={props.onShowTerminal} />}
                </If>
                <If when={plan()}>{(shown) => <PlanCard entries={shown().entries} />}</If>
                <Each of={pending()} key={(one) => one.key}>
                  {(one) => (
                    <RequestCard request={one()} root={props.root} step={stepOf(items(), one().kind === "permission" ? (one() as { toolCallId?: string }).toolCallId : undefined)} busy={store.busy()}
                      onPermission={(request, option) => { void store.permission(id(), request, option); }}
                      onAnswer={(request, action, content) => { void store.answer(id(), request, action, content); }} />
                  )}
                </Each>
                <If when={side()}>
                  {(view) => <SideQuestion store={store} view={view()} root={props.root} open={open} now={clock} onOpenFile={props.onOpenFile} onClose={() => sideId.set(null)} />}
                </If>
                <If when={(live()?.queue?.length ?? 0) > 0}>
                  <View testID="agent-queue" style={card()}>
                    <Each of={live()?.queue ?? []} key={(_message, index) => String(index)}>
                      {(message, index) => (
                        <View class="group" testID={"agent-queued-" + index()} style={{ ...cardRow(), minHeight: px(28), paddingRight: space.snug }}>
                          <Icon name="clock" size={layout.iconXs} color={colors.subtle} />
                          <Button testID={"agent-queued-edit-" + index()} accessibilityLabel={t("agent.queue.edit")} tooltip={hint(t("agent.queue.edit"))} disabled={store.busy()} onPress={() => { void takeBack(index(), true); }} style={{ flex: 1, minWidth: 0 }}>
                            <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>{message().text.split("\n", 1)[0] || message().attachments?.map((one) => one.name).join(", ")}</Text>
                          </Button>
                          <IconButton onRowHover testID={"agent-queued-now-" + index()} icon="arrow-up" label={t("agent.queue.now")} disabled={store.busy()} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void sendWaitingNow(index()); }} />
                          <IconButton onRowHover testID={"agent-queued-remove-" + index()} icon="x" label={t("agent.queue.remove")} disabled={store.busy()} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void takeBack(index(), false); }} />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
                <Composer
                  draft={store.draftOf(id())}
                  onDraft={(text, attachments) => store.setDraft(id(), text, attachments)}
                  live={live()}
                  context={props.context}
                  placeholder={aside() ? t("agent.side.placeholder") : info().status === "done" ? t(info().copied_seq && !ownMessages() ? "agent.forkReady" : "agent.stopped") : t("agent.followUpPlaceholder")}
                  inputID="agent-follow-up"
                  sendID="agent-send"
                  sendLabel={aside() ? t("agent.side.ask") : t("agent.send")}
                  disabled={!props.connected || (aside() && store.busy())}
                  running={running() && !aside()}
                  onSend={(message, now) => { void send(message, now); }}
                  onStop={() => { void store.cancel(id()); }}
                  onChoose={(option, value) => { void store.choose(id(), option, value); }}
                  onError={props.onError}
                  tint={aside() ? colors.info : undefined}
                  menu={() => (agentForkAvailable(workspaceHost) && !aside() ? [{ label: t("agent.side.toggle"), onSelect: () => aside.set(true) }] : [])}
                  banner={
                    <If when={aside()}>
                      <View testID="agent-aside" style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: space.cozy }}>
                        <Icon name="message-circle-question-mark" size={layout.iconXs} color={colors.info} />
                        <Text style={{ flex: 1, color: colors.info, fontSize: fontSize.sm }}>{t("agent.side.title")}</Text>
                        <IconButton testID="agent-aside-off" icon="x" label={t("agent.side.off")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => aside.set(false)} />
                      </View>
                    </If>
                  }
                />
              </View>
            </View>
          </View>
        </If>
        <If when={page() === "changes"}>
          <View style={{ flex: 1, minWidth: 0, ...(wide() ? { borderLeftWidth: 1, borderColor: colors.border } : {}) }}>
            <ChangesPane files={files()} busy={store.busy()} focus={focusFile()} onSettle={(keep, path, hunk) => { void settle(keep, path, hunk); }} onOpenFile={props.onOpenFile} onClose={() => page.set("chat")} />
          </View>
        </If>
        <If when={showFacts()}>
          <View style={wide() ? undefined : { flex: 1, alignItems: "center" }}>
            <SideColumn info={info()} root={props.root} branch={props.branch} files={files()} artifacts={artifacts()} sides={sides()} forks={forks()} busy={store.busy()}
              plan={lastPlan()}
              onReview={openReview} onOpenFile={props.onOpenFile}
              onOpenSide={(side) => { sideId.set(side); if (!wide()) page.set("chat"); }}
              onDeleteSide={(side) => { if (sideId() === side) sideId.set(null); void store.close(side); }}
              onOpenSession={(other) => store.openSession(other)} />
          </View>
        </If>
      </View>
      <If when={passage()}>
        {(chosen) => (
          <Overlay anchor={chosen().bounds} placement="top" align="center" offset={px(4)} margin={px(8)} style={{ ...floating(), padding: space.tight }}>
            <IconButton testID="agent-quote" icon="quote" label={t("agent.quote")} tooltipPlacement="top" size={layout.controlSm} iconSize={layout.iconSm} onPress={() => {
              store.setDraft(id(), quoted(chosen().text, store.draftOf(id()).text));
              passage.set(null);
            }} />
          </Overlay>
        )}
      </If>
    </View>
  );
}

/** The session's name, after the sessions it was forked from. */
function Title(props: { store: StructuredAgents; view: AgentView; onRename: () => void }) {
  const from = () => props.view.info.forked_from;
  const path = () => props.store.ancestors(props.view.info.id);
  const name = () => (
    <Button testID="agent-title" accessibilityLabel={`${sessionTitle(props.view)}, ${t("agent.rename")}`} tooltip={hint(t("agent.rename"))} onPress={props.onRename} style={{ minWidth: 0, flexShrink: 1 }}>
      <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>{sessionTitle(props.view)}</Text>
    </Button>
  );
  return (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row" }}>
      <If when={from()} else={name()}>
        <View testID="agent-breadcrumb" style={{ flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.snug }}>
          <Icon name="git-fork" size={layout.iconXs} color={colors.subtle} />
          <If when={path().length > 0} else={<Text testID="agent-forked-from" style={{ color: colors.subtle, fontSize: fontSize.sm }}>{t("agent.forkedFromClosed")}</Text>}>
            <Each of={path()} key={(view) => view.info.id}>
              {(view) => (
                <Button testID={"agent-crumb-" + view().info.id} onPress={() => props.store.openSession(view().info.id)} hoverStyle={{ backgroundColor: colors.accent }} style={{ paddingHorizontal: space.tight, borderRadius: radius.sm, minWidth: 0, maxWidth: px(200), flexShrink: 1 }}>
                  <Text class="truncate" style={{ color: colors.primary, fontSize: fontSize.sm }}>{sessionTitle(view())}</Text>
                </Button>
              )}
            </Each>
          </If>
          <Icon name="chevron-right" size={layout.iconXs} color={colors.subtle} />
          {name()}
        </View>
      </If>
    </View>
  );
}
