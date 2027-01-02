import { cleanup, effect, signal, untracked } from "nsh";
import type { EditorDecoration } from "nsh/base";
import { useHost } from "../host";
import { isBlockPath } from "../blocks/registry";
import { isVirtualBufferPath } from "../clientCommands";
import type { FileEditorState } from "../FileEditor";
import { language } from "../LanguageTools";
import { colors, fontSize } from "../theme";
import { watchWorkspaceEvents } from "../workspaceEvents";

/** How long after a keystroke, or news from a language server, hints are asked for. */
const PAUSE = 400;
/** Hints past this many would slow the editor down more than they help. */
const MOST = 5000;
const LONGEST = 40;

/** A type or a parameter name to show at a place in the text. */
export type Hint = { line: number; column: number; text: string; before: boolean; after: boolean };

/** The hints in a server's answer, in the order of the text. */
export function readHints(result: unknown): Hint[] {
  if (!Array.isArray(result)) return [];
  const hints: Hint[] = [];
  for (const item of result) {
    const { line, character } = item?.position ?? {};
    const parts = typeof item?.label === "string" ? [item.label]
      : Array.isArray(item?.label) ? item.label.map((part: { value?: unknown } | null) => part?.value) : [];
    const text = parts.filter((part: unknown) => typeof part === "string").join("").replace(/\s+/g, " ");
    if (!Number.isInteger(line) || !Number.isInteger(character) || !text.trim() || /^: ?Unknown$/.test(text)) continue;
    hints.push({
      line,
      column: character,
      text: text.length > LONGEST ? text.slice(0, LONGEST - 1) + "…" : text,
      before: item.paddingLeft === true,
      after: item.paddingRight === true,
    });
  }
  return hints.sort((a, b) => a.line - b.line || a.column - b.column).slice(0, MOST);
}

/** The hints of `then` that still hold in `now`: those on lines above and below what changed. */
export function carryHints(hints: readonly Hint[], then: string, now: string): Hint[] {
  if (then === now) return [...hints];
  const old = then.split("\n");
  const next = now.split("\n");
  const most = Math.min(old.length, next.length);
  let head = 0;
  while (head < most && old[head] === next[head]) head++;
  let tail = 0;
  while (tail < most - head && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const moved = next.length - old.length;
  return hints.flatMap((hint) => hint.line < head ? [hint]
    : hint.line >= old.length - tail ? [{ ...hint, line: hint.line + moved }] : []);
}

export function hintDecorations(hints: readonly Hint[]): EditorDecoration[] {
  return hints.map((hint) => {
    const place = { line: hint.line, column: hint.column };
    return {
      range: { start: place, end: place },
      label: hint.text,
      labelClass: `text-[${colors.subtle}] text-[${fontSize.label}px]`,
      labelStyle: { marginLeft: hint.before ? 4 : 0, marginRight: hint.after ? 4 : 0 },
    };
  });
}

/** The types and parameter names that language servers give for the file in front. */
export function createInlayHints(host: { editor: FileEditorState; enabled: () => boolean }) {
  const workspaceHost = useHost();
  const { editor } = host;
  const news = signal(0);
  /** The choice made in this window, over the setting. */
  const chosen = signal<boolean | null>(null);
  const shown = () => chosen() ?? host.enabled();
  const current = signal<{ path: string; text: string; hints: Hint[] } | null>(null);
  cleanup(watchWorkspaceEvents(workspaceHost, { lsp: () => news.set(untracked(news) + 1) }));

  effect(() => {
    const path = editor.selected();
    const file = path ? editor.files().find((entry) => entry.path === path) : null;
    const id = path && !isBlockPath(path) && !isVirtualBufferPath(path) ? language(path, editor.languageContext()) : null;
    if (!shown() || !editor.connected() || !path || !file || !id) {
      current.set(null);
      return;
    }
    void file.value;
    news();
    let cancelled = false;
    const timer = setTimeout(() => { void ask(path, id, () => cancelled); }, PAUSE);
    return () => { cancelled = true; clearTimeout(timer); };
  });

  async function ask(path: string, id: string, cancelled: () => boolean) {
    try {
      const file = await editor.synchronize(path);
      if (!file || cancelled()) return;
      const reply: { revision: number; servers: Array<{ result: unknown }> } = JSON.parse(
        await workspaceHost.lspRequest(path, id, file.revision, "inlay_hints", null, null),
      );
      if (cancelled() || reply.revision !== file.revision) return;
      current.set({ path, text: file.text, hints: reply.servers.flatMap((server) => readHints(server.result)) });
    } catch {
      // The Problems panel and the status bar say what is wrong with a server.
    }
  }

  return {
    toggle: () => chosen.set(!shown()),
    decorations(path: string, value: string): EditorDecoration[] {
      const known = current();
      return known?.path === path ? hintDecorations(carryHints(known.hints, known.text, value)) : [];
    },
  };
}
