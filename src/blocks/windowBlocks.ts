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
// Terminals, agent sessions and extension blocks in the dock keep the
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

function kind(name: string, title: string, description: string, methods: BlockMethod[] = COMMON): BlockKindInfo {
  return { kind: name, title, description, creatable: false, methods };
}

/** Viewer openers and the kind of the blocks they open. */
export const VIEWER_KINDS: Readonly<Record<string, string>> = {
  "dev.outpost.table": "table",
  "dev.outpost.image": "image",
  "dev.outpost.hex": "hex",
  "dev.outpost.ansi": "ansi",
  "dev.outpost.archive": "archive",
};

export const WINDOW_KINDS: readonly BlockKindInfo[] = [
  kind("editor", "Editor", "A file or untitled buffer open in the text editor.", EDITOR_METHODS),
  kind("table", "Table", "A CSV or TSV file shown as a table."),
  kind("image", "Image", "A picture."),
  kind("hex", "Hex", "A file shown as bytes."),
  kind("ansi", "Colored output", "Text with terminal color codes, such as a build log."),
  kind("archive", "Archive", "A zip or tar archive shown as a folder."),
  kind("diff", "Diff", "The changes to one file."),
  kind("explorer", "Explorer", "A file tree opened in the dock."),
  kind("settings", "Settings", "The settings form."),
  kind("history", "Git history", "The repository's commits."),
  kind("replace", "Replace preview", "The changes a replace in files would make."),
  kind("activity", "Activity", "What terminals and agent sessions are doing."),
  kind("ports", "Ports", "The ports programs in the workspace listen on."),
];

/** Dock block kinds the window reports under their own name. */
const SAME_NAME = new Set(["diff", "settings", "history", "replace", "activity", "ports"]);

/**
 * The public block id of a dock id, or null when the dock id is the daemon's
 * (a terminal, agent session or extension block) or not a block at all.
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
  const out: BlockInstance[] = [];
  const seen = new Set<string>();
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
export async function runWindowCall(host: WindowBlockHost, id: string, method: string, args: Record<string, unknown>): Promise<unknown> {
  const dockId = dockIdOfBlock(id);
  if (!dockId || !host.isOpen(dockId)) throw new Error(`this window shows no block ${id}`);
  const colon = id.indexOf(":");
  const kindName = colon < 0 ? id : id.slice(0, colon);
  const known = WINDOW_KINDS.find((item) => item.kind === kindName);
  if (!known?.methods.some((item) => item.name === method)) throw new Error(`${kindName} blocks have no method ${method}`);
  switch (method) {
    case "describe": {
      const path = kindName === "editor" || Object.values(VIEWER_KINDS).includes(kindName) ? id.slice(colon + 1) : undefined;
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
