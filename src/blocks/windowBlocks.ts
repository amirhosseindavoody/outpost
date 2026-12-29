// The blocks this window serves itself, in the daemon's one registry. The
// daemon lists terminals, agent sessions, files and the workspace; the window
// adds what only it can answer for: files open in the editor, viewers, diffs,
// settings and the rest of the dock. It reports its kinds and open instances
// with `window_blocks`, and the daemon sends calls on them back as
// `block_call` client commands, so `outpost block call editor:src/main.rs
// selection` reaches this window.
//
// A block id is its dock id in the public shape `<kind>:<key>`:
//   src/main.rs          -> editor:src/main.rs
//   untitled:2           -> editor:untitled:2
//   view:data.csv        -> table:data.csv (the viewer's kind)
//   block:diff:<key>     -> diff:<key>
//   block:files:2        -> explorer:2
//   block:settings       -> settings
// Terminals, agent sessions and package blocks in the dock keep the
// daemon's own ids (terminal:3, agent:7), so the window doesn't report them.

import { WorkspaceHost } from "outpost-native";
import { VIEWER_PREFIX } from "./openers";

export type BlockMethod = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
};

export type BlockKindInfo = {
  kind: string;
  title: string;
  description: string;
  creatable: boolean;
  methods: BlockMethod[];
  /** Roles the kind fills for built-in features, such as `viewer` or `explorer`. */
  roles?: string[];
};

export type BlockInstance = { id: string; kind: string; title: string };

function object(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}

const DESCRIBED = object({
  id: { type: "string" },
  kind: { type: "string" },
  title: { type: "string" },
  path: { type: "string" },
  selected: { type: "boolean" },
});

const COMMON: BlockMethod[] = [
  { name: "describe", description: "What the block shows: its id, kind, title, file path and whether it is the selected tab.", input_schema: object({}), output_schema: DESCRIBED },
  { name: "focus", description: "Selects the block's tab in the dock.", input_schema: object({}), output_schema: object({ focused: { type: "boolean" } }) },
  { name: "close", description: "Closes the block's tab. A file with unsaved edits asks first in the window, so it may stay open.", input_schema: object({}), output_schema: object({ closed: { type: "boolean" } }) },
];

const POSITION = object({ line: { type: "integer" }, column: { type: "integer" } });

const EDITOR_METHODS: BlockMethod[] = [
  ...COMMON,
  {
    name: "text",
    description: "The buffer's text as the window has it, unsaved edits included (up to 1 MiB).",
    input_schema: object({}),
    output_schema: object({ text: { type: "string" }, dirty: { type: "boolean" }, revision: { type: "integer" }, truncated: { type: "boolean" } }),
  },
  {
    name: "selection",
    description: "The carets and selections, 1-based, with the selected text of each.",
    input_schema: object({}),
    output_schema: object({ selections: { type: "array", items: object({ anchor: POSITION, head: POSITION, text: { type: "string" } }) } }),
  },
  {
    name: "goto",
    description: "Selects the tab and moves the caret to a 1-based line and column.",
    input_schema: object({ line: { type: "integer" }, column: { type: "integer" } }, ["line"]),
    output_schema: object({ line: { type: "integer" }, column: { type: "integer" } }),
  },
  {
    name: "save",
    description: "Saves the buffer to its file.",
    input_schema: object({}),
    output_schema: object({ saved: { type: "boolean" } }),
  },
];

function kind(name: string, title: string, description: string, methods: BlockMethod[] = COMMON, roles: string[] = []): BlockKindInfo {
  return { kind: name, title, description, creatable: false, methods, ...(roles.length ? { roles } : {}) };
}

