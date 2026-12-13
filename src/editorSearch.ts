import type { EditorSearchResult } from "nsh/base";

export const EDITOR_SEARCH_MAX_COUNT = 10000;

export type FindOptions = {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  inSelection: boolean;
};

export type PersistedSearchOptions = {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
};

export function defaultFindOptions(persisted?: PersistedSearchOptions): FindOptions {
  return {
    caseSensitive: persisted?.caseSensitive ?? false,
    wholeWord: persisted?.wholeWord ?? false,
    regex: persisted?.regex ?? false,
    inSelection: false,
  };
}

export function formatEditorSearchStatus(
  query: string,
  result: EditorSearchResult,
): { text: string; isError: boolean; bounded: boolean } {
  if (!query) return { text: "", isError: false, bounded: false };
  if (result.error) return { text: result.error, isError: true, bounded: false };
  const bounded = result.count >= EDITOR_SEARCH_MAX_COUNT;
  const total = bounded ? `${EDITOR_SEARCH_MAX_COUNT}+` : String(result.count);
  if (result.count === 0) return { text: "No matches", isError: false, bounded: false };
  if (result.current !== null && result.current !== undefined) {
    return { text: `${result.current + 1} of ${total}`, isError: false, bounded };
  }
  return { text: `${total} ${result.count === 1 ? "match" : "matches"}`, isError: false, bounded };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toJsReplacement(replacement: string): string {
  return replacement.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "$$<$1>");
}

export function previewReplacementText(
  matchText: string,
  query: string,
  replacement: string,
  opts: Pick<FindOptions, "caseSensitive" | "wholeWord" | "regex">,
): string {
  if (!query || !opts.regex) return replacement;
  try {
    const flags = opts.caseSensitive ? "" : "i";
    const source = opts.wholeWord ? `\\b(?:${query})\\b` : query;
    const regex = new RegExp(source, flags);
    if (!regex.test(matchText)) return replacement;
    return matchText.replace(regex, toJsReplacement(replacement));
  } catch {
    return replacement;
  }
}

export function isSingleLineSelection(text: string): boolean {
  return text.length > 0 && !text.includes("\n") && !text.includes("\r") && text.length <= 512;
}

export function fallbackWholeWordPattern(query: string): string {
  return `\\b${escapeRegExp(query)}\\b`;
}
