// The workspaces that the window keeps loaded, and what they share: the list
// of saved workspaces, the window's settings and its state file.
//
// A loaded workspace keeps everything it shows, its tabs, its terminals and
// its connection, while another one is on screen. So going back to it only
// shows it. Each has a number, which the native module knows its connection
// by, and its own `App` in App.tsx.
import { batch, signal, untracked } from "nsh";
import { WindowHost } from "outpost-native";
import { hostOf, type Host } from "../host";
import { extractAgentScope, extractWorkspaceRail, normalizeTargetString, updateAgentScopeDoc, updateWorkspaceRailDoc, workspaceTargetString, type AgentListScope, type ConnectionState, type NamedWorkspace } from "../session";
import type { ExplorerEntry } from "../explorerOps";
import type { ConfigPayload } from "../settings";
import { activeView } from "../state/viewPlaces";
import { createUpdates } from "../updates/updates";
import type { Prompts } from "../workspace/Prompts";
import { createSshQuestions } from "../workspace/SshQuestion";
import { extractMachines, extractRecentFolders, machineOf, machinesOf, rememberFolderDoc, updateMachinesDoc } from "./machines";
import { createRoster } from "./roster";
import { leastRecent } from "./unload";

export type OpenedWorkspace = { root: string; host: string | null; entries: ExplorerEntry[] };
export type DaemonUpgrade = { host: string; pid: number; version: string };

/** How many workspaces stay loaded. One more unloads the one that was away longest. */
export const MAX_LOADED = 8;

/** What the window asks of a loaded workspace. */
export type WorkspaceActions = {
  /** The machine it is on: "" for this computer, null before its folder is open. */
  machine: () => string | null;
  target: () => string | null;
  state: () => ConnectionState;
  /** Before it goes out of sight, and after it came on screen. */
  hide: () => void;
  show: () => void;
  /** Its machine answers again. */
  reconnect: () => void;
  /** The user stopped the server on its machine, or starts it again. */
  serverStopped: () => void;
  serverRestarting: () => void;
  /** Sends what the editor still holds to the daemon. Fails when an edit can't be left. */
  prepareToUnload: () => Promise<void>;
  openAgent: (id: string) => void;
  /** The questions of its agents. */
  prompts: () => Prompts;
  offerUrl: (url: string) => Promise<string>;
  notify: (message: string) => void;
  reportError: (failure: unknown) => void;
};

export type LoadedWorkspace = {
  number: number;
  host: Host;
  /** The folder that was opened for it. The window's first opens its own. */
  opened: OpenedWorkspace | null;
  /** Set by its `App` while that is there. */
  actions: WorkspaceActions | null;
  lastShown: number;
};

/** Where a target goes: its machine ("" for this computer) is all that a connection needs. */
const sameTarget = (one: string | null, other: string) => one !== null && normalizeTargetString(one) === normalizeTargetString(other);

