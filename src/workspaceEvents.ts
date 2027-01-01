import { signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import type { AgentEvent } from "./agentTranscript";
import { isDisconnectError } from "./session";
import type { FileChange } from "./state/fileChanges";

export type LspInstallStatus = {
  server: string;
  version: string;
  stage: "downloading" | "verifying" | "extracting" | "ready" | "failed";
  error?: string;
};

/**
 * Workspace events pushed by the daemon over the window's event stream:
 * language server activity, changes to the workspace PTY list, and client
 * commands. One loop per window waits for them and fans them out, so panels
 * react to changes instead of polling the daemon on a timer.
 */
export type WorkspaceEventListener = {
  /** A language server published something, such as diagnostics. */
  lsp?: () => void;
  lspInstalls?: (statuses: readonly LspInstallStatus[]) => void;
  /** A workspace PTY was started, closed, or exited. */
  ptys?: () => void;
  /** A structured agent session was added, removed, or changed status. */
  agents?: () => void;
  /** A package block started, stopped, or pushed a view, title or activity. */
  blocks?: () => void;
  /** Files, folders or the repository changed on the workspace's disk. */
  files?: (change: FileChange) => void;
  /** Transcript events pushed since the previous wait. The caller dedupes by `seq`. */
  agentEvents?: (events: readonly AgentEvent[]) => void;
  /** Client commands as `{"commands": [...]}`, the shape of `clientCommandPoll`. */
  commands?: (raw: string) => void;
  /** The last client command this listener has handled. */
  commandsAfter?: () => number;
  /** The wait failed, for example because the connection dropped. */
  error?: (failure: unknown) => void;
};

type Pushed = {
  lsp: number;
  lsp_installs?: LspInstallStatus[];
  ptys: number;
  commands: unknown[];
  agents?: number;
  agent_events?: AgentEvent[];
  blocks?: number;
  files?: FileChange | null;
  files_watched?: boolean | null;
};

/** How long one wait lasts before the loop asks again. */
const waitMs = 15000;
/** Pause after a failed wait, so a dropped connection is not hammered. */
const retryMs = 1000;
/** Pause while the window opens its workspace. */
const openingMs = 200;
/** How long listeners poll after the stream failed for another reason. */
const unsupportedMs = 30000;

const listeners = new Set<WorkspaceEventListener>();
let running = false;
let lspSeen = 0;
let ptysSeen = 0;
let agentsSeen = 0;
let blocksSeen = 0;
/** Turns false when the native module cannot stream, so listeners poll instead. */
const supported = signal(true);
const watched = signal(false);

/**
 * Whether the daemon reports every change in the workspace's folders. While it
 * is false (an older host, too many folders, no connection) panels check for
 * changes themselves.
 */
export function workspaceFilesWatched(): boolean {
  return watched();
}

/**
 * Whether the window gets pushed events. Effects that read this rerun and
 * switch to polling when a wait fails for a reason other than a lost
 * connection, such as a host without a daemon event stream.
 */
export function workspaceEventsAvailable(): boolean {
  return supported() && typeof WorkspaceHost.workspaceEventsNext === "function";
}

/** Starts delivering events to `listener` until the returned function runs. */
export function watchWorkspaceEvents(listener: WorkspaceEventListener): () => void {
  listeners.add(listener);
  if (workspaceEventsAvailable()) void run();
  return () => {
    listeners.delete(listener);
  };
}

function commandsAfter(): number {
  let after = 0;
  for (const listener of listeners) after = Math.max(after, listener.commandsAfter?.() ?? 0);
  return after;
}

async function run() {
  if (running) return;
  running = true;
  try {
    while (listeners.size) {
      let pushed: Pushed;
      try {
        pushed = JSON.parse(await WorkspaceHost.workspaceEventsNext(lspSeen, ptysSeen, commandsAfter(), waitMs));
      } catch (failure) {
        watched.set(false);
        if (String(failure).includes("Open a workspace first")) {
          // The window listens before its workspace is open. That takes a moment, and says nothing about the stream.
          await new Promise((resolve) => setTimeout(resolve, openingMs));
          continue;
        }
        if (!isDisconnectError(failure)) {
          // Poll for a while, then try the stream again.
          supported.set(false);
          setTimeout(() => supported.set(true), unsupportedMs);
          return;
        }
        for (const listener of [...listeners]) listener.error?.(failure);
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        continue;
      }
      const lspChanged = pushed.lsp !== lspSeen || Boolean(pushed.lsp_installs?.length);
      const ptysChanged = pushed.ptys !== ptysSeen;
      const agents = typeof pushed.agents === "number" ? pushed.agents : agentsSeen;
      const agentEvents = Array.isArray(pushed.agent_events) ? pushed.agent_events : [];
      const agentsChanged = agents !== agentsSeen;
      const blocks = typeof pushed.blocks === "number" ? pushed.blocks : blocksSeen;
      const blocksChanged = blocks !== blocksSeen;
      blocksSeen = blocks;
      lspSeen = pushed.lsp;
      ptysSeen = pushed.ptys;
      agentsSeen = agents;
      if (typeof pushed.files_watched === "boolean") watched.set(pushed.files_watched);
      const commands = pushed.commands.length ? JSON.stringify({ commands: pushed.commands }) : null;
      for (const listener of [...listeners]) {
        if (pushed.lsp_installs?.length) listener.lspInstalls?.(pushed.lsp_installs);
        if (lspChanged) listener.lsp?.();
        if (ptysChanged) listener.ptys?.();
        if (agentsChanged) listener.agents?.();
        if (blocksChanged) listener.blocks?.();
        if (pushed.files) listener.files?.(pushed.files);
        if (agentEvents.length) listener.agentEvents?.(agentEvents);
        if (commands) listener.commands?.(commands);
      }
    }
  } finally {
    running = false;
  }
}
