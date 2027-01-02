import { isAbsolutePath } from "./absolutePath";
export interface ClientCommandOpen {
  type: "open";
  path: string;
  line: number | null;
  column: number | null;
  wait: boolean;
}

/** `outpost open <folder>`: a folder on this host to add to the window's workspaces and show. */
export interface ClientCommandOpenFolder {
  type: "open_folder";
  path: string;
}

export interface ClientCommandRunAction {
  type: "run_action";
  action: string;
}

export interface ClientCommandShowBuffer {
  type: "show_buffer";
  title: string;
  text: string;
}

export interface ClientCommandOpenUrl {
  type: "open_url";
  url: string;
}

/** `outpost block new … --show` or `--beside`: a terminal or agent session to show in the dock. */
export interface ClientCommandShowBlock {
  type: "show_block";
  id: string;
  /** The block to open it beside, such as the caller's own `OUTPOST_BLOCK`. */
  beside: string | null;
}

/** `outpost block call` on a block this window serves (see blocks/windowBlocks.ts). */
export interface ClientCommandBlockCall {
  type: "block_call";
  id: string;
  method: string;
  args: Record<string, unknown>;
}

export type ClientCommand = ClientCommandOpen | ClientCommandOpenFolder | ClientCommandRunAction | ClientCommandShowBuffer | ClientCommandOpenUrl | ClientCommandShowBlock | ClientCommandBlockCall;

/** A daemon block id a window can show: `terminal:<id>`, `agent:<id>` or a package block's `<package>/<kind>:<n>`. */
export function isShowableBlockId(id: string): boolean {
  return /^(terminal|agent):[A-Za-z0-9._-]{1,128}$/.test(id) || /^[a-z][a-z0-9._-]{0,127}\/[a-z][a-z0-9-]{0,31}:[0-9]{1,12}$/.test(id);
}

/** Whether `url` is a web link the window may offer to open: http or https only. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(url) && url.length <= 8192;
}

export interface QueuedClientCommand {
  id: number;
  command: ClientCommand;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalLine(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  throw new Error("Invalid client commands");
}

function parseCommand(value: unknown): ClientCommand {
  if (!isRecord(value) || typeof value.type !== "string") throw new Error("Invalid client commands");
  if (value.type === "open") {
    if (typeof value.path !== "string" || value.path.length === 0) throw new Error("Invalid client commands");
    if (value.wait != null && typeof value.wait !== "boolean") throw new Error("Invalid client commands");
    return {
      type: "open",
      path: value.path,
      line: optionalLine(value.line),
      column: optionalLine(value.column),
      wait: value.wait === true,
    };
  }
  if (value.type === "open_folder") {
    if (typeof value.path !== "string" || !isAbsolutePath(value.path)) throw new Error("Invalid client commands");
    return { type: "open_folder", path: value.path };
  }
  if (value.type === "run_action") {
    if (typeof value.action !== "string" || value.action.length === 0) throw new Error("Invalid client commands");
    return { type: "run_action", action: value.action };
  }
  if (value.type === "show_buffer") {
    if (typeof value.title !== "string" || typeof value.text !== "string") throw new Error("Invalid client commands");
    return { type: "show_buffer", title: value.title, text: value.text };
  }
  if (value.type === "open_url") {
    if (typeof value.url !== "string" || !isWebUrl(value.url)) throw new Error("Invalid client commands");
    return { type: "open_url", url: value.url };
  }
  if (value.type === "show_block") {
    if (typeof value.id !== "string" || !isShowableBlockId(value.id)) throw new Error("Invalid client commands");
    const beside = typeof value.beside === "string" && isShowableBlockId(value.beside) ? value.beside : null;
    return { type: "show_block", id: value.id, beside };
  }
  if (value.type === "block_call") {
    if (typeof value.id !== "string" || value.id.length === 0 || value.id.length > 4200) throw new Error("Invalid client commands");
    if (typeof value.method !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(value.method)) throw new Error("Invalid client commands");
    const args = isRecord(value.args) ? value.args : {};
    return { type: "block_call", id: value.id, method: value.method, args };
  }
  throw new Error("Invalid client commands");
}

/** What the workspace at `root` calls a file: relative to it, and by the full path when it is outside. `path` may start with `..`. */
export function fileOfWorkspace(root: string, path: string): string {
  const full = path.startsWith("../") ? normalizeAbsolutePath(`${root}/${path}`) ?? path : path;
  return pathInsideWorkspace(root, full) ?? full;
}

/** Workspace-relative path when `absolutePath` is a file inside `root`; otherwise null. */
export function pathInsideWorkspace(root: string, absolutePath: string): string | null {
  const base = normalizeAbsolutePath(root);
  const target = normalizeAbsolutePath(absolutePath);
  if (!base || !target || target === base) return null;
  const prefix = base === "/" ? "/" : `${base}/`;
  if (!target.startsWith(prefix)) return null;
  const relative = target.slice(prefix.length);
  return relative.length > 0 ? relative : null;
}

function normalizeAbsolutePath(path: string): string | null {
  const unified = path.replace(/\\/g, "/").trim();
  if (!unified) return null;
  const windows = /^[A-Za-z]:/.test(unified);
  if (!windows && !unified.startsWith("/")) return null;
  const drive = windows ? unified.slice(0, 2) : "";
  const rest = windows ? unified.slice(2) : unified;
  if (windows && !rest.startsWith("/")) return null;
  const parts: string[] = [];
  for (const part of rest.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (windows) return `${drive}/${parts.join("/")}`;
  return `/${parts.join("/")}`;
}

/** Command palette entry with this action id, if the palette lists it. */
export function lookupCommand<T extends { id: string }>(commands: readonly T[], action: string): T | undefined {
  return commands.find((command) => command.id === action);
}

export const VIRTUAL_BUFFER_PREFIX = "outpost: ";

export function isVirtualBufferPath(path: string): boolean {
  return path.startsWith(VIRTUAL_BUFFER_PREFIX);
}

/** Tab path titled `outpost: ${title}`, unique among `taken`. */
export function virtualBufferPath(title: string, taken: readonly string[]): string {
  const base = `${VIRTUAL_BUFFER_PREFIX}${title}`;
  if (!taken.includes(base)) return base;
  let index = 2;
  while (taken.includes(`${base} (${index})`)) index += 1;
  return `${base} (${index})`;
}

export function parseClientCommands(raw: string): QueuedClientCommand[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid client commands");
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.commands)) throw new Error("Invalid client commands");
  if (parsed.type != null && parsed.type !== "client_commands") throw new Error("Invalid client commands");
  return parsed.commands.map((item) => {
    if (!isRecord(item) || typeof item.id !== "number" || !Number.isInteger(item.id) || item.id < 0) {
      throw new Error("Invalid client commands");
    }
    return { id: item.id, command: parseCommand(item.command) };
  });
}
