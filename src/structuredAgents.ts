import { computed, effect, signal } from "nsh";
import {
  answerAgentPermission,
  askAgentSideQuestion,
  attachAgentSession,
  cancelAgentSession,
  closeAgentSession,
  forkAgentSession,
  listAgentSessions,
  loadAgentHostInfo,
  promptAgentSession,
  startAgentSession,
  structuredAgentsAvailable,
} from "./agentClient";
import {
  agentsForPicker,
  agentTurnBusy,
  emptyTranscript,
  parseConfiguredAgents,
  pendingPermission,
  reduceAgentEvents,
  type AgentBackend,
  type AgentEvent,
  type AgentSessionInfo,
  type AgentStatus,
  type ConfiguredAgent,
  type Transcript,
} from "./agentTranscript";
import { watchWorkspaceEvents, workspaceEventsAvailable } from "./workspaceEvents";

export { agentForkAvailable, structuredAgentsAvailable } from "./agentClient";
export type { AgentSessionInfo };

export type AgentView = {
  info: AgentSessionInfo;
  transcript: Transcript;
};

type StartInput = {
  agent: string;
  model?: string;
  cwd?: string;
  prompt: string;
  backend?: AgentBackend;
};

/// What the structured sessions need from the window that owns them.
export type StructuredAgentHost = {
  connected(): boolean;
  /// True while the agents sidebar is showing.
  listVisible(): boolean;
  backgroundSessionId(): string | null;
  workspaceRoot(): string;
  workspaceTrust(): string | undefined;
  configJson(): string;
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
  const views = signal<Record<string, AgentView>>({});
  const picker = signal<ConfiguredAgent[]>([]);
  const selectedId = signal<string | null>(null);
  const screen = signal<"list" | "new" | "session">("list");
  const busy = signal(false);
  const now = signal(Date.now());
  /** Unsent follow-up text per session, so a fork can start with a message ready to edit. */
  const drafts = signal<Record<string, string>>({});
  let disposed = false;
  let listEpoch = 0;
  // One ticket per session, so attaching a side question does not drop the
  // reply for its parent that is still on its way.
  let attachEpoch = 0;
  const attachTickets = new Map<string, number>();
  let seenRoot = "";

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

  function applyEvents(id: string, events: readonly AgentEvent[], info?: AgentSessionInfo) {
    const current = views();
    const previous = current[id] ?? { info: info ?? stubInfo(id), transcript: emptyTranscript() };
    const transcript = reduceAgentEvents(previous.transcript, events);
    const base = info ?? previous.info;
    if (transcript === previous.transcript && info === undefined) return;
    views.set({ ...views(), [id]: withTranscript({ ...previous.info, ...base }, transcript) });
  }

  async function refresh() {
    if (!structuredAgentsAvailable() || !host.connected()) return;
    const epoch = listEpoch;
    try {
      const listed = await listAgentSessions();
      if (disposed || epoch !== listEpoch) return;
      applyList(listed);
    } catch (failure) {
      if (!disposed && epoch === listEpoch) host.reportError(failure);
    }
  }

  async function attach(id: string) {
    if (!structuredAgentsAvailable() || !host.connected()) return;
    const token = (attachTickets.get(id) ?? attachEpoch) + 1;
    attachTickets.set(id, token);
    const epoch = attachEpoch;
    const current = () => !disposed && epoch === attachEpoch && attachTickets.get(id) === token;
    const after = views()[id]?.transcript.lastSeq ?? 0;
    try {
      const attached = await attachAgentSession(id, after);
      if (!current()) return;
      applyEvents(id, attached.events, attached.session);
    } catch (failure) {
      if (current()) host.reportError(failure);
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
    for (const [id, batch] of groups) applyEvents(id, batch);
  }

  effect(() => {
    if (!structuredAgentsAvailable()) return;
    const connected = host.connected();
    host.workspaceRoot();
    host.workspaceTrust();
    const configured = parseConfiguredAgents(host.configJson());
    let stop = false;
    picker.set([]);
    if (!connected) return;
    void loadAgentHostInfo(configured.map((agent) => agent.command)).then((info) => {
      if (stop || disposed) return;
      picker.set(agentsForPicker(configured, new Set(info.found), info.mock, info.local));
    }).catch(() => {
      if (stop || disposed) return;
      picker.set([]);
    });
    return () => { stop = true; };
  });

  effect(() => {
    const root = host.workspaceRoot();
    const connected = host.connected();
    const visible = host.listVisible() || screen() !== "list";
    if (root !== seenRoot) {
      seenRoot = root;
      views.set({});
      selectedId.set(null);
      if (screen() === "session" || screen() === "new") screen.set("list");
    }
    if (!structuredAgentsAvailable() || !connected || !visible) return;
    let watching = true;
    void refresh();
    const clock = setInterval(() => now.set(Date.now()), 30_000);
    let stopWatch: (() => void) | undefined;
    let timer: number | undefined;
    if (workspaceEventsAvailable()) {
      stopWatch = watchWorkspaceEvents({
        agents: () => { if (watching) void refresh(); },
        agentEvents: (events) => { if (watching && !disposed) ingest(events); },
      });
    } else {
      const tick = async () => {
        if (disposed || !watching) return;
        void refresh();
        const open = selectedId();
        if (screen() === "session" && open) await attach(open);
        if (screen() === "session" && open) {
          for (const side of sideViews(open)) if (agentTurnBusy(side.info.status)) await attach(side.info.id);
        }
        const backgroundId = host.backgroundSessionId();
        if (backgroundId && (screen() !== "session" || backgroundId !== open)) await attach(backgroundId);
        if (watching) timer = setTimeout(tick, 1500);
      };
      timer = setTimeout(tick, 1500);
    }
    return () => {
      watching = false;
      clearInterval(clock);
      clearTimeout(timer);
      stopWatch?.();
    };
  });

  effect(() => {
    const id = selectedId();
    const open = screen() === "session";
    const connected = host.connected();
    if (!structuredAgentsAvailable() || !connected || !open || !id) return;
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

  function setDraft(id: string, text: string) {
    if ((drafts()[id] ?? "") === text) return;
    drafts.set({ ...drafts(), [id]: text });
  }

  // A side question that was asked before this view opened (or in another
  // window) needs its own replay.
  const openSideIds = computed(() => {
    const id = selectedId();
    if (screen() !== "session" || !id) return "";
    return sideViews(id).map((view) => view.info.id).join("\n");
  });
  effect(() => {
    const sides = openSideIds().split("\n").filter(Boolean);
    if (!structuredAgentsAvailable() || !host.connected() || sides.length === 0) return;
    let watching = true;
    void Promise.resolve().then(async () => {
      for (const side of sides) if (watching) await attach(side);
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

  return {
    views,
    picker,
    selectedId,
    screen,
    busy,
    now,
    drafts,
    setDraft,
    sideViews,
    forksOf,
    ancestors,
    refresh,
    openNew() {
      screen.set("new");
    },
    openSession(id: string) {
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
        const session = await startAgentSession(input);
        if (disposed || epoch !== listEpoch) return;
        id = session.id;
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
    prompt(id: string, text: string) {
      return change(async () => {
        const session = await promptAgentSession(id, text);
        if (!disposed) applyEvents(id, [], session);
        await attach(id);
      });
    },
    permission(id: string, requestId: string, optionId?: string) {
      return change(async () => {
        const session = await answerAgentPermission(id, requestId, optionId);
        if (!disposed) applyEvents(id, [], session);
        await attach(id);
      });
    },
    cancel(id: string) {
      return change(async () => {
        const session = await cancelAgentSession(id);
        if (!disposed) applyEvents(id, [], session);
        await attach(id);
      });
    },
    /**
     * Copies the conversation into a new idle session and opens it. With
     * `beforeSeq` the copy stops before that event; `draft` is put in the
     * copy's message box, for a fork that retries an earlier message.
     */
    async fork(id: string, beforeSeq?: number, draft?: string) {
      let forked: string | null = null;
      await change(async () => {
        const epoch = ++listEpoch;
        const session = await forkAgentSession(id, beforeSeq);
        if (disposed || epoch !== listEpoch || !session.id) return;
        forked = session.id;
        applyEvents(session.id, [], session);
        if (draft) setDraft(session.id, draft);
        selectedId.set(session.id);
        screen.set("session");
        listEpoch += 1;
        await attach(session.id);
        void refresh();
      });
      return forked;
    },
    /** Asks `text` in a new side session about `id`. Earlier side questions stay. */
    async askSide(id: string, text: string) {
      let side: string | null = null;
      await change(async () => {
        const epoch = ++listEpoch;
        const session = await askAgentSideQuestion(id, text);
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
        await closeAgentSession(id);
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
      views.set({});
      selectedId.set(null);
      screen.set("list");
    },
    dispose() {
      disposed = true;
    },
  };
}

export type StructuredAgents = ReturnType<typeof createStructuredAgents>;
