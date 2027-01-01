// A stand-in for the daemon's agents: what it is asked, and what it answers
// and pushes.
import type { AgentEvent, AgentSessionInfo } from "../agentTranscript";
import type { AgentEntry, AgentLive } from "../agents/protocol";

type Fields = Record<string, any>;
type Answers = Record<string, (fields: Fields) => unknown>;

export const readyAgent: AgentEntry = { name: "Mock", command: "outpostd", backend: "acp", state: "ready" };

export function fakeAgents(setup: {
  /** Pushes what changes, as the daemon does. Each step of the test then waits about a second, so the others let the window ask instead. */
  stream?: boolean;
  catalog?: AgentEntry[]; live?: AgentLive; answers?: Answers;
} = {}) {
  const catalog = setup.catalog ?? [readyAgent];
  const sessions: AgentSessionInfo[] = [];
  const events: Record<string, AgentEvent[]> = {};
  const asked: Fields[] = [];
  const permissions: Array<string | null> = [];
  let queued: AgentEvent[] = [];
  let generation = 1;
  let told = 0;
  let wake = () => {};
  const changed = () => { generation++; setTimeout(() => wake(), 0); };

  const find = (id: string) => {
    const session = sessions.find((one) => one.id === id);
    if (!session) throw new Error(`no session ${id}`);
    return session;
  };
  /** Changes a session, as the daemon does when its agent says something. */
  const change = (id: string, patch: Partial<AgentSessionInfo>) => {
    const at = sessions.findIndex((one) => one.id === id);
    sessions[at] = { ...find(id), ...patch };
    changed();
    return sessions[at]!;
  };
  const push = (id: string, ...bodies: AgentEvent["body"][]) => {
    const list = (events[id] ??= []);
    for (const body of bodies) {
      const event = { seq: (list.at(-1)?.seq ?? 0) + 1, session_id: id, body };
      list.push(event);
      queued.push(event);
      const patch: Partial<AgentSessionInfo> = { seq: event.seq };
      if (body.type === "status") patch.status = body.status;
      change(id, patch);
    }
  };
  const add = (id: string, patch: Partial<AgentSessionInfo> = {}, ...bodies: AgentEvent["body"][]) => {
    sessions.push({
      id, agent: "Mock", command: "outpostd", backend: "acp", cwd: "/home/dev/project", title: id,
      status: "idle", created_ms: 1, updated_ms: 2, seq: 0, live: setup.live, ...patch,
    });
    events[id] = [];
    push(id, ...bodies);
    return find(id);
  };

  const answers: Answers = {
    catalog: () => ({ agents: catalog }),
    prepare: ({ agent }) => ({
      session: sessions.find((one) => one.live?.draft && one.agent === agent)
        ?? add("draft", { agent, live: { ...setup.live, draft: true } }),
    }),
    start: ({ agent, message }) => {
      const at = sessions.findIndex((one) => one.live?.draft);
      if (at >= 0) sessions.splice(at, 1);
      return { session: add("s1", { agent, title: message.text, status: "running" }, { type: "user_message", text: message.text }, { type: "status", status: "running" }) };
    },
    send: ({ id, message }) => {
      push(id, { type: "user_message", text: message.text }, { type: "status", status: "running" });
      return { session: find(id) };
    },
    review: () => ({ files: [] }),
    ...setup.answers,
  };

  return {
    asked, permissions, sessions, events, catalog, add, push, change,
    /** What was asked for with `op`. */
    asks: (op: string) => asked.filter((one) => one.op === op),
    stubs: {
      "WorkspaceHost.agentRequest": (json: string) => {
        const fields = JSON.parse(json) as Fields;
        asked.push(fields);
        const answer = answers[fields.op as string];
        if (!answer) throw new Error(`the test has no answer to ${json}`);
        return JSON.stringify(answer(fields));
      },
      "WorkspaceHost.agentList": () => JSON.stringify(sessions.filter((one) => !one.live?.draft)),
      "WorkspaceHost.agentAttach": (id: string, after: number) => JSON.stringify({
        session: find(id), events: (events[id] ?? []).filter((event) => event.seq > after),
      }),
      "WorkspaceHost.agentPermission": (id: string, requestId: string, optionId: string | null) => {
        permissions.push(optionId);
        push(id, { type: "permission_resolved", request_id: requestId, ...(optionId ? { option_id: optionId } : {}) }, { type: "status", status: "running" });
        return JSON.stringify(find(id));
      },
      "WorkspaceHost.agentCancel": (id: string) => {
        asked.push({ op: "cancel", id });
        push(id, { type: "status", status: "idle" });
        return JSON.stringify(find(id));
      },
      "WorkspaceHost.agentClose": (id: string) => {
        sessions.splice(0, sessions.length, ...sessions.filter((one) => one.id !== id && one.side_of !== id));
        changed();
      },
      "WorkspaceHost.workspaceEventsNext": async () => {
        if (!setup.stream) throw new Error("no event stream");
        // As the daemon does, it answers once something changed.
        if (told === generation && !queued.length) await new Promise<void>((resolve) => { wake = resolve; });
        told = generation;
        const agent_events = queued;
        queued = [];
        return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agents: generation, agent_events });
      },
    },
  };
}