const EXPLORER_METHODS: BlockMethod[] = [
  ...COMMON,
  {
    name: "reveal",
    description: "Opens the tree down to a file or folder and selects it.",
    input_schema: object({ path: { type: "string", description: "Workspace-relative path." } }, ["path"]),
    output_schema: object({ revealed: { type: "string" } }),
  },
  {
    name: "selection",
    description: "The files and folders selected in the tree, workspace-relative.",
    input_schema: object({}),
    output_schema: object({ paths: { type: "array", items: { type: "string" } } }),
  },
];

/** Viewer openers and the kind of the blocks they open. */
export const VIEWER_KINDS: Readonly<Record<string, string>> = {
  "dev.outpost.table": "table",
  "dev.outpost.image": "image",
  "dev.outpost.hex": "hex",
  "dev.outpost.ansi": "ansi",
  "dev.outpost.archive": "archive",
  "dev.outpost.pdf": "pdf",
  "dev.outpost.word": "word",
  "dev.outpost.sheet": "sheet",
  "dev.outpost.large": "large",
};

const PLACE = { type: "string", description: "tab (default), right or below" };

const DOCK_METHODS: BlockMethod[] = [
  COMMON[0],
  {
    name: "list",
    description: "The dock's tabs in order, which is selected, and the blocks a swap took out of sight (still running).",
    input_schema: object({}),
    output_schema: object({ tabs: { type: "array" }, hidden: { type: "array" }, selected: { type: "string" } }),
  },
  {
    name: "open",
    description: "Shows a block in the dock: a file (editor:<path>), a terminal, an agent session or a package block. place is tab, right or below; beside is a block to open it next to.",
    input_schema: object({ id: { type: "string" }, place: PLACE, beside: { type: "string" } }, ["id"]),
    output_schema: object({ opened: { type: "string" } }),
  },
  {
    name: "focus",
    description: "Selects a block's tab.",
    input_schema: object({ id: { type: "string" } }, ["id"]),
    output_schema: object({ focused: { type: "boolean" } }),
  },
  {
    name: "close",
    description: "Closes a block's tab. Closing a package block's tab stops it.",
    input_schema: object({ id: { type: "string" } }, ["id"]),
    output_schema: object({ closed: { type: "boolean" } }),
  },
  {
    name: "swap",
    description: "Shows block id in the place of block into; into leaves the dock but keeps running, and a swap back (or open) shows it again.",
    input_schema: object({ id: { type: "string" }, into: { type: "string" } }, ["id", "into"]),
    output_schema: object({ shown: { type: "string" }, hidden: { type: "string" } }),
  },
];

export const WINDOW_KINDS: readonly BlockKindInfo[] = [
  kind("dock", "Dock", "The window's dock: list, open, focus, close and swap the blocks it shows.", DOCK_METHODS),
  kind("editor", "Editor", "A file or untitled buffer open in the text editor.", EDITOR_METHODS, ["viewer"]),
  kind("table", "Table", "A CSV or TSV file shown as a table.", COMMON, ["viewer"]),
  kind("image", "Image", "A picture.", COMMON, ["viewer"]),
  kind("hex", "Hex", "A file shown as bytes.", COMMON, ["viewer"]),
  kind("ansi", "Colored output", "Text with terminal color codes, such as a build log.", COMMON, ["viewer"]),
  kind("archive", "Archive", "A zip or tar archive shown as a folder.", COMMON, ["viewer"]),
  kind("pdf", "PDF", "The pages of a PDF file.", COMMON, ["viewer"]),
  kind("word", "Word document", "A Word document as text.", COMMON, ["viewer"]),
  kind("sheet", "Spreadsheet", "The sheets of an Excel file.", COMMON, ["viewer"]),
  kind("large", "Large file", "A file too large for the text editor, a stretch at a time.", COMMON, ["viewer"]),
  kind("preview", "Markdown preview", "A Markdown file drawn, following the editor's text as you type.", COMMON, ["preview"]),
  kind("diff", "Diff", "The changes to one file."),
  kind("changes", "Changes", "Every changed file of a comparison, one under the other."),
  kind("explorer", "Explorer", "A file tree: `explorer` is the sidebar's, `explorer:<n>` one opened in the dock.", EXPLORER_METHODS, ["explorer"]),
  kind("settings", "Settings", "The settings form."),
  kind("history", "Git history", "The repository's commits."),
  kind("replace", "Replace preview", "The changes a replace in files would make."),
  kind("activity", "Activity", "What terminals and agent sessions are doing."),
  kind("ports", "Ports", "The ports programs in the workspace listen on."),
];

