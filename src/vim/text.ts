// A text as Vim's commands see it: offsets, lines, words, pairs of brackets
// and what a search pattern matches. Nothing here knows of keys or modes.

export type Span = { start: number; end: number };

/** The first offset of the line that `at` is on. */
export function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

/** The end of the line that `at` is on, before its line break. */
export function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

/** The last place a caret may rest on a line in normal mode: on its last character. */
export function lineLast(text: string, at: number): number {
  return Math.max(lineStart(text, at), lineEnd(text, at) - 1);
}

export function firstNonBlank(text: string, at: number): number {
  let i = lineStart(text, at);
  const end = lineEnd(text, at);
  while (i < end && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

export function lineOf(text: string, at: number): number {
  let line = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/** The start of line `line` (from 0), or of the last line when there are fewer. */
export function startOfLine(text: string, line: number): number {
  let at = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf("\n", at);
    // A line break at the end starts no line of its own.
    if (next < 0 || next + 1 >= text.length) return at;
    at = next + 1;
  }
  return at;
}

/** Moves `count` lines down (or up); `null` past the first or the last line. */
export function moveLines(text: string, at: number, count: number): number | null {
  let start = lineStart(text, at);
  for (let i = 0; i < Math.abs(count); i++) {
    if (count > 0) {
      const end = lineEnd(text, start);
      if (end >= text.length) return i === 0 ? null : start;
      start = end + 1;
    } else {
      if (start === 0) return i === 0 ? null : start;
      start = lineStart(text, start - 1);
    }
  }
  return start;
}

const WORD = /[\p{L}\p{N}\p{M}_]/u;

/** 0 for space, 1 for a word's characters, 2 for the rest; `big` words are all that isn't space. */
export function kindOf(ch: string | undefined, big: boolean): 0 | 1 | 2 {
  if (ch === undefined || ch === " " || ch === "\t" || ch === "\n") return 0;
  return big || WORD.test(ch) ? 1 : 2;
}

const emptyLine = (text: string, at: number) => text[at] === "\n" && (at === 0 || text[at - 1] === "\n");

export function nextWord(text: string, at: number, big: boolean): number {
  let i = at;
  const kind = kindOf(text[i], big);
  while (kind && i < text.length && kindOf(text[i], big) === kind) i++;
  if (!kind) i++;
  while (i < text.length && kindOf(text[i], big) === 0) {
    if (emptyLine(text, i)) return i;
    i++;
  }
  return Math.min(i, text.length);
}

export function wordEnd(text: string, at: number, big: boolean): number {
  let i = at + 1;
  while (i < text.length && kindOf(text[i], big) === 0) i++;
  const kind = kindOf(text[i], big);
  while (i + 1 < text.length && kindOf(text[i + 1], big) === kind) i++;
  return Math.min(i, Math.max(0, text.length - 1));
}

export function wordBack(text: string, at: number, big: boolean): number {
  let i = at - 1;
  while (i > 0 && kindOf(text[i], big) === 0) {
    if (emptyLine(text, i)) return i;
    i--;
  }
  const kind = kindOf(text[i], big);
  while (i > 0 && kindOf(text[i - 1], big) === kind) i--;
  return Math.max(0, i);
}

export function wordEndBack(text: string, at: number, big: boolean): number {
  let i = at;
  const kind = kindOf(text[i], big);
  while (kind && i >= 0 && kindOf(text[i], big) === kind) i--;
  if (!kind) i--;
  while (i > 0 && kindOf(text[i], big) === 0) {
    if (emptyLine(text, i)) return i;
    i--;
  }
  return Math.max(0, i);
}

const blankLine = (text: string, start: number) => lineEnd(text, start) === start;

export function paragraph(text: string, at: number, forward: boolean): number {
  let start = lineStart(text, at);
  let inText = !blankLine(text, start);
  for (;;) {
    const next = moveLines(text, start, forward ? 1 : -1);
    if (next === null) return forward ? Math.max(0, text.length - (text.endsWith("\n") ? 0 : 1)) : 0;
    start = next;
    if (blankLine(text, start)) {
      if (inText) return start;
    } else {
      inText = true;
    }
  }
}

const OPEN = "([{";
const CLOSE = ")]}";

/** The bracket that pairs with the one at `at`. */
export function pairOf(text: string, at: number): number | null {
  const ch = text[at] ?? "";
  const open = OPEN.indexOf(ch);
  const close = CLOSE.indexOf(ch);
  if (!ch || (open < 0 && close < 0)) return null;
  const step = open >= 0 ? 1 : -1;
  const other = open >= 0 ? CLOSE[open] : OPEN[close];
  let depth = 0;
  for (let i = at; i >= 0 && i < text.length; i += step) {
    if (text[i] === ch) depth++;
    else if (text[i] === other && --depth === 0) return i;
  }
  return null;
}

/** The unclosed bracket around `at`, `count` levels out. */
export function openAround(text: string, at: number, open: string, count = 1): number | null {
  const close = CLOSE[OPEN.indexOf(open)] ?? ">";
  let depth = 0;
  let left = count;
  for (let i = at; i >= 0; i--) {
    if (text[i] === close && i !== at) depth++;
    else if (text[i] === open) {
      if (depth === 0) {
        if (--left === 0) return i;
      } else depth--;
    }
  }
  return null;
}

export function closeFor(text: string, from: number, open: string): number | null {
  const close = CLOSE[OPEN.indexOf(open)] ?? ">";
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return null;
}

/** A Vim pattern as a JavaScript one, ignoring case unless it has a capital. */
export function searchPattern(pattern: string): RegExp | null {
  let source = "";
  let magic = false;
  let force = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\" && i + 1 < pattern.length) {
      const next = pattern[++i]!;
      if (next === "v") magic = true;
      else if (next === "c") force = "i";
      else if (next === "C") force = "-";
      else if (next === "<" || next === ">") source += "\\b";
      else if ("(){}|+?=".includes(next)) source += magic ? `\\${next}` : next === "=" ? "?" : next;
      else source += `\\${next}`;
    } else if ("(){}|+?".includes(ch)) source += magic ? ch : `\\${ch}`;
    else if ((ch === "<" || ch === ">") && magic) source += "\\b";
    else source += ch;
  }
  try {
    const ignore = force ? force === "i" : !/\p{Lu}/u.test(pattern.replace(/\\./g, ""));
    return new RegExp(source, ignore ? "gmi" : "gm");
  } catch {
    return null;
  }
}

/** The next match after `at` (or the one before it), going around the ends of the text. */
export function findMatch(text: string, pattern: RegExp, at: number, forward: boolean): Span | null {
  const span = (match: RegExpExecArray): Span => ({ start: match.index, end: match.index + match[0].length });
  if (forward) {
    pattern.lastIndex = at + 1;
    const found = pattern.exec(text);
    if (found) return span(found);
    pattern.lastIndex = 0;
    const first = pattern.exec(text);
    return first && span(first);
  }
  let before: Span | null = null;
  let last: Span | null = null;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[0] === "") pattern.lastIndex++;
    last = span(match);
    if (last.start < at) before = last;
    else if (before) break;
  }
  return before ?? last;
}
