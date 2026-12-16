import { effect, signal } from "nsh";
import {
  answerAgentPermission,
  attachAgentSession,
  cancelAgentSession,
  closeAgentSession,
  listAgentSessions,
  loadAgentHostInfo,
  promptAgentSession,
  startAgentSession,
  structuredAgentsAvailable,
} from "./agentClient";
import {
  agentsForPicker,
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

export { structuredAgentsAvailable } from "./agentClient";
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
  workspaceRoot(): string;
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
  let disposed = false;
  let listEpoch = 0;
  let attachTicket = 0;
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
    const token = ++attachTicket;
    const after = views()[id]?.transcript.lastSeq ?? 0;
    try {
      const attached = await attachAgentSession(id, after);
      if (disposed || token !== attachTicket) return;
      applyEvents(id, attached.events, attached.session);
    } catch (failure) {
      if (!disposed && token === attachTicket) host.reportError(failure);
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
    const configured = parseConfiguredAgents(host.configJson());
    let stop = false;
    void loadAgentHostInfo(configured.map((agent) => agent.command)).then((info) => {
      if (stop || disposed) return;
      picker.set(agentsForPicker(configured, new Set(info.found), info.mock));
    }).catch(() => {
      if (stop || disposed) return;
      picker.set(agentsForPicker(configured, new Set(configured.map((agent) => agent.command)), false));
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
    const epoch = listEpoch;
    void refresh();
    const clock = setInterval(() => now.set(Date.now()), 30_000);
    let stopWatch: (() => void) | undefined;
    let timer: number | undefined;
    if (workspaceEventsAvailable()) {
      stopWatch = watchWorkspaceEvents({
        agents: () => { if (epoch === listEpoch) void refresh(); },
        agentEvents: (events) => { if (!disposed) ingest(events); },
      });
    } else {
      const tick = () => {
        if (disposed || epoch !== listEpoch) return;
        void refresh();
        const open = selectedId();
        if (screen() === "session" && open) void attach(open);
        timer = setTimeout(tick, 1500);
      };
      timer = setTimeout(tick, 1500);
    }
    return () => {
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
    void attach(id);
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
    start(input: StartInput) {
      return change(async () => {
        listEpoch += 1;
        const session = await startAgentSession(input);
        if (disposed) return;
        applyEvents(session.id, [], session);
        selectedId.set(session.id);
        screen.set("session");
        listEpoch += 1;
        await attach(session.id);
        void refresh();
      });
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
    close(id: string) {
      return change(async () => {
        listEpoch += 1;
        await closeAgentSession(id);
        if (disposed) return;
        const next = { ...views() };
        delete next[id];
        views.set(next);
        if (selectedId() === id) {
          selectedId.set(null);
          screen.set("list");
        }
      });
    },
    reset() {
      listEpoch += 1;
      attachTicket += 1;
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