/** Dock block kinds the window reports under their own name. */
const SAME_NAME = new Set(["diff", "changes", "preview", "settings", "history", "replace", "activity", "ports"]);

/**
 * The public block id of a dock id, or null when the dock id is the daemon's
 * (a terminal, agent session or package block) or not a block at all.
 * `viewerOpener` is the opener of a `view:` tab.
 */
export function blockIdOfDock(dockId: string, viewerOpener?: string | null): string | null {
  if (dockId.startsWith("block:")) {
    const rest = dockId.slice("block:".length);
    const colon = rest.indexOf(":");
    const kindName = colon < 0 ? rest : rest.slice(0, colon);
    const key = colon < 0 ? "" : rest.slice(colon + 1);
    if (kindName === "files") return key ? `explorer:${key}` : null;
    if (!SAME_NAME.has(kindName)) return null;
    return key ? `${kindName}:${key}` : kindName;
  }
  if (dockId.startsWith(VIEWER_PREFIX)) {
    const viewerKind = viewerOpener ? VIEWER_KINDS[viewerOpener] : undefined;
    return viewerKind ? `${viewerKind}:${dockId.slice(VIEWER_PREFIX.length)}` : null;
  }
  return dockId ? `editor:${dockId}` : null;
}

/** The public id of any dock id: a window block's, or the daemon's own id
 * for a terminal, agent session, package or extension block. */
export function publicIdOfDock(dockId: string, viewerOpener?: string | null): string | null {
  const own = blockIdOfDock(dockId, viewerOpener);
  if (own) return own;
  const match = /^block:(terminal|agent|pkg):(.+)$/.exec(dockId);
  if (!match) return null;
  return match[1] === "pkg" ? match[2] : `${match[1]}:${match[2]}`;
}

/** The dock id of any public block id, the reverse of {@link publicIdOfDock}. */
export function dockIdOfAny(id: string): string | null {
  const own = dockIdOfBlock(id);
  if (own) return own;
  const match = /^(terminal|agent):(.+)$/.exec(id);
  if (match) return `block:${match[1]}:${match[2]}`;
  if (/^[a-z][a-z0-9._-]*\/[a-z][a-z0-9-]*:[0-9]+$/.test(id)) return `block:pkg:${id}`;
  return null;
}

/** The dock id of a window block id, or null when it isn't one. */
export function dockIdOfBlock(id: string): string | null {
  const colon = id.indexOf(":");
  const kindName = colon < 0 ? id : id.slice(0, colon);
  const key = colon < 0 ? "" : id.slice(colon + 1);
  if (kindName === "editor") return key || null;
  if (Object.values(VIEWER_KINDS).includes(kindName)) return key ? VIEWER_PREFIX + key : null;
  if (kindName === "explorer") return key ? `block:files:${key}` : null;
  if (SAME_NAME.has(kindName)) return key ? `block:${kindName}:${key}` : `block:${kindName}`;
  return null;
}

export type DockTab = { dockId: string; title: string; viewerOpener?: string | null };

/** The window blocks of the dock's open tabs. */
export function windowBlockInstances(tabs: readonly DockTab[]): BlockInstance[] {
  const out: BlockInstance[] = [{ id: "dock", kind: "dock", title: "Dock" }, { id: "explorer", kind: "explorer", title: "Explorer" }];
  const seen = new Set<string>(["dock", "explorer"]);
  for (const tab of tabs) {
    const id = blockIdOfDock(tab.dockId, tab.viewerOpener);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const colon = id.indexOf(":");
    out.push({ id, kind: colon < 0 ? id : id.slice(0, colon), title: tab.title.slice(0, 500) });
  }
  return out;
}

