import { computed, effect, signal } from "nsh";
import {
  answerAgentPermission,
  askAgentSideQuestion,
  attachAgentSession,
  cancelAgentSession,
  closeAgentSession,
  allWorkspaceAgentsAvailable,
  forkAgentSession,
  listAgentSessions,
  listAllAgentSessions,
  structuredAgentsAvailable,
} from "./agentClient";
import { askAgents, type AgentAnswer, type AgentAttachment, type AgentEntry, type AgentMessage, type AgentReviewFile } from "./agents/protocol";
import {
  agentTurnBusy,
  emptyTranscript,
  pendingPermission,
  reduceAgentEvents,
  type AgentEvent,
  type AgentSessionInfo,
  type AgentStatus,
  type Transcript,
} from "./agentTranscript";
import { watchWorkspaceEvents, workspaceEventsAvailable } from "./workspaceEvents";
import { useHost } from "./host";

export { agentForkAvailable, allWorkspaceAgentsAvailable, structuredAgentsAvailable } from "./agentClient";
export type { AgentSessionInfo };

/** Which sessions the list shows: the open workspace's, or every workspace's on the host. */
export type AgentScope = "workspace" | "all";

/** Another workspace's sessions, read-only until the window switches to it. */
export type OtherWorkspace = {
  root: string;
  sessions: AgentView[];
};

function sameRoot(left: string, right: string): boolean {
  const clean = (value: string) => value.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
  return clean(left) === clean(right);
}

export type AgentView = {
  info: AgentSessionInfo;
  transcript: Transcript;
};

type StartInput = {
  agent: string;
  model?: string;
  cwd?: string;
  message: AgentMessage;
};

/** The draft of a new session's first message. */
export const NEW_SESSION = "new";

/** What is written in a message box and goes along with it. */
export type Draft = { text: string; attachments: AgentAttachment[] };

const EMPTY_DRAFT: Draft = { text: "", attachments: [] };

/// What the structured sessions need from the window that owns them.
export type StructuredAgentHost = {
  connected(): boolean;
  /// True while the agents sidebar is showing.
  listVisible(): boolean;
  backgroundSessionId(): string | null;
  /// The sessions that have a tab in the dock, in front or not. Some may belong to a workspace the window left.
  tabSessionIds(): string[];
  /// The open workspace as a target: its root, with the host for a remote one.
  workspaceRoot(): string;
  /// The open workspace's root folder on its host, as the daemon names it.
  workspacePath(): string;
  workspaceTrust(): string | undefined;
  configJson(): string;
  /// Shows a terminal that a sign-in or an install runs in.
  showTerminal(id: string): void;
  reportError(failure: unknown): void;
};

function stubInfo(id: string): AgentSessionInfo {
  const now = Date.now();
  return {
    id,
    agent: "",
    command: "",
    backend: "acp",
    cwd: "",
    title: "",
    status: "starting",
    created_ms: now,
    updated_ms: now,
    seq: 0,
  };
}

function withTranscript(info: AgentSessionInfo, transcript: Transcript): AgentView {
  const pending = pendingPermission(transcript);
  const status: AgentStatus = transcript.lastSeq >= info.seq && transcript.status
    ? transcript.status
    : info.status;
  return {
    info: {
      ...info,
      status,
      permission_request: transcript.lastSeq > 0 ? pending?.requestId : (pending?.requestId ?? info.permission_request),
    },
    transcript,
  };
}

/**
 * Structured agent sessions. The daemon keeps the process when this view
 * closes. Opening a session replays with `agent_attach`; live updates come
 * from `agent_event` and `agents_changed`.
 */
