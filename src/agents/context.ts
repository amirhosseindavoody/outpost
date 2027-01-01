// What the editor can put into a message: the lines selected in the file that
// was last worked in, and the problems of that file.
import { selectionText, type AskSelection } from "../askContext";
import type { ComposerContext } from "./Composer";

type Problem = { message: string; severity?: string; source?: string | null; range: { start: { line: number } } };

export function problemText(path: string, problems: readonly Problem[]): string {
  return problems.map((problem) => `${path}:${problem.range.start.line + 1}: ${problem.severity ?? "error"}: ${problem.message}${problem.source ? ` (${problem.source})` : ""}`).join("\n");
}

export function editorContext(from: {
  file: () => string | null | undefined;
  text: (path: string) => string;
  selection: (path: string) => AskSelection | null;
  problems: (path: string) => readonly Problem[];
}): ComposerContext {
  return {
    selection: () => {
      const path = from.file();
      const range = path ? from.selection(path) : null;
      const text = path && range ? selectionText(from.text(path), range) : "";
      if (!path || !range || !text.trim()) return null;
      const first = Math.min(range.anchor.line, range.head.line) + 1;
      return { path, first, last: first + text.replace(/\n$/, "").split("\n").length - 1, text };
    },
    problems: () => {
      const path = from.file();
      const found = path ? from.problems(path).filter((problem) => problem.severity !== "hint") : [];
      return path && found.length ? { count: found.length, text: problemText(path, found) } : null;
    },
  };
}
