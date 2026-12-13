import type { EditorCommand, EditorDecoration } from "nsh/base";

export type KeymapMode = "default" | "emacs" | "vim";

export const MACRO_MAX = 32;
export const BOOKMARK_MAX = 64;

export type KeyBinding = { key: string; command: EditorCommand; label: string };

export type PersistedEditorExtras = {
  keymap?: KeymapMode;
  bookmarks?: Record<string, number[]>;
  macro?: EditorCommand[];
};

export const emacsBindings: KeyBinding[] = [
  { key: "ctrl+a", command: "moveLineStart", label: "Emacs: move to line start" },
  { key: "ctrl+e", command: "moveLineEnd", label: "Emacs: move to line end" },
  { key: "ctrl+n", command: "moveDown", label: "Emacs: move down" },
  { key: "ctrl+p", command: "moveUp", label: "Emacs: move up" },
  { key: "ctrl+f", command: "moveRight", label: "Emacs: move right" },
  { key: "ctrl+b", command: "moveLeft", label: "Emacs: move left" },
  { key: "ctrl+d", command: "deleteForward", label: "Emacs: delete forward" },
  { key: "ctrl+k", command: "deleteToLineEnd", label: "Emacs: delete to line end" },
  { key: "alt+f", command: "moveWordRight", label: "Emacs: move word right" },
  { key: "alt+b", command: "moveWordLeft", label: "Emacs: move word left" },
];

export const vimNormalBindings: KeyBinding[] = [
  { key: "h", command: "moveLeft", label: "Vim: move left" },
  { key: "l", command: "moveRight", label: "Vim: move right" },
  { key: "j", command: "moveDown", label: "Vim: move down" },
  { key: "k", command: "moveUp", label: "Vim: move up" },
  { key: "0", command: "moveLineStart", label: "Vim: move to line start" },
  { key: "w", command: "moveWordRight", label: "Vim: move word right" },
  { key: "b", command: "moveWordLeft", label: "Vim: move word left" },
  { key: "x", command: "deleteForward", label: "Vim: delete character" },
];

const commandPattern = /^[a-zA-Z]{1,40}$/;

export function sanitizeKeymapMode(value: unknown): KeymapMode {
  return value === "emacs" || value === "vim" ? value : "default";
}

export function toggleBookmark(lines: number[], line: number): number[] {
  if (!Number.isInteger(line) || line < 0) return lines.slice(0, BOOKMARK_MAX);
  if (lines.includes(line)) return lines.filter((item) => item !== line);
  return [...lines, line].sort((left, right) => left - right).slice(0, BOOKMARK_MAX);
}

export function nextBookmark(lines: number[], line: number): number | null {
  if (!lines.length) return null;
  const sorted = [...lines].sort((left, right) => left - right);
  return sorted.find((item) => item > line) ?? sorted[0];
}

export function previousBookmark(lines: number[], line: number): number | null {
  if (!lines.length) return null;
  const sorted = [...lines].sort((left, right) => left - right);
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    if (sorted[index] < line) return sorted[index];
  }
  return sorted[sorted.length - 1];
}

export function pushMacro(commands: EditorCommand[], command: EditorCommand): EditorCommand[] {
  const next = [...commands, command];
  return next.length > MACRO_MAX ? next.slice(next.length - MACRO_MAX) : next;
}

export function sanitizeBookmarks(value: unknown): Record<string, number[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const saved: Record<string, number[]> = {};
  for (const [path, lines] of Object.entries(value).slice(0, 200)) {
    if (!path || path.length > 500 || !Array.isArray(lines)) continue;
    const clean = lines.filter((line): line is number => Number.isInteger(line) && line >= 0 && line < 1_000_000);
    const unique = [...new Set(clean)].sort((left, right) => left - right).slice(0, BOOKMARK_MAX);
    if (unique.length) saved[path] = unique;
  }
  return saved;
}

export function sanitizeMacro(value: unknown): EditorCommand[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is EditorCommand => typeof item === "string" && commandPattern.test(item))
    .slice(0, MACRO_MAX);
}

export function sanitizeEditorExtras(value: unknown): PersistedEditorExtras | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as { keymap?: unknown; bookmarks?: unknown; macro?: unknown };
  const keymap = sanitizeKeymapMode(raw.keymap);
  const bookmarks = sanitizeBookmarks(raw.bookmarks);
  const macro = sanitizeMacro(raw.macro);
  if (keymap === "default" && !Object.keys(bookmarks).length && !macro.length) return undefined;
  return {
    ...(keymap === "default" ? {} : { keymap }),
    ...(Object.keys(bookmarks).length ? { bookmarks } : {}),
    ...(macro.length ? { macro } : {}),
  };
}

export function bookmarkDecorations(lines: number[], color: string): EditorDecoration[] {
  return lines.map((line) => ({
    range: { start: { line, column: 0 }, end: { line, column: 0 } },
    gutter: { placement: "lines", style: { backgroundColor: color } },
  }));
}

export function extrasStatus(mode: KeymapMode, bookmarked: boolean, recording: boolean, macroCount: number): string {
  const parts: string[] = [];
  if (mode === "emacs") parts.push("Emacs");
  if (mode === "vim") parts.push("Vim");
  if (bookmarked) parts.push("Bookmark");
  if (recording) parts.push("Recording");
  else if (macroCount > 0) parts.push("Macro");
  return parts.join(" · ");
}