type Native = { windowBlocks?: (report: string) => Promise<void> };

/** Reports the window's kinds and instances; older daemons don't take it. */
export async function reportWindowBlocks(blocks: BlockInstance[]): Promise<void> {
  const fn = (WorkspaceHost as unknown as Native).windowBlocks;
  if (typeof fn === "function") await fn(JSON.stringify({ kinds: WINDOW_KINDS, blocks }));
}

export type Position = { line: number; column: number };
export type Selection = { anchor: Position; head: Position };

/** What the window lets a call do; App supplies it from the editor. */
export type WindowBlockHost = {
  /** Whether the dock has this tab open. */
  isOpen(dockId: string): boolean;
  title(dockId: string): string;
  selected(): string | null;
  focus(dockId: string): void;
  /** Closes the tab; false when it stays open (unsaved edits ask first). */
  close(dockId: string): boolean;
  buffer(path: string): { text: string; dirty: boolean; revision: number } | null;
  /** 0-based positions, as the editor keeps them. */
  selections(path: string): Selection[];
  goto(path: string, line: number, column: number): void;
  save(path: string): Promise<boolean>;
  /** The dock's tabs as public ids, in order. */
  tabs(): Array<{ id: string; title: string }>;
  /** Blocks a swap took out of the dock, still running. */
  hidden(): Array<{ id: string; title: string }>;
  /** Shows a block by public id; resolves its id, or throws why not. */
  open(id: string, place: "tab" | "right" | "below", beside: string | null): Promise<string>;
  /** Shows `id` in `into`'s place; `into` keeps running out of sight. */
  swap(id: string, into: string): Promise<void>;
  /** Reveals `path` in an explorer: the sidebar's (null) or a dock tab's. */
  reveal(dockId: string | null, path: string): Promise<void>;
  /** The paths selected in an explorer: the sidebar's (null) or a dock tab's. */
  explorerSelection(dockId: string | null): string[];
};

const MAX_TEXT = 1024 * 1024;