export function createStructuredAgents(host: StructuredAgentHost) {
  const workspaceHost = useHost();
  const views = signal<Record<string, AgentView>>({});
  const catalog = signal<AgentEntry[]>([]);
  /** The agents that can start now. */
  const picker = computed(() => catalog().filter((agent) => agent.state === "ready"));
  /** The new session's agent, connected ahead of its first message. */
  const prepared = signal<AgentSessionInfo | null>(null);
  const prepareError = signal("");
  /** Whether changes and facts show beside a conversation that has the room. */
  const sideColumn = signal(true);
  const selectedId = signal<string | null>(null);
  const screen = signal<"list" | "new" | "session">("list");
  /** Grows with each ask to open one, so that its tab comes to the front again. */
  const openings = signal(0);
  const busy = signal(false);
  const now = signal(Date.now());
  /** The unsent message per session, so a fork can start with one ready to edit. */
  const drafts = signal<Record<string, Draft>>({});
  const scope = signal<AgentScope>("workspace");
  const others = signal<OtherWorkspace[]>([]);
  /** A session to open once the window has switched to its workspace. */
  let disposed = false;
  let listEpoch = 0;
  // One ticket per session, so attaching a side question does not drop the
  // reply for its parent that is still on its way.
  let attachEpoch = 0;
  const attachTickets = new Map<string, number>();
  // The stream only brings what is new, so it can't tell a conversation from
  // its start. These say which transcripts it goes on from, which ones miss
  // something before it, and what it brings while an attach is on its way.
  const following = new Set<string>();
  const holed = new Set<string>();
  const early = new Map<string, AgentEvent[]>();
  let streaming = false;
  let seenRoot = "";

  function forgetStream() {
    following.clear();
    holed.clear();
    early.clear();
  }

  function applyList(listed: AgentSessionInfo[]) {
    const current = views();
    const next: Record<string, AgentView> = {};
    for (const info of listed) {
      const previous = current[info.id];
      next[info.id] = withTranscript(info, previous?.transcript ?? emptyTranscript());
    }
    views.set(next);
    const selected = selectedId();
    if (selected && !next[selected]) {
      selectedId.set(null);
      if (screen() === "session") screen.set("list");
    }
  }

  function applyEvents(id: string, events: readonly AgentEvent[], info?: AgentSessionInfo, fromStart = false) {
    const current = views();
    const previous = current[id] ?? { info: info ?? stubInfo(id), transcript: emptyTranscript() };
    const transcript = reduceAgentEvents(fromStart ? emptyTranscript() : previous.transcript, events);
    const base = info ?? previous.info;
    if (transcript === previous.transcript && info === undefined) return;
    views.set({ ...views(), [id]: withTranscript({ ...previous.info, ...base }, transcript) });
  }

  async function refresh() {
    if (!structuredAgentsAvailable(workspaceHost) || !host.connected()) return;
    const epoch = listEpoch;
    const root = host.workspaceRoot();
    try {
      if (scope() === "all" && allWorkspaceAgentsAvailable(workspaceHost)) {
        const groups = await listAllAgentSessions(workspaceHost);
        if (disposed || epoch !== listEpoch || root !== host.workspaceRoot() || scope() !== "all") return;
        const path = host.workspacePath();
        applyList(groups.find((group) => sameRoot(group.root, path))?.sessions ?? []);
        others.set(groups
          .filter((group) => !sameRoot(group.root, path))
          .map((group) => ({
            root: group.root,
            sessions: group.sessions.map((info) => ({ info, transcript: emptyTranscript() })),
          })));
        return;
      }
      const listed = await listAgentSessions(workspaceHost);
      if (disposed || epoch !== listEpoch) return;
      applyList(listed);
      if (scope() === "workspace") others.set([]);
    } catch (failure) {
      if (!disposed && epoch === listEpoch) host.reportError(failure);
    }
  }

  async function attach(id: string) {
    if (!structuredAgentsAvailable(workspaceHost) || !host.connected()) return;
    const token = (attachTickets.get(id) ?? attachEpoch) + 1;
    attachTickets.set(id, token);
    const epoch = attachEpoch;
    const current = () => !disposed && epoch === attachEpoch && attachTickets.get(id) === token;
    const fromStart = holed.has(id);
    const after = fromStart ? 0 : views()[id]?.transcript.lastSeq ?? 0;
    if (!following.has(id) && !early.has(id)) early.set(id, []);
    try {
      const attached = await attachAgentSession(workspaceHost, id, after);
      if (!current()) return;
      applyEvents(id, [...attached.events, ...(early.get(id) ?? [])], attached.session, fromStart);
      early.delete(id);
      holed.delete(id);
      if (streaming) following.add(id);
    } catch (failure) {
      if (!current()) return;
      const waiting = early.get(id) ?? [];
      early.delete(id);
      ingest(waiting);
      host.reportError(failure);
    }
  }

  function ingest(events: readonly AgentEvent[]) {
    const groups = new Map<string, AgentEvent[]>();
    for (const event of events) {
      if (!event?.session_id) continue;
      const bucket = groups.get(event.session_id) ?? [];
      bucket.push(event);
      groups.set(event.session_id, bucket);
    }
    for (const [id, batch] of groups) {
      if (!following.has(id)) {
        const waiting = early.get(id);
        if (waiting) {
          waiting.push(...batch);
          continue;
        }
        if (batch[0]!.seq > (views()[id]?.transcript.lastSeq ?? 0) + 1) holed.add(id);
        else if (!holed.has(id)) following.add(id);
      }
      applyEvents(id, batch);
    }
  }

  async function loadCatalog() {
    if (!structuredAgentsAvailable(workspaceHost) || !host.connected()) return;
    try {
      const { agents } = await askAgents(workspaceHost, "catalog", {});
      if (!disposed) catalog.set(agents);
    } catch {
      // Nothing to choose from; the new session says so.
      if (!disposed) catalog.set([]);
    }
  }

  effect(() => {
    if (!structuredAgentsAvailable(workspaceHost)) return;
    const connected = host.connected();
    host.workspaceRoot();
    host.workspaceTrust();
    host.configJson();
    if (connected) void loadCatalog();
    else catalog.set([]);
  });

  // A download has no event of its own.
  const installing = computed(() => catalog().some((agent) => agent.state === "installing"));
  effect(() => {
    if (!installing()) return;
    const timer = setInterval(() => { void loadCatalog(); }, 700);
    return () => clearInterval(timer);
  });

  // The daemon says when a connecting agent is ready. This asks as well, for
  // a window whose event stream is down.
  const connecting = computed(() => screen() === "new" && prepared()?.status === "starting");
  effect(() => {
    if (!connecting()) return;
    const timer = setInterval(() => { if (wanted) void prepare(wanted.agent, wanted.cwd); }, 1500);
    return () => clearInterval(timer);
  });

  /** Nobody trusts this workspace: an agent connects only with its first message, and some not at all. */
  const restricted = () => { const trust = host.workspaceTrust(); return trust === "restricted" || trust === "blocked"; };

  let preparing = 0;
  let wanted: { agent: string; cwd?: string } | null = null;
  /** Connects `agent` for the new session, or reads what the connected one says now. */
  async function prepare(agent: string, cwd?: string) {
    const ticket = ++preparing;
    wanted = { agent, cwd };
    if (prepared()?.agent !== agent) prepared.set(null);
    prepareError.set("");
    if (!host.connected() || restricted()) return;
    try {
      const { session } = await askAgents(workspaceHost, "prepare", { agent, cwd });
      if (!disposed && ticket === preparing) prepared.set(session);
    } catch (failure) {
      if (!disposed && ticket === preparing) prepareError.set(failure instanceof Error ? failure.message : String(failure));
    }
  }

  let named: string | null = null;
  const hasTabs = computed(() => host.tabSessionIds().length > 0);
  effect(() => {
    const root = host.workspaceRoot();
    const connected = host.connected();
    const visible = host.listVisible() || screen() !== "list" || hasTabs();
    if (root !== seenRoot) {
      seenRoot = root;
      forgetStream();
      views.set({});
      others.set([]);
      prepared.set(null);
      wanted = null;
      selectedId.set(null);
      if (screen() === "session" || screen() === "new") screen.set("list");
      if (root && named) {
        selectedId.set(named);
        screen.set("session");
      }
      if (root) named = null;
    }
    if (!structuredAgentsAvailable(workspaceHost) || !connected || !visible) return;
    let watching = true;
    void refresh();
    const clock = setInterval(() => now.set(Date.now()), 30_000);
    let stopWatch: (() => void) | undefined;
    let timer: number | undefined;
    if (workspaceEventsAvailable(workspaceHost)) {
      streaming = true;
      stopWatch = watchWorkspaceEvents(workspaceHost, {
        agents: () => {
          if (!watching) return;
          void refresh();
          if (screen() === "new" && wanted) void prepare(wanted.agent, wanted.cwd);
        },
        agentEvents: (events) => { if (watching && !disposed) ingest(events); },
      });
    } else {
      const tick = async () => {
        if (disposed || !watching) return;
        void refresh();
        const open = selectedId();
        if (screen() === "session" && open) await attach(open);
        for (const id of shownIds()) {
          const view = views()[id];
          if (id !== open && view && (agentTurnBusy(view.info.status) || view.transcript.lastSeq < view.info.seq)) await attach(id);
        }
        const backgroundId = host.backgroundSessionId();
        if (backgroundId && (screen() !== "session" || backgroundId !== open)) await attach(backgroundId);
        if (watching) timer = setTimeout(tick, 1500);
      };
      timer = setTimeout(tick, 1500);
    }
    return () => {
      watching = false;
      streaming = false;
      following.clear();
      clearInterval(clock);
      clearTimeout(timer);
      stopWatch?.();
    };
  });

  effect(() => {
    const id = selectedId();
    const open = screen() === "session";
    const connected = host.connected();
    if (!structuredAgentsAvailable(workspaceHost) || !connected || !open || !id) return;
    let watching = true;
    // Read the transcript cursor outside this effect so each update does not reattach.
    void Promise.resolve().then(() => { if (watching) return attach(id); });
    return () => { watching = false; };
  });

  function byAge(left: AgentView, right: AgentView) {
    return left.info.created_ms - right.info.created_ms || left.info.id.localeCompare(right.info.id);
  }

  /** Side questions about `id`, oldest first. */
  function sideViews(id: string): AgentView[] {
    return Object.values(views()).filter((view) => view.info.side_of === id).sort(byAge);
  }

  /** Sessions forked from `id`, oldest first. */
  function forksOf(id: string): AgentView[] {
    return Object.values(views()).filter((view) => view.info.forked_from === id && !view.info.side_of).sort(byAge);
  }

  /** The sessions `id` was forked from, root first, as far as they are still open. */
  function ancestors(id: string): AgentView[] {
    const chain: AgentView[] = [];
    const seen = new Set([id]);
    let parent = views()[id]?.info.forked_from;
    while (parent && !seen.has(parent)) {
      const view = views()[parent];
      if (!view) break;
      seen.add(parent);
      chain.unshift(view);
      parent = view.info.forked_from;
    }
    return chain;
  }

  const draftOf = (id: string): Draft => drafts()[id] ?? EMPTY_DRAFT;

  function setDraft(id: string, text: string, attachments?: AgentAttachment[]) {
    const old = draftOf(id);
    const next = { text, attachments: attachments ?? old.attachments };
    if (old.text === next.text && old.attachments === next.attachments) return;
    drafts.set({ ...drafts(), [id]: next });
  }

  function attachToDraft(id: string, ...added: AgentAttachment[]) {
    const draft = draftOf(id);
    const has = (one: AgentAttachment) => draft.attachments.some((old) => old.kind === one.kind && old.name === one.name && old.path === one.path);
    setDraft(id, draft.text, [...draft.attachments, ...added.filter((one) => !has(one))]);
  }

  /** Runs a request that answers with the session it changed. */
  function changeSession(id: string, run: () => Promise<{ session: AgentSessionInfo }>) {
    return change(async () => {
      const { session } = await run();
      if (!disposed) applyEvents(id, [], session);
      await attach(id);
    });
  }

  // Every session on screen needs its replay, not only the chosen one: a tab
  // that was open when the window left this workspace or lost its host, one in
  // another group, and a side question that was asked before this view opened.
  const shownKey = computed(() => {
    const chosen = screen() === "session" ? selectedId() : null;
    const listed = views();
    const open = new Set(host.tabSessionIds().filter((id) => listed[id]));
    if (chosen) open.add(chosen);
    return [...new Set([...open].flatMap((id) => [id, ...sideViews(id).map((view) => view.info.id)]))].join("\n");
  });
  function shownIds() {
    return shownKey().split("\n").filter(Boolean);
  }
  effect(() => {
    const ids = shownIds();
    if (!structuredAgentsAvailable(workspaceHost) || !host.connected() || ids.length === 0) return;
    let watching = true;
    void Promise.resolve().then(async () => {
      for (const id of ids) {
        // The effect above attaches the chosen one.
        const chosen = screen() === "session" && id === selectedId();
        if (watching && !chosen && !following.has(id)) await attach(id);
      }
    });
    return () => { watching = false; };
  });

  async function change(run: () => Promise<void>): Promise<boolean> {
    if (disposed || !host.connected()) return false;
    busy.set(true);
    try {
      await run();
      return true;
    } catch (failure) {
      if (!disposed) host.reportError(failure);
      return false;
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  async function copySession(copy: () => Promise<AgentSessionInfo>, draft?: AgentMessage) {
    let made: string | null = null;
    await change(async () => {
      const epoch = ++listEpoch;
      const session = await copy();
      if (disposed || epoch !== listEpoch || !session.id) return;
      made = session.id;
      applyEvents(session.id, [], session);
      if (draft) setDraft(session.id, draft.text, (draft.attachments ?? []).filter((one) => one.path || one.text));
      selectedId.set(session.id);
      screen.set("session");
      listEpoch += 1;
      await attach(session.id);
      void refresh();
    });
    return made;
  }

  return {
    views,
    others,
    scope,
    /** Shows the open workspace's sessions or every workspace's, and reloads the list. */
    setScope(next: AgentScope) {
      const allowed: AgentScope = next === "all" && allWorkspaceAgentsAvailable(workspaceHost) ? "all" : "workspace";
      if (scope() === allowed) return;
      scope.set(allowed);
      if (allowed === "workspace") others.set([]);
      void refresh();
    },
    /** Opens a session that another workspace's list named, which this one may not have read yet. */
    openListed(id: string) {
      // The folder that just opened first empties the lists.
      if (!seenRoot) named = id;
      selectedId.set(id);
      screen.set("session");
    },
    catalog,
    loadCatalog,
    picker,
    prepared,
    prepareError,
    sideColumn,
    restricted,
    prepare,
    selectedId,
    screen,
    busy,
    now,
    drafts,
    draftOf,
    setDraft,
    attachToDraft,
    sideViews,
    forksOf,
    ancestors,
    refresh,
    openings,
    openNew() {
      openings.set(openings() + 1);
      screen.set("new");
    },
    openSession(id: string) {
      openings.set(openings() + 1);
      selectedId.set(id);
      screen.set("session");
    },
    closeView() {
      screen.set("list");
    },
    async start(input: StartInput, open = true) {
      let id: string | null = null;
      await change(async () => {
        const epoch = ++listEpoch;
        const draft = prepared();
        const { session } = await askAgents(workspaceHost, "start", { ...input, prepared: draft?.agent === input.agent ? draft.id : undefined });
        if (disposed || epoch !== listEpoch) return;
        id = session.id;
        prepared.set(null);
        wanted = null;
        applyEvents(session.id, [], session);
        if (open) {
          selectedId.set(session.id);
          screen.set("session");
        }
        listEpoch += 1;
        await attach(session.id);
        void refresh();
      });
      return id;
    },
    /** Sends a message, which waits while a turn runs; `now` stops that turn first. */
    send: (id: string, message: AgentMessage, now = false) => changeSession(id, () => askAgents(workspaceHost, "send", { id, message, now })),
    /** Takes a waiting message back into the message box. */
    async unqueue(id: string, index: number): Promise<AgentMessage | null> {
      let taken: AgentMessage | null = null;
      await change(async () => {
        taken = (await askAgents(workspaceHost, "unqueue", { id, index })).message;
        await refresh();
      });
      return taken;
    },
    retry: (id: string) => changeSession(id, () => askAgents(workspaceHost, "retry", { id })),
    answer: (id: string, requestId: string, action: AgentAnswer, content?: Record<string, unknown>) => (
      changeSession(id, () => askAgents(workspaceHost, "answer", { id, request_id: requestId, action, content }))
    ),
    rename: (id: string, title: string) => changeSession(id, () => askAgents(workspaceHost, "rename", { id, title })),
    /** Chooses a value of one of the agent's options, in a session or in the new one. */
    choose(id: string, option: string, value: string) {
      if (prepared()?.id !== id) return changeSession(id, () => askAgents(workspaceHost, "choose", { id, option, value }));
      return change(async () => {
        const { session } = await askAgents(workspaceHost, "choose", { id, option, value });
        if (!disposed && prepared()?.id === id) prepared.set(session);
      });
    },
    signIn: (id: string, method: string) => change(async () => {
      const terminal = (await askAgents(workspaceHost, "sign_in", { id, method })).id;
      if (terminal) host.showTerminal(terminal);
      await refresh();
      if (prepared()?.id === id && wanted) await prepare(wanted.agent, wanted.cwd);
    }),
    signOut: (id: string) => change(async () => { await askAgents(workspaceHost, "sign_out", { id }); }),
    /** Downloads the agent's program, or runs its own install command in a terminal. */
    install: (agent: AgentEntry) => change(async () => {
      if (agent.install) await askAgents(workspaceHost, "install", { agent: agent.name });
      else host.showTerminal((await askAgents(workspaceHost, "install_in_terminal", { agent: agent.name })).id);
      await loadCatalog();
    }),
    uninstall: (agent: string) => change(async () => {
      await askAgents(workspaceHost, "remove", { agent });
      await loadCatalog();
    }),
    async review(id: string): Promise<AgentReviewFile[]> {
      return (await askAgents(workspaceHost, "review", { id })).files;
    },
    /** Keeps or undoes one change, a file's, or all of them; answers with what is left. */
    async settle(id: string, keep: boolean, path?: string, hunk?: string): Promise<AgentReviewFile[] | null> {
      let left: AgentReviewFile[] | null = null;
      await change(async () => { left = (await askAgents(workspaceHost, "settle", { id, keep, path, hunk })).files; });
      return left;
    },
    restore: (id: string, seq: number, check = false) => askAgents(workspaceHost, "restore", { id, seq, check }),
    permission(id: string, requestId: string, optionId?: string) {
      return change(async () => {
        const session = await answerAgentPermission(workspaceHost, id, requestId, optionId);
        if (!disposed) applyEvents(id, [], session);
        await attach(id);
      });
    },
    cancel(id: string) {
      return change(async () => {
        const session = await cancelAgentSession(workspaceHost, id);
        if (!disposed) applyEvents(id, [], session);
        await attach(id);
      });
    },
    /**
     * Copies the conversation into a new idle session and opens it. With
     * `beforeSeq` the copy stops before that event; `draft` is put in the
     * copy's message box, for a fork that retries an earlier message.
     */
    fork: (id: string, beforeSeq?: number, draft?: AgentMessage) => copySession(() => forkAgentSession(workspaceHost, id, beforeSeq), draft),
    /** Copies the conversation into a new idle session of another agent and opens it. */
    handOver: (id: string, agent: string) => copySession(async () => (await askAgents(workspaceHost, "hand_over", { id, agent })).session),
    /** Asks `text` in a new side session about `id`. Earlier side questions stay. */
    async askSide(id: string, text: string) {
      let side: string | null = null;
      await change(async () => {
        const epoch = ++listEpoch;
        const session = await askAgentSideQuestion(workspaceHost, id, text);
        if (disposed || epoch !== listEpoch || !session.id) return;
        side = session.id;
        applyEvents(session.id, [], session);
        listEpoch += 1;
        await attach(session.id);
        void refresh();
      });
      return side;
    },
    close(id: string) {
      return change(async () => {
        listEpoch += 1;
        await closeAgentSession(workspaceHost, id);
        if (disposed) return;
        const next = { ...views() };
        delete next[id];
        // The daemon closes a session's side question with it.
        for (const view of Object.values(next)) if (view.info.side_of === id) delete next[view.info.id];
        views.set(next);
        if (selectedId() === id) {
          selectedId.set(null);
          screen.set("list");
        }
      });
    },
    reset() {
      listEpoch += 1;
      attachEpoch += 1;
      attachTickets.clear();
      forgetStream();
      views.set({});
      others.set([]);
      prepared.set(null);
      wanted = null;
      selectedId.set(null);
      screen.set("list");
    },
    dispose() {
      disposed = true;
    },
  };
}

export type StructuredAgents = ReturnType<typeof createStructuredAgents>;
