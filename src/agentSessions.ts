import { effect, signal } from "nsh";
import { useHost } from "./host";
import type { PtySession } from "./TerminalPane";
import { watchWorkspaceEvents, workspaceEventsAvailable } from "./workspaceEvents";

/// What the agent sessions need from the window that owns them.
export type AgentHost = {
  connected(): boolean;
  /// True while the agents sidebar is showing.
  listVisible(): boolean;
  reportError(failure: unknown): void;
};

const agentRows = 24;
const agentColumns = 80;

/// Agent processes are daemon PTYs that run a configured agent command.
/// The list reloads when the daemon announces PTY changes, or every 2 s
/// while the list or an agent is showing when the native module has no
/// event stream.
export function createAgentSessions(host: AgentHost) {
  const workspaceHost = useHost();
  const sessions = signal<PtySession[]>([]);
  const selected = signal<PtySession | null>(null);
  const answer = signal("");
  const busy = signal(false);
  const notice = signal<string | null>(null);
  const known = new Set<string>();
  let checkLoss = false;
  let request = 0;
  let timer: number | undefined;
  let disposed = false;

  async function load() {
    const current = ++request;
    try {
      const listed: PtySession[] = JSON.parse(await workspaceHost.ptyList());
      if (disposed || current !== request) return;
      const agents = listed.filter((session) => session.agent !== null);
      if (checkLoss) {
        const missing = [...known].filter((id) => !agents.some((session) => session.id === id));
        notice.set(missing.length
          ? "The daemon restarted. Agent processes are new. Earlier conversations were not restored."
          : null);
        checkLoss = false;
      }
      known.clear();
      for (const session of agents) known.add(session.id);
      sessions.set(agents);
      const shown = selected();
      if (shown && !agents.some((session) => session.id === shown.id)) selected.set(null);
    } catch (failure) {
      if (!disposed && current === request) host.reportError(failure);
    }
  }

  effect(() => {
    const active = (host.listVisible() || selected() !== null) && host.connected();
    clearTimeout(timer);
    timer = undefined;
    if (!active) return;
    if (workspaceEventsAvailable(workspaceHost)) {
      // The daemon announces PTY list changes; load once now and on each change.
      void load();
      return watchWorkspaceEvents(workspaceHost, { ptys: () => { void load(); } });
    }
    const tick = () => {
      void load();
      timer = setTimeout(tick, 2000);
    };
    tick();
  });

  async function change(run: () => Promise<void>) {
    if (busy() || !host.connected()) return;
    ++request;
    busy.set(true);
    try {
      await run();
    } catch (failure) {
      if (!disposed) host.reportError(failure);
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  function show(session: PtySession) {
    if (selected()?.id !== session.id) answer.set("");
    selected.set(session);
  }

  function added(session: PtySession) {
    known.add(session.id);
    sessions.set([...sessions(), session]);
    show(session);
  }

  return {
    sessions,
    selected,
    answer,
    busy,
    notice,
    load,
    show,
    /// Keeps the latest transcript of the selected agent for "Insert answer".
    rememberAnswer(id: string, text: string) {
      if (selected()?.id === id) answer.set(text);
    },
    start(name: string) {
      return change(async () => {
        const session: PtySession = JSON.parse(await workspaceHost.ptySpawn(name, agentRows, agentColumns));
        if (!disposed) added(session);
      });
    },
    /// Starts an agent, sends it one message and shows it.
    ask(name: string, message: string, shown: () => void) {
      return change(async () => {
        const session: PtySession = JSON.parse(await workspaceHost.ptySpawn(name, agentRows, agentColumns));
        await workspaceHost.ptyExchange(session.id, 0, message, agentRows, agentColumns);
        if (!disposed) {
          added(session);
          shown();
        }
      });
    },
    close(id: string) {
      return change(async () => {
        await workspaceHost.ptyClose(id);
        if (!disposed) {
          known.delete(id);
          sessions.set(sessions().filter((session) => session.id !== id));
          if (selected()?.id === id) {
            selected.set(null);
            answer.set("");
          }
        }
      });
    },
    /// Called before a reconnect: the next load reports agents the daemon lost.
    expectLoss() {
      if (known.size > 0) checkLoss = true;
    },
    /// Forgets every agent, for a switch to another workspace.
    reset() {
      sessions.set([]);
      selected.set(null);
      answer.set("");
      known.clear();
      notice.set(null);
      checkLoss = false;
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
