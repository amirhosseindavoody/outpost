// Who formats a file, in order: a package's formatter block, the formatter
// the `editor.formatters` setting names, one the project has a configuration
// for (Prettier, Black, gofmt…), the language server, then any installed one.

import { WorkspaceHost } from "outpost-native";
import { t } from "./i18n";

/** `project`: before the language server is asked. `any`: when it has no formatter. */
export type FormatPhase = "project" | "any";
/** The new text, null to go on to the next in the order, or false to leave the file as it is. */
export type FormatAnswer = string | null | false;

export function createFormatter(host: {
  trusted: () => boolean;
  /** Extension to formatter: a program's name, `server` or `off`. */
  choices: () => Record<string, string>;
  /** The package formatter for a file, which comes before the rest. */
  packaged: (path: string, text: string) => Promise<string | null>;
}) {
  return async (path: string, text: string, phase: FormatPhase): Promise<FormatAnswer> => {
    const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
    const choice = Object.hasOwn(host.choices(), extension) ? host.choices()[extension]! : null;
    if (phase === "project") {
      const packaged = await host.packaged(path, text);
      if (packaged !== null) return packaged;
      if (choice === "off") return false;
    }
    if (choice === "server" || !host.trusted() || typeof WorkspaceHost.formatText !== "function") return null;
    if (choice && phase === "any") return null;
    const answer = JSON.parse(await WorkspaceHost.formatText(path, text, JSON.stringify(
      choice ? { kind: "named", name: choice } : { kind: phase },
    ))) as { formatter: string | null; text: string };
    if (choice && !answer.formatter) throw new Error(t("format.doesNotFit", { name: choice, extension }));
    return answer.formatter ? answer.text : null;
  };
}

/** The lines that differ between two texts as one edit, so that the caret and folds elsewhere stay; null when they are equal. */
export function changedLines(before: string, after: string) {
  if (before === after) return null;
  const old = before.split("\n");
  const next = after.split("\n");
  const most = Math.min(old.length, next.length);
  let head = 0;
  while (head < most - 1 && old[head] === next[head]) head++;
  let tail = 0;
  while (tail < most - head - 1 && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const last = old.length - 1 - tail;
  return {
    range: { start: { line: head, character: 0 }, end: { line: last, character: old[last]!.length } },
    newText: next.slice(head, next.length - tail).join("\n"),
  };
}
