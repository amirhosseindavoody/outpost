import { isAbsolutePath } from "../absolutePath";
import { effect, signal, untracked } from "nsh";
import type { EditorDecoration } from "nsh/base";
import { isBlockPath } from "../blocks/registry";
import { isVirtualBufferPath } from "../clientCommands";
import type { FileEditorState } from "../FileEditor";
import { t } from "../i18n";
import { colors, fontSize } from "../theme";
import { git, type Blame, type BlameCommit } from "./client";
import { px } from "../uiScale";
import { useHost } from "../host";

/** How long after a keystroke the file is blamed again. */
const TYPING_PAUSE = 600;
/** The column of names beside the text stops at files longer than this. */
const COLUMN_LINES = 20_000;
const COLUMN_WIDTH = 176;

export function isCommitted(commit: BlameCommit): boolean {
  return !/^0+$/.test(commit.sha);
}

/** The commit that wrote `line` (from 0). */
export function commitAt(blame: Blame, line: number): BlameCommit | null {
  let low = 0;
  let high = blame.lines.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const run = blame.lines[middle]!;
    if (line < run.start) high = middle - 1;
    else if (line >= run.start + run.count) low = middle + 1;
    else return blame.commits[run.commit] ?? null;
  }
  return null;
}

/** "3 days ago", for a time in seconds. */
export function timeAgo(unix: number, now = Date.now() / 1000): string {
  const seconds = Math.max(0, now - unix);
  const units = [["year", 31_557_600], ["month", 2_629_800], ["day", 86_400], ["hour", 3600], ["minute", 60]] as const;
  for (const [unit, length] of units) {
    const count = Math.floor(seconds / length);
    if (count === 1) return t(`time.${unit}`);
    if (count > 1) return t(`time.${unit}s`, { count });
  }
  return t("time.now");
}

/** Who wrote a line and when, or that it is not committed yet. */
export function blameLabel(commit: BlameCommit): string {
  return isCommitted(commit) ? `${commit.author}, ${timeAgo(commit.date_unix)}` : t("blame.uncommitted");
}

/** The names beside the text: one on the first line of each run. */
export function blameDecorations(blame: Blame): EditorDecoration[] {
  const last = blame.lines[blame.lines.length - 1];
  if (!last || last.start + last.count > COLUMN_LINES) return [];
  const decorations: EditorDecoration[] = [];
  for (const run of blame.lines) {
    const commit = blame.commits[run.commit]!;
    for (let line = run.start; line < run.start + run.count; line++) {
      decorations.push({
        range: { start: { line, column: 0 }, end: { line, column: 0 } },
        // Every line gets the box, or its text would start further left.
        label: line === run.start ? blameLabel(commit) : " ",
        // The box takes its text's color and size from classes only.
        labelClass: `text-[${colors.subtle}] text-[${fontSize.label}px]`,
        labelStyle: { width: px(COLUMN_WIDTH), marginRight: px(12) },
      });
    }
  }
  return decorations;
}

/** Who wrote each line of the file in front, asked again as the file or its history changes. */
export function createBlame(host: { editor: FileEditorState; repo: () => boolean; commits: () => unknown }) {
  const workspaceHost = useHost();
  const { editor } = host;
  const shown = signal(false);
  const current = signal<{ path: string; lines: number; blame: Blame } | null>(null);

  effect(() => {
    const path = editor.selected();
    const file = path ? editor.files().find((entry) => entry.path === path) : null;
    host.commits();
    if (!host.repo() || !path || !file || !file.exists || isBlockPath(path) || isVirtualBufferPath(path) || isAbsolutePath(path) || path.startsWith("untitled:")) {
      current.set(null);
      return;
    }
    // Edits on their way to the daemon, which has the text to blame: this runs again when they are there.
    if (file.value !== file.text) return;
    let cancelled = false;
    const text = file.value;
    // Untracked: the answer must not ask again.
    const known = untracked(current);
    const timer = setTimeout(() => {
      void git(workspaceHost, "blame", file.dirty ? { path, revision: file.revision } : { path }).then((blame) => {
        if (!cancelled) current.set({ path, lines: text.split("\n").length, blame });
      }).catch(() => {
        // An ignored file, or one too large: there is nothing to show.
        if (!cancelled) current.set(null);
      });
    }, known?.path === path ? TYPING_PAUSE : 60);
    return () => { cancelled = true; clearTimeout(timer); };
  });

  /** The commit behind the caret's line. */
  function atCaret(): BlameCommit | null {
    const path = editor.selected();
    const known = current();
    if (!path || known?.path !== path) return null;
    const selections = editor.selections(path);
    const head = selections[selections.length - 1]?.head;
    return commitAt(known.blame, head?.line ?? 0);
  }

  function decorations(path: string, value: string): EditorDecoration[] {
    const known = current();
    // Between a keystroke that adds a line and the next answer, the names
    // would stand beside the wrong lines.
    if (!shown() || known?.path !== path || known.lines !== value.split("\n").length) return [];
    return blameDecorations(known.blame);
  }

  return { shown, atCaret, decorations, toggle: () => shown.set(!shown()) };
}
