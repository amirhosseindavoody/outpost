// The changes the editor reports, kept until they are sent, so that the
// native module gets the edits and not the whole text. A log is used only when
// it leads from the text the daemon has to the text on screen; whatever else
// changed the text (a reload, a save policy, another window) makes it useless,
// and the whole text is sent as before.
import type { EditorEdit } from "nsh/base";
import { useHost } from "../host";

/** More edits than this are sent as one span, as replacing every match in a file makes them. */
const MAX_EDITS = 2000;

type Log = { from: string; to: string; changes: EditorEdit[][]; edits: number };

export function createEditLog() {
  const logs = new Map<string, Log>();
  /** Files whose text was sent as edits since it was last compared. */
  const unchecked = new Set<string>();

  /** The editor changed the text of `path` from `before` to `after` with `edits`. */
  function record(path: string, before: string, after: string, edits: EditorEdit[] | undefined) {
    let log = logs.get(path);
    if (log && log.to !== before) log = undefined;
    log ??= { from: before, to: before, changes: [], edits: 0 };
    if (!edits || log.edits + edits.length > MAX_EDITS) {
      logs.delete(path);
      return;
    }
    log.to = after;
    log.changes.push(edits);
    log.edits += edits.length;
    logs.set(path, log);
  }

  /** The changes that lead from `from` to `to` as JSON, or null. They are asked for once. */
  function take(path: string, from: string, to: string): string | null {
    const log = logs.get(path);
    logs.delete(path);
    if (!log || log.from !== from || log.to !== to) return null;
    unchecked.add(path);
    return JSON.stringify(log.changes);
  }

  return {
    record,
    take,
    /** Whether edits were sent since the last call. */
    check: (path: string) => unchecked.delete(path),
    drop(path: string) {
      logs.delete(path);
      unchecked.delete(path);
    },
  };
}

/** Sends the text of buffers to the workspace, as edits where they are known. */
export function createBufferSender() {
  const workspaceHost = useHost();
  const log = createEditLog();
  const native = typeof workspaceHost.edits?.send === "function";

  /** Makes `value` of the buffer whose text is `file.text`, and returns the buffer as JSON; its text may be left out. */
  async function send(file: { path: string; revision: number; text: string }, value: string): Promise<string> {
    const changes = native ? log.take(file.path, file.text, value) : null;
    const answer = changes === null ? "" : await workspaceHost.edits.send(file.path, file.revision, changes, value.length);
    return answer || workspaceHost.bufferEdit(file.path, file.revision, value);
  }

  return {
    record: log.record,
    drop: log.drop,
    send,
    /** Compares the text that edits made with the text on screen, before it goes to the disk. Returns the buffer when the text had to be sent. */
    async verify(file: { path: string; revision: number; text: string }): Promise<string | null> {
      if (!log.check(file.path) || await workspaceHost.edits.matches(file.path, file.revision, file.text)) return null;
      return workspaceHost.bufferEdit(file.path, file.revision, file.text);
    },
  };
}
