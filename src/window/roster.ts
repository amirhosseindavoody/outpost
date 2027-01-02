// The agent sessions of every workspace on every machine that the window is
// connected to. Each machine is asked for itself every two seconds, so a slow
// one holds up nobody. A machine without a connection is not called for this.
import { cleanup, effect, signal, untracked } from "nsh";
import { WindowHost } from "outpost-native";
import type { AgentWorkspaceSessions } from "../agentClient";
import type { AgentSessionInfo } from "../agentTranscript";
import { normalizeTargetString } from "../session";
import { agentActivity, type Activity } from "../state/activity";
import { targetOn } from "./machines";

const EVERY = 2000;

export type RosterEntry = { target: string; machine: string; root: string; sessions: AgentSessionInfo[] };

export const rosterAvailable = (): boolean => typeof WindowHost.agents === "function";

export function createRoster(machines: () => string[]) {
  const told = signal<Record<string, { json: string; entries: RosterEntry[] }>>({});
  const asking = new Set<string>();

  async function ask(machine: string) {
    if (asking.has(machine)) return;
    asking.add(machine);
    let json = "[]";
    try {
      json = await WindowHost.agents(machine) ?? "[]";
    } catch {
      // Its sessions can't be read now; the next turn asks again.
    } finally {
      asking.delete(machine);
    }
    if ((untracked(told)[machine]?.json ?? "[]") === json) return;
    const groups: AgentWorkspaceSessions[] = JSON.parse(json);
    told.set({
      ...untracked(told),
      [machine]: { json, entries: groups.map(({ root, sessions }) => ({ target: targetOn(machine, root), machine, root, sessions })) },
    });
  }

  const refresh = () => { for (const machine of untracked(machines)) void ask(machine); };

  if (rosterAvailable()) {
    effect(() => {
      machines();
      refresh();
    });
    const timer = setInterval(refresh, EVERY);
    cleanup(() => clearInterval(timer));
  }

  const entries = (): RosterEntry[] => machines().flatMap((machine) => told()[machine]?.entries ?? []);

  return {
    entries,
    refresh,
    /** What the agents of a workspace do, as far as it matters to someone who is elsewhere: one waits, or one works. */
    activity(target: string): Activity | null {
      const key = normalizeTargetString(target);
      const sessions = entries().find((entry) => normalizeTargetString(entry.target) === key)?.sessions ?? [];
      const doing = sessions.map((session) => agentActivity(session.status));
      return doing.includes("blocked") ? "blocked" : doing.includes("working") ? "working" : null;
    },
  };
}

export type Roster = ReturnType<typeof createRoster>;
