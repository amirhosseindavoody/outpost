/** OSC sequences read from a PTY byte stream before the terminal draws them. */
import { isAbsolutePath } from "./absolutePath";
import { parseActivity, type Activity } from "./state/activity";

export const OSC52_MAX_BYTES = 256 * 1024;
const OSC_PENDING_LIMIT = 400 * 1024;
const TITLE_LIMIT = 120;

export type OscAction =
  | { type: "title"; title: string }
  | { type: "clipboard"; text: string }
  | { type: "cwd"; path: string }
  | { type: "activity"; activity: Activity; message?: string }
  | { type: "resume"; command: string; cwd?: string };

export type OscScan = {
  visible: string;
  actions: OscAction[];
  pending: string;
};

export function decodeBase64(input: string): Uint8Array | undefined {
  const cleaned = input.replace(/\s+/g, "");
  if (!cleaned || cleaned === "?" || /[^A-Za-z0-9+/=_-]/.test(cleaned)) return;
  const normalized = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  if (normalized.length % 4 === 1) return;
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const bytes = new Uint8Array(Math.floor((padded.length * 3) / 4));
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = 0;
  for (let i = 0; i < padded.length; i += 4) {
    const values = [0, 1, 2, 3].map((offset) => {
      const char = padded[i + offset];
      return char === "=" ? 0 : table.indexOf(char);
    });
    if (values.some((value) => value < 0)) return;
    const group = (values[0] << 18) | (values[1] << 12) | (values[2] << 6) | values[3];
    bytes[out++] = (group >> 16) & 0xff;
    if (padded[i + 2] !== "=") bytes[out++] = (group >> 8) & 0xff;
    if (padded[i + 3] !== "=") bytes[out++] = group & 0xff;
  }
  return bytes.slice(0, out);
}

function utf8Text(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\u0000")) return;
    return text;
  } catch {
    return;
  }
}

export function sanitizeOscTitle(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim()
    // Windows names a console after its program: "Administrator: C:\…\pwsh.exe".
    .replace(/^(?:[^:\\]+: )?[A-Za-z]:\\(?:[^\\]+\\)*([^\\]+)\.exe$/i, "$1");
  return cleaned.length > TITLE_LIMIT ? cleaned.slice(0, TITLE_LIMIT) : cleaned;
}

/** Parse an OSC 7 file URL into an absolute path. */
export function parseOsc7Path(payload: string): string | undefined {
  const text = payload.trim();
  const match = /^file:(?:\/\/([^/?#]*))?(\/[^?#]*)/i.exec(text);
  if (!match) return;
  let path = match[2];
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  if (!isAbsolutePath(path) || path.includes("\0") || path.includes("\n") || path.includes("\r")) return;
  return path;
}

/**
 * OSC 7501, the program status protocol: `OSC 7501 ; <state> [; <message>] ST`,
 * or the same as `state=<state>;message=<text>` pairs. The state is idle,
 * working, blocked, done or error; anything else is ignored.
 */
export function parseOsc7501(rest: string): OscAction | undefined {
  const parts = rest.split(";");
  let state: string | undefined;
  let message: string | undefined;
  const loose: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf("=");
    const key = eq < 0 ? "" : part.slice(0, eq).trim().toLowerCase();
    if (key === "state" || key === "status") state = part.slice(eq + 1);
    else if (key === "message" || key === "msg" || key === "text") message = part.slice(eq + 1);
    else loose.push(part);
  }
  if (state === undefined) state = loose.shift();
  if (message === undefined && loose.length) message = loose.join(";");
  const activity = parseActivity(state ?? "");
  if (!activity) return;
  const text = message === undefined ? "" : sanitizeOscTitle(message);
  return text ? { type: "activity", activity, message: text } : { type: "activity", activity };
}

export const RESUME_COMMAND_LIMIT = 1024;

/**
 * OSC 7577, the program resume protocol: `OSC 7577 ; [cwd=<dir> ;] <command> ST`.
 * A program registers the command that brings it back after its shell is
 * lost, for example when the daemon restarts; an empty command clears it.
 * Outpost offers the command again in the new shell and runs it only when
 * the user presses Resume, because any output, even a file shown with cat,
 * can carry this sequence.
 */
export function parseOsc7577(rest: string): OscAction | undefined {
  let body = rest;
  let cwd: string | undefined;
  if (/^cwd=/i.test(body)) {
    const split = body.indexOf(";");
    const value = split < 0 ? body.slice(4) : body.slice(4, split);
    body = split < 0 ? "" : body.slice(split + 1);
    if (!isAbsolutePath(value) || /[\u0000-\u001f\u007f]/.test(value) || value.length > 1024) return;
    cwd = value;
  }
  if (/^(cmd|command)=/i.test(body)) body = body.slice(body.indexOf("=") + 1);
  const command = body.trim();
  if (command.length > RESUME_COMMAND_LIMIT || /[\u0000-\u001f\u007f]/.test(command)) return;
  return cwd ? { type: "resume", command, cwd } : { type: "resume", command };
}

function interpretOsc(body: string): OscAction | undefined {
  const split = body.indexOf(";");
  const code = (split < 0 ? body : body.slice(0, split)).trim();
  const rest = split < 0 ? "" : body.slice(split + 1);
  if (code === "0" || code === "2") return { type: "title", title: sanitizeOscTitle(rest) };
  if (code === "7") {
    const path = parseOsc7Path(rest);
    return path ? { type: "cwd", path } : undefined;
  }
  if (code === "7501") return parseOsc7501(rest);
  if (code === "7577") return parseOsc7577(rest);
  if (code !== "52") return;
  const targetSplit = rest.indexOf(";");
  const payload = targetSplit < 0 ? rest : rest.slice(targetSplit + 1);
  if (payload.trim() === "?") return;
  const bytes = decodeBase64(payload);
  if (!bytes || bytes.length > OSC52_MAX_BYTES) return;
  const text = utf8Text(bytes);
  return text === undefined ? undefined : { type: "clipboard", text };
}

/** Remove complete OSC sequences and report title, clipboard, directory and activity actions. */
export function scanTerminalOsc(pending: string, chunk: string): OscScan {
  const input = pending + chunk;
  let visible = "";
  const actions: OscAction[] = [];
  let index = 0;
  while (index < input.length) {
    const esc = input.indexOf("\x1b", index);
    if (esc < 0) {
      visible += input.slice(index);
      return { visible, actions, pending: "" };
    }
    visible += input.slice(index, esc);
    if (esc + 1 >= input.length) return { visible, actions, pending: "\x1b" };
    if (input[esc + 1] !== "]") {
      visible += "\x1b";
      index = esc + 1;
      continue;
    }
    let cursor = esc + 2;
    let closed = false;
    while (cursor < input.length) {
      if (cursor - esc > OSC_PENDING_LIMIT) {
        index = cursor;
        closed = true;
        break;
      }
      if (input[cursor] === "\x07") {
        const action = interpretOsc(input.slice(esc + 2, cursor));
        if (action) actions.push(action);
        index = cursor + 1;
        closed = true;
        break;
      }
      if (input[cursor] === "\x1b") {
        if (cursor + 1 >= input.length) return { visible, actions, pending: input.slice(esc) };
        if (input[cursor + 1] === "\\") {
          const action = interpretOsc(input.slice(esc + 2, cursor));
          if (action) actions.push(action);
          index = cursor + 2;
          closed = true;
          break;
        }
      }
      cursor++;
    }
    if (!closed) return { visible, actions, pending: input.slice(esc) };
  }
  return { visible, actions, pending: "" };
}