export function createWorkspaces() {
  const shown = signal(1);
  let numbers = 1;
  let shows = 1;
  const load = (number: number, opened: OpenedWorkspace | null): LoadedWorkspace => ({
    number, host: hostOf(number, () => shown() === number), opened, actions: null, lastShown: shows++,
  });
  const loaded = signal<LoadedWorkspace[]>([load(1, null)]);
  /** The saved workspaces, in the order of the list. */
  const saved = signal<NamedWorkspace[]>([]);
  /** The target of the workspace that is being opened. */
  const opening = signal<string | null>(null);
  /** The machines that were added, also those without a saved workspace. */
  const machines = signal<string[]>([]);
  /** The folders that were opened, the newest first, as targets. */
  const recent = signal<string[]>([]);
  /** The dialog that opens a folder, and the machine it starts on: null to choose one. With `files` it opens files too. */
  const picker = signal<{ machine: string | null; files: boolean; /** The folder that it lists first. */ at?: string } | null>(null);
  /** Whether the list of agents has those of the workspace on screen or of all. */
  const agentScope = signal<AgentListScope>("all");
  const roster = createRoster(() => machinesOf(machines(), saved()));
  /** Counts the workspaces that came and went, for what reads their `actions`. */
  const arrivals = signal(0);

  const front = () => untracked(loaded).find((item) => item.number === untracked(shown))?.actions ?? null;
  const notify = (message: string) => front()?.notify(message);
  const reportError = (failure: unknown) => front()?.reportError(failure);

  // The state file: one document, changed one write after another.
  let document = "{}";
  let writes: Promise<unknown> = Promise.resolve();
  const state = {
    json: () => document,
    /** Changes the document and writes it, after the writes before it. */
    change(next: (json: string) => string): Promise<void> {
      const write = writes.catch(() => {}).then(async () => {
        const changed = next(document);
        if (changed === document) return;
        document = changed;
        // What is in memory holds when the file can't be written.
        await WindowHost.clientStateUpdate(document);
      });
      writes = write.catch(() => {});
      return write;
    },
    /** Reads the file again, which another window may have changed. */
    async read(opened: OpenedWorkspace): Promise<string> {
      await writes;
      try {
        document = await WindowHost.clientState();
      } catch {
        document = "{}";
      }
      saved.set(extractWorkspaceRail(document, opened));
      machines.set(extractMachines(document));
      agentScope.set(extractAgentScope(document));
      void state.change((json) => rememberFolderDoc(json, workspaceTargetString(opened.root, opened.host)))
        .catch(() => {})
        .then(() => recent.set(extractRecentFolders(document)));
      return document;
    },
    written: () => writes,
  };

  const clientConfig = signal<ConfigPayload>({ path: null, json: "{}" });
  const welcome = signal(typeof WindowHost.firstLaunch === "function" && WindowHost.firstLaunch() === true);
  const checkUpdates = signal(false);
  const updates = createUpdates({
    enabled: () => checkUpdates(),
    target: () => front()?.target() ?? "",
    notify,
    onError: reportError,
  });
  const sshQuestions = createSshQuestions(reportError);

  function find(target: string): LoadedWorkspace | undefined {
    return untracked(loaded).find((item) => sameTarget(item.actions?.target() ?? null, target));
  }

  function show(next: LoadedWorkspace) {
    const before = untracked(loaded).find((item) => item.number === untracked(shown));
    if (before === next) return;
    next.lastShown = shows++;
    batch(() => {
      before?.actions?.hide();
      shown.set(next.number);
      next.actions?.show();
    });
    // The launcher opens the folder that was last on screen.
    void Promise.resolve(next.host.remember?.()).catch(() => {});
  }

  function drop(item: LoadedWorkspace) {
    loaded.set(untracked(loaded).filter((other) => other !== item));
    void Promise.resolve(item.host.close?.()).catch(() => {});
  }

  /** Ends a loaded workspace that is not on screen. Its terminals and agents go on at the daemon. */
  async function unload(item: LoadedWorkspace) {
    await item.actions?.prepareToUnload();
    await writes;
    if (untracked(shown) !== item.number) drop(item);
  }

  async function makeRoom() {
    const spare = leastRecent(untracked(loaded), untracked(shown), MAX_LOADED);
    // One with an edit that can't be left stays loaded.
    for (const item of spare) await unload(item).catch(() => {});
  }

  const setMachines = (next: string[]) => {
    machines.set(next);
    return state.change((json) => updateMachinesDoc(json, next));
  };

  return {
    loaded,
    shown,
    saved,
    opening,
    machines,
    recent,
    picker,
    roster,
    agentScope,
    /** Changes the scope for the whole window, and keeps it. */
    setAgentScope(scope: AgentListScope) {
      agentScope.set(scope);
      void state.change((json) => updateAgentScopeDoc(json, scope)).catch(() => {});
    },
    state,
    clientConfig,
    welcome,
    checkUpdates,
    updates,
    sshQuestions,
    find,
    show,
    /** The workspace on screen. */
    front,

    /** The `App` of a loaded workspace says what it can do, and takes it back when it ends. */
    register(item: LoadedWorkspace, actions: WorkspaceActions | null) {
      item.actions = actions;
      arrivals.set(untracked(arrivals) + 1);
    },

    /** The connection to a machine: that of its workspaces that are loaded, or null without one. */
    connection(machine: string): ConnectionState | null {
      arrivals();
      const states = loaded().flatMap(({ actions }) => {
        const target = actions?.target() ?? null;
        return actions && target !== null && machineOf(target) === machine ? [actions.state()] : [];
      });
      return states.find((one) => one === "connected") ?? states[0] ?? null;
    },

    /** Keeps a machine in the list, with or without a workspace. */
    async addMachine(machine: string) {
      if (machine && !untracked(machines).includes(machine)) await setMachines([...untracked(machines), machine]);
    },

    /** Takes a machine and its workspaces off the list. Nothing changes on the machine. */
    async removeMachine(machine: string) {
      const gone = untracked(saved).filter((item) => machineOf(item.target) === machine);
      saved.set(untracked(saved).filter((item) => machineOf(item.target) !== machine));
      await setMachines(untracked(machines).filter((item) => item !== machine));
      for (const item of gone) {
        const there = find(item.target);
        if (there && there.number !== untracked(shown)) await unload(there);
      }
      await state.change((json) => updateWorkspaceRailDoc(json, untracked(saved)));
    },

    /** Shows `target` if it is loaded. */
    showLoaded(target: string): boolean {
      const item = find(target);
      if (item) show(item);
      return item !== undefined;
    },

    /**
     * Opens `target` beside the workspaces that are loaded and shows it. The
     * one on screen stays as it is until the folder is there, also when its
     * machine has a daemon that has to be replaced first.
     */
    async open(target: string, approveUpgrade: boolean): Promise<{ upgrade: DaemonUpgrade } | null> {
      const next = load(++numbers, null);
      opening.set(target);
      try {
        const answer: OpenedWorkspace | { upgrade: DaemonUpgrade } = JSON.parse(await next.host.openTarget(target, approveUpgrade));
        if ("upgrade" in answer) {
          void Promise.resolve(next.host.close?.()).catch(() => {});
          return answer;
        }
        const canonical = workspaceTargetString(answer.root, answer.host);
        if (!sameTarget(canonical, target)) {
          // The folder may be listed already, by the name that its machine gives it.
          const listed = saved().some((entry) => sameTarget(entry.target, canonical));
          saved.set(saved().flatMap((entry) => (!sameTarget(entry.target, target) ? [entry] : listed ? [] : [{ ...entry, target: canonical }])));
        }
        const known = find(canonical);
        if (known) {
          void Promise.resolve(next.host.close?.()).catch(() => {});
          show(known);
          return null;
        }
        next.opened = answer;
        batch(() => {
          loaded.set([...loaded(), next]);
          show(next);
        });
        void makeRoom();
        return null;
      } catch (failure) {
        void Promise.resolve(next.host.close?.()).catch(() => {});
        throw failure;
      } finally {
        opening.set(null);
      }
    },

    /** Ends the workspace `target` if it is loaded and not on screen. */
    async forget(target: string) {
      const item = find(target);
      if (item && item.number !== untracked(shown)) await unload(item);
    },

    saveList: () => state.change((json) => updateWorkspaceRailDoc(json, untracked(saved))),

    /**
     * Whether `item` tries by itself to reach its machine again. One does it
     * for all of them, the one on screen if it can, so that a password or a
     * code is asked once. The others follow when the machine answers.
     */
    leads(item: LoadedWorkspace): boolean {
      const machine = item.actions?.machine() ?? null;
      const there = untracked(loaded).filter((other) => machine !== null && other.actions?.machine() === machine);
      if (there.some((other) => other !== item && other.actions?.state() === "connected")) return true;
      const first = there.find((other) => other.number === untracked(shown))
        ?? there.reduce((one, other) => (other.lastShown > one.lastShown ? other : one), item);
      return first === item;
    },

    /** The workspaces that are loaded besides `item`. */
    others(item: LoadedWorkspace): Array<{ target: string; actions: WorkspaceActions }> {
      arrivals();
      return loaded().flatMap((other) => {
        const target = other.actions?.target() ?? null;
        return other !== item && other.actions && target !== null ? [{ target, actions: other.actions }] : [];
      });
    },

    /** The other loaded workspaces on the machine of `item`. */
    neighbours(item: LoadedWorkspace): WorkspaceActions[] {
      const machine = item.actions?.machine() ?? null;
      return untracked(loaded).flatMap((other) => other !== item && other.actions && other.actions.machine() === machine ? [other.actions] : []);
    },
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;

/** The sidebar view that a workspace had while it was on screen. */
export function keptView(): { leave: () => void; come: () => void } {
  let view = untracked(activeView);
  return { leave: () => { view = untracked(activeView); }, come: () => activeView.set(view) };
}