function integer(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The text between two 0-based positions of `text`. */
export function textBetween(text: string, a: Position, b: Position): string {
  const lines = text.split("\n");
  const offset = (p: Position) => {
    let total = 0;
    for (let i = 0; i < p.line && i < lines.length; i += 1) total += lines[i].length + 1;
    return total + Math.min(p.column, lines[p.line]?.length ?? 0);
  };
  const [from, to] = [offset(a), offset(b)].sort((x, y) => x - y);
  return text.slice(from, to);
}

/** Runs a call on one of this window's blocks. Throws with a message for the caller. */
function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${name} must be a block id`);
  return value;
}

async function runDockCall(host: WindowBlockHost, method: string, args: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "describe":
      return { id: "dock", kind: "dock", title: "Dock", selected: false };
    case "list": {
      const selected = host.selected();
      return { tabs: host.tabs(), hidden: host.hidden(), selected: selected ? publicIdOfDock(selected) ?? selected : "" };
    }
    case "open": {
      const place = args.place === "right" || args.place === "below" ? args.place : "tab";
      const beside = typeof args.beside === "string" && args.beside ? args.beside : null;
      return { opened: await host.open(text(args.id, "id"), place, beside) };
    }
    case "focus": {
      const dockId = dockIdOfAny(text(args.id, "id"));
      if (!dockId || !host.isOpen(dockId)) throw new Error(`the dock shows no block ${args.id}`);
      host.focus(dockId);
      return { focused: true };
    }
    case "close": {
      const dockId = dockIdOfAny(text(args.id, "id"));
      if (!dockId || !host.isOpen(dockId)) throw new Error(`the dock shows no block ${args.id}`);
      return { closed: host.close(dockId) };
    }
    case "swap": {
      const id = text(args.id, "id");
      const into = text(args.into, "into");
      await host.swap(id, into);
      return { shown: id, hidden: into };
    }
    default:
      throw new Error(`dock has no method ${method}`);
  }
}

async function runExplorerCall(host: WindowBlockHost, id: string, dockId: string | null, method: string, args: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "describe":
      return { id, kind: "explorer", title: dockId ? host.title(dockId) : "Explorer", selected: dockId !== null && host.selected() === dockId };
    case "focus":
      if (dockId) host.focus(dockId);
      return { focused: dockId !== null };
    case "close":
      return { closed: dockId ? host.close(dockId) : false };
    case "reveal": {
      const path = typeof args.path === "string" ? args.path.replace(/^\.?\/+/, "") : "";
      if (!path || path.split("/").includes("..")) throw new Error("reveal needs a workspace-relative path");
      await host.reveal(dockId, path);
      return { revealed: path };
    }
    case "selection":
      return { paths: host.explorerSelection(dockId) };
    default:
      throw new Error(`explorer blocks have no method ${method}`);
  }
}

export async function runWindowCall(host: WindowBlockHost, id: string, method: string, args: Record<string, unknown>): Promise<unknown> {
  if (id === "dock") return runDockCall(host, method, args);
  if (id === "explorer") return runExplorerCall(host, id, null, method, args);
  const dockId = dockIdOfBlock(id);
  if (!dockId || !host.isOpen(dockId)) throw new Error(`this window shows no block ${id}`);
  const colon = id.indexOf(":");
  const kindName = colon < 0 ? id : id.slice(0, colon);
  const known = WINDOW_KINDS.find((item) => item.kind === kindName);
  if (!known?.methods.some((item) => item.name === method)) throw new Error(`${kindName} blocks have no method ${method}`);
  if (kindName === "explorer") return runExplorerCall(host, id, dockId, method, args);
  switch (method) {
    case "describe": {
      const path = kindName === "editor" || kindName === "preview" || Object.values(VIEWER_KINDS).includes(kindName) ? id.slice(colon + 1) : undefined;
      return { id, kind: kindName, title: host.title(dockId), ...(path ? { path } : {}), selected: host.selected() === dockId };
    }
    case "focus":
      host.focus(dockId);
      return { focused: true };
    case "close":
      return { closed: host.close(dockId) };
    case "text": {
      const buffer = host.buffer(dockId);
      if (!buffer) throw new Error(`${id} has no text loaded yet`);
      const truncated = buffer.text.length > MAX_TEXT;
      return { text: truncated ? buffer.text.slice(0, MAX_TEXT) : buffer.text, dirty: buffer.dirty, revision: buffer.revision, truncated };
    }
    case "selection": {
      const text = host.buffer(dockId)?.text ?? "";
      const selections = host.selections(dockId).map((item) => ({
        anchor: { line: item.anchor.line + 1, column: item.anchor.column + 1 },
        head: { line: item.head.line + 1, column: item.head.column + 1 },
        text: textBetween(text, item.anchor, item.head).slice(0, MAX_TEXT),
      }));
      return { selections };
    }
    case "goto": {
      const line = integer(args.line, 1);
      const column = integer(args.column, 1);
      host.goto(dockId, line, column);
      return { line, column };
    }
    case "save":
      return { saved: await host.save(dockId) };
    default:
      throw new Error(`${kindName} blocks have no method ${method}`);
  }
}

/** The JSON a `block_call` client command finishes with. */
export async function windowCallResult(host: WindowBlockHost, id: string, method: string, args: unknown): Promise<string> {
  try {
    const record = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
    const value = await runWindowCall(host, id, method, record);
    return JSON.stringify({ ok: true, value });
  } catch (failure) {
    return JSON.stringify({ ok: false, error: failure instanceof Error ? failure.message : String(failure) });
  }
}
