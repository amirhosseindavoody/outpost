import { signal, type Signal } from "nsh";
import type { AgentEvent } from "./agentTranscript";
import type { Host } from "./host";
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
 * commands. One loop per workspace waits for them and fans them out, so panels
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

/** One workspace's events, and who listens to them. */
type Stream = {
  listeners: Set<WorkspaceEventListener>;
  running: boolean;
  lspSeen: number;
  ptysSeen: number;
  agentsSeen: number;
  blocksSeen: number;
  /** Turns false when the native module cannot stream, so listeners poll instead. */
  supported: Signal<boolean>;
  watched: Signal<boolean>;
};

const streams = new WeakMap<Host, Stream>();

function streamOf(host: Host): Stream {
  const known = streams.get(host);
  if (known) return known;
  const stream: Stream = { listeners: new Set(), running: false, lspSeen: 0, ptysSeen: 0, agentsSeen: 0, blocksSeen: 0, supported: signal(true), watched: signal(false) };
  streams.set(host, stream);
  return stream;
}

/**
 * Whether the daemon reports every change in the workspace's folders. While it
 * is false (an older host, too many folders, no connection) panels check for
 * changes themselves.
 */
export function workspaceFilesWatched(host: Host): boolean {
  return streamOf(host).watched();
}

/**
 * Whether the window gets pushed events. Effects that read this rerun and
 * switch to polling when a wait fails for a reason other than a lost
 * connection, such as a host without a daemon event stream.
 */
export function workspaceEventsAvailable(host: Host): boolean {
  return streamOf(host).supported() && typeof host.workspaceEventsNext === "function";
}

/** Starts delivering events to `listener` until the returned function runs. */
export function watchWorkspaceEvents(host: Host, listener: WorkspaceEventListener): () => void {
  const stream = streamOf(host);
  stream.listeners.add(listener);
  if (workspaceEventsAvailable(host)) void run(host, stream);
  return () => {
    stream.listeners.delete(listener);
  };
}

function commandsAfter(stream: Stream): number {
  let after = 0;
  for (const listener of stream.listeners) after = Math.max(after, listener.commandsAfter?.() ?? 0);
  return after;
}

async function run(host: Host, stream: Stream) {
  if (stream.running) return;
  stream.running = true;
  try {
    while (stream.listeners.size) {
      let pushed: Pushed;
      try {
        pushed = JSON.parse(await host.workspaceEventsNext(stream.lspSeen, stream.ptysSeen, commandsAfter(stream), waitMs));
      } catch (failure) {
        stream.watched.set(false);
        if (String(failure).includes("Open a workspace first")) {
          // The window listens before its workspace is open. That takes a moment, and says nothing about the stream.
          await new Promise((resolve) => setTimeout(resolve, openingMs));
          continue;
        }
        if (!isDisconnectError(failure)) {
          // Poll for a while, then try the stream again.
          stream.supported.set(false);
          setTimeout(() => stream.supported.set(true), unsupportedMs);
          return;
        }
        for (const listener of [...stream.listeners]) listener.error?.(failure);
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        continue;
      }
      const lspChanged = pushed.lsp !== stream.lspSeen || Boolean(pushed.lsp_installs?.length);
      const ptysChanged = pushed.ptys !== stream.ptysSeen;
      const agents = typeof pushed.agents === "number" ? pushed.agents : stream.agentsSeen;
      const agentEvents = Array.isArray(pushed.agent_events) ? pushed.agent_events : [];
      const agentsChanged = agents !== stream.agentsSeen;
      const blocks = typeof pushed.blocks === "number" ? pushed.blocks : stream.blocksSeen;
      const blocksChanged = blocks !== stream.blocksSeen;
      stream.blocksSeen = blocks;
      stream.lspSeen = pushed.lsp;
      stream.ptysSeen = pushed.ptys;
      stream.agentsSeen = agents;
      if (typeof pushed.files_watched === "boolean") stream.watched.set(pushed.files_watched);
      const commands = pushed.commands.length ? JSON.stringify({ commands: pushed.commands }) : null;
      for (const listener of [...stream.listeners]) {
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
    stream.running = false;
  }
}
