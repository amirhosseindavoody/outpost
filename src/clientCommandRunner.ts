import { effect, signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import { lookupCommand, parseClientCommands, pathInsideWorkspace, type QueuedClientCommand } from "./clientCommands";
import { isDisconnectError } from "./session";
import type { FileLocation } from "./terminal/locations";
import { watchWorkspaceEvents, workspaceEventsAvailable } from "./workspaceEvents";

/// What the client command runner needs from the window that owns it.
export type ClientCommandHost = {
  connected(): boolean;
  /// Changes when the window opens another workspace, which restarts command ids.
  generation(): number;
  root(): string | null;
  openFile(path: string, location?: FileLocation): Promise<unknown>;
  isFileOpen(path: string): boolean;
  /// Adds a folder on this host to the window's workspaces and shows it.
  openFolder(path: string): Promise<unknown>;
  /// The last error shown in the window, used as the result of a failed open.
  lastError(): string;
  actions(): readonly { id: string; run(): unknown }[];
  showText(title: string, text: string): void;
  /// Offers a web link from a terminal: resolves "opened", "copied" or "dismissed".
  offerUrl(url: string): Promise<string>;
  /// Shows a daemon block in the dock, beside another when it is there: resolves "shown".
  showBlock(id: string, beside: string | null): Promise<string>;
  /// Runs a call on a block this window serves: resolves the JSON result
  /// (`{"ok":true,"value":…}` or `{"ok":false,"error":"…"}`).
  callBlock(id: string, method: string, args: Record<string, unknown>): Promise<string>;
  focusWindow(): void;
  reportError(failure: unknown): void;
};

export type ClientCommandRunner = {
  /// Files that an `outpost open --wait` caller is waiting on.
  waitPaths(): string[];
  /// Tells waiting callers that the file was closed.
  finishWait(path: string): void;
  dispose(): void;
};

/// Runs commands that `outpost open`, `outpost run` and `outpost show` queue
/// on the daemon for this window. Commands arrive on the workspace event
/// stream, or by polling every 500 ms when the native module has no stream.
export function createClientCommandRunner(host: ClientCommandHost): ClientCommandRunner {
  let timer: number | undefined;
  let after = 0;
  let generation = -1;
  let epoch = 0;
  let busy = false;
  let queue: Promise<void> = Promise.resolve();
  let errorReported = false;
  let disposed = false;
  const waits = new Map<string, number[]>();
  const waitPaths = signal<string[]>([]);

  function rememberWait(path: string, id: number) {
    const ids = waits.get(path) ?? [];
    ids.push(id);
    waits.set(path, ids);
    if (!waitPaths().includes(path)) waitPaths.set([...waitPaths(), path]);
  }

  function finishWait(path: string) {
    const ids = waits.get(path);
    if (!ids?.length) return;
    waits.delete(path);
    waitPaths.set(waitPaths().filter((item) => item !== path));
    for (const id of ids) void complete(id, "closed");
  }

  function reportError(failure: unknown) {
    if (disposed || errorReported) return;
    errorReported = true;
    host.reportError(failure);
  }

  async function complete(id: number, result: string) {
    try {
      await WorkspaceHost.clientCommandDone(id, result);
    } catch (failure) {
      reportError(failure);
    }
  }

  async function handle(item: QueuedClientCommand) {
    const { id, command } = item;
    try {
      if (command.type === "open") {
        const root = host.root();
        const relative = root ? pathInsideWorkspace(root, command.path) : null;
        if (!root || !relative) {
          await complete(id, "outside workspace");
          return;
        }
        const location = command.line == null ? undefined : {
          path: relative,
          line: command.line,
          ...(command.column == null ? {} : { column: command.column }),
        };
        await host.openFile(relative, location);
        if (!host.isFileOpen(relative)) {
          await complete(id, host.lastError() || "open failed");
          return;
        }
        host.focusWindow();
        if (command.wait) rememberWait(relative, id);
        else await complete(id, "opened");
        return;
      }
      if (command.type === "open_folder") {
        // The window leaves this workspace's connection, so it answers first.
        await complete(id, "opened");
        host.focusWindow();
        await host.openFolder(command.path);
        return;
      }
      if (command.type === "run_action") {
        const match = lookupCommand(host.actions(), command.action);
        if (!match) {
          await complete(id, "unknown action");
          return;
        }
        await match.run();
        await complete(id, "ran");
        return;
      }
      if (command.type === "open_url") {
        await complete(id, await host.offerUrl(command.url));
        return;
      }
      if (command.type === "show_block") {
        await complete(id, await host.showBlock(command.id, command.beside));
        return;
      }
      if (command.type === "block_call") {
        await complete(id, await host.callBlock(command.id, command.method, command.args));
        return;
      }
      host.showText(command.title, command.text);
      await complete(id, "shown");
    } catch (failure) {
      reportError(failure);
      const message = failure instanceof Error ? failure.message : String(failure);
      await complete(id, message);
    }
  }

  async function runBatch(batch: number, raw: string) {
    if (disposed || batch !== epoch || !host.connected()) return;
    const queued = parseClientCommands(raw);
    errorReported = false;
    for (const item of queued) {
      if (batch !== epoch || !host.connected()) return;
      if (item.id <= after) continue;
      after = item.id;
      await handle(item);
    }
  }

  async function poll(batch: number) {
    if (busy || batch !== epoch || disposed) return;
    if (typeof WorkspaceHost.clientCommandPoll !== "function") return;
    busy = true;
    try {
      await runBatch(batch, await WorkspaceHost.clientCommandPoll(after));
    } catch (failure) {
      if (batch === epoch) reportError(failure);
    } finally {
      busy = false;
    }
  }

  /// Pushed commands run one batch at a time, in the order they arrive.
  function receive(batch: number, raw: string) {
    queue = queue
      .then(() => runBatch(batch, raw))
      .catch((failure) => {
        if (batch === epoch) reportError(failure);
      });
  }

  effect(() => {
    const connected = host.connected();
    const current = host.generation();
    const root = host.root() ?? "";
    clearTimeout(timer);
    timer = undefined;
    const batch = ++epoch;
    // A dropped connection ends the errors of the old one, so the next
    // connection can report its own.
    if (!connected) errorReported = false;
    if (!connected || !root) return;
    if (generation !== current) {
      generation = current;
      after = 0;
      errorReported = false;
    }
    if (workspaceEventsAvailable()) {
      return watchWorkspaceEvents({
        commands: (raw) => receive(batch, raw),
        commandsAfter: () => after,
        error: (failure) => {
          if (batch !== epoch || !host.connected()) return;
          // A lost stream always goes to the window, which reconnects; only
          // command failures are reported once.
          if (isDisconnectError(failure)) host.reportError(failure);
          else reportError(failure);
        },
      });
    }
    const tick = () => {
      void poll(batch);
      timer = setTimeout(tick, 500);
    };
    tick();
  });

  return {
    waitPaths,
    finishWait,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
