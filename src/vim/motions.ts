// Vim's motions and text objects: from an offset to another, or to a range.
import {
  closeFor, findMatch, firstNonBlank, kindOf, lineEnd, lineLast, lineStart, moveLines, nextWord, openAround, pairOf,
  paragraph, type Span, startOfLine, wordBack, wordEnd, wordEndBack,
} from "./text";

export type Motion = {
  to: number;
  /** Takes whole lines with an operator. */
  linewise?: boolean;
  /** Takes the character at `to` with an operator. */
  inclusive?: boolean;
  /** Keeps the column that `j` and `k` return to. */
  vertical?: boolean;
};

export type Find = { key: string; char: string };

export type MotionContext = {
  text: string;
  at: number;
  /** The column `j` and `k` aim for. */
  column: number;
  count: number | null;
  /** The character after `f`, `'` and their like. */
  arg?: string;
  /** An operator waits for this motion, which changes what `w` and `j` take. */
  operator: boolean;
  lastFind: Find | null;
  marks: ReadonlyMap<string, number>;
  search: { pattern: RegExp; forward: boolean } | null;
  /** The lines in view, for `H`, `M` and `L`. */
  view: { first: number; last: number };
};

export const NEEDS_CHARACTER = new Set(["f", "F", "t", "T", "'", "`"]);

function find(c: MotionContext, { key, char }: Find, again: boolean): Motion | null {
  const forward = key === "f" || key === "t";
  const till = key === "t" || key === "T";
  const start = lineStart(c.text, c.at);
  const end = lineEnd(c.text, c.at);
  let at = c.at;
  for (let left = c.count ?? 1; left > 0; left--) {
    // A repeated `t` must get past the character it stands before.
    const skip = till && again && left === (c.count ?? 1) ? 1 : 0;
    const next = forward ? c.text.indexOf(char, at + 1 + skip) : c.text.lastIndexOf(char, at - 1 - skip);
    if (next < 0 || (forward ? next >= end : next < start || at - 1 - skip < start)) return null;
    at = next;
  }
  return { to: till ? at + (forward ? -1 : 1) : at, inclusive: forward };
}

const REVERSED: Record<string, string> = { f: "F", F: "f", t: "T", T: "t" };

function vertical(c: MotionContext, lines: number, linewise = true): Motion | null {
  const start = moveLines(c.text, c.at, lines);
  if (start === null) return null;
  return { to: Math.min(start + c.column, lineLast(c.text, start)), linewise, vertical: true };
}

const repeat = (count: number, at: number, step: (at: number) => number) => {
  for (let i = 0; i < count; i++) at = step(at);
  return at;
};

export function motion(key: string, c: MotionContext): Motion | null {
  const { text, at } = c;
  const count = c.count ?? 1;
  switch (key) {
    case "h": case "ArrowLeft": case "Backspace":
      return at === lineStart(text, at) ? null : { to: Math.max(lineStart(text, at), at - count) };
    case "l": case "ArrowRight": case " ": {
      const end = c.operator ? lineEnd(text, at) : lineLast(text, at);
      return at >= end ? null : { to: Math.min(end, at + count) };
    }
    case "j": case "ArrowDown": case "C-n": case "C-j": case "gj": return vertical(c, count);
    case "k": case "ArrowUp": case "C-p": case "gk": return vertical(c, -count);
    case "+": case "Enter": case "-": {
      const start = moveLines(text, at, key === "-" ? -count : count);
      return start === null ? null : { to: firstNonBlank(text, start), linewise: true };
    }
    case "_": {
      const start = count > 1 ? moveLines(text, at, count - 1) : at;
      return start === null ? null : { to: firstNonBlank(text, start), linewise: true };
    }
    case "0": case "Home": return { to: lineStart(text, at) };
    case "^": return { to: firstNonBlank(text, at) };
    case "$": case "End": {
      const start = count > 1 ? moveLines(text, at, count - 1) ?? at : at;
      return { to: lineLast(text, start), inclusive: lineEnd(text, start) > lineStart(text, start) };
    }
    case "g_": {
      let end = lineLast(text, at);
      while (end > lineStart(text, at) && kindOf(text[end], true) === 0) end--;
      return { to: end, inclusive: true };
    }
    case "|": return { to: Math.min(lineStart(text, at) + count - 1, lineLast(text, at)) };
    case "w": case "W": {
      const big = key === "W";
      let to = repeat(count - 1, at, (from) => nextWord(text, from, big));
      const last = nextWord(text, to, big);
      // With an operator the last word ends with its line, not at the next one's text.
      if (c.operator && text.slice(to, last).includes("\n") && lineEnd(text, to) > to) return { to: lineEnd(text, to) };
      to = c.operator ? last : Math.min(last, Math.max(at, text.length - 1));
      return to === at ? null : { to };
    }
    case "e": case "E": return { to: repeat(count, at, (from) => wordEnd(text, from, key === "E")), inclusive: true };
    case "b": case "B": return at === 0 ? null : { to: repeat(count, at, (from) => wordBack(text, from, key === "B")) };
    case "ge": case "gE": return { to: repeat(count, at, (from) => wordEndBack(text, from, key === "gE")), inclusive: true };
    case "gg": return { to: firstNonBlank(text, startOfLine(text, (c.count ?? 1) - 1)), linewise: true };
    case "G": return { to: firstNonBlank(text, c.count === null ? lineStart(text, lastLine(text)) : startOfLine(text, c.count - 1)), linewise: true };
    case "{": case "}": return { to: repeat(count, at, (from) => paragraph(text, from, key === "}")) };
    case "%": {
      if (c.count !== null) {
        const lines = text.split("\n").length;
        return { to: firstNonBlank(text, startOfLine(text, Math.ceil((lines * Math.min(100, c.count)) / 100) - 1)), linewise: true };
      }
      for (let i = at; i < lineEnd(text, at); i++) {
        const pair = pairOf(text, i);
        if (pair !== null) return { to: pair, inclusive: true };
      }
      return null;
    }
    case "f": case "F": case "t": case "T": return find(c, { key, char: c.arg ?? "" }, false);
    case ";": return c.lastFind && find(c, c.lastFind, true);
    case ",": return c.lastFind && find(c, { key: REVERSED[c.lastFind.key]!, char: c.lastFind.char }, true);
    case "'": case "`": {
      const mark = c.marks.get(c.arg === "`" ? "'" : c.arg ?? "");
      if (mark === undefined) return null;
      const to = Math.min(mark, text.length);
      return key === "'" ? { to: firstNonBlank(text, to), linewise: true } : { to };
    }
    case "n": case "N": {
      if (!c.search) return null;
      let to = at;
      for (let i = 0; i < count; i++) {
        const found = findMatch(text, c.search.pattern, to, (key === "n") === c.search.forward);
        if (!found) return null;
        to = found.start;
      }
      return { to };
    }
    case "H": return { to: firstNonBlank(text, startOfLine(text, c.view.first + count - 1)), linewise: true };
    case "M": return { to: firstNonBlank(text, startOfLine(text, Math.floor((c.view.first + c.view.last) / 2))), linewise: true };
    case "L": return { to: firstNonBlank(text, startOfLine(text, Math.max(c.view.first, c.view.last - count + 1))), linewise: true };
    case "[(": case "[{": {
      const to = openAround(text, at - 1, key[1]!, count);
      return to === null ? null : { to };
    }
    case "])": case "]}": {
      const open = openAround(text, at, key === "])" ? "(" : "{", count);
      const to = open === null ? null : closeFor(text, open, key === "])" ? "(" : "{");
      return to === null ? null : { to, inclusive: true };
    }
    default: return null;
  }
}

/** The start of the last line that is one: a final line break starts none. */
export function lastLine(text: string): number {
  return lineStart(text, text.endsWith("\n") ? text.length - 1 : text.length);
}

export const MOTIONS = new Set([
  "h", "j", "k", "l", " ", "Backspace", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "C-n", "C-p", "C-j", "gj", "gk", "+", "-", "_", "Enter", "0", "Home",
  "^", "$", "End", "g_", "|", "w", "W", "e", "E", "b", "B", "ge", "gE", "gg", "G", "{", "}", "%", "f", "F", "t", "T", ";", ",",
  "'", "`", "n", "N", "H", "M", "L", "[(", "[{", "])", "]}",
]);

export type TextObject = Span & { linewise?: boolean };

const BRACKETS: Record<string, string> = { "(": "(", ")": "(", b: "(", "[": "[", "]": "[", "{": "{", "}": "{", B: "{", "<": "<", ">": "<" };

/** `iw`, `a"`, `i{` and the others: `around` is the `a` form. */
export function textObject(text: string, at: number, name: string, around: boolean, count: number): TextObject | null {
  const bracket = BRACKETS[name];
  if (bracket) {
    const start = openAround(text, at, bracket, count);
    const end = start === null ? null : closeFor(text, start, bracket);
    if (start === null || end === null) return null;
    if (around) return { start, end: end + 1 };
    // Inside a block of lines means those lines, not the breaks beside the brackets.
    const from = text[start + 1] === "\n" ? start + 2 : start + 1;
    const closing = lineStart(text, end);
    if (from > start + 1 && closing > start && text.slice(closing, end).trim() === "") {
      return from >= closing ? { start: from - 1, end: from - 1 } : { start: from, end: closing, linewise: true };
    }
    return { start: start + 1, end };
  }
  if (name === "\"" || name === "'" || name === "`") {
    const line = lineStart(text, at);
    const quotes: number[] = [];
    for (let i = line; i < lineEnd(text, at); i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === name) quotes.push(i);
    }
    for (let i = 0; i + 1 < quotes.length; i += 2) {
      const [open, close] = [quotes[i]!, quotes[i + 1]!];
      if (close < at) continue;
      if (!around) return { start: open + 1, end: close };
      let end = close + 1;
      while (text[end] === " ") end++;
      return { start: open, end };
    }
    return null;
  }
  if (name === "w" || name === "W") {
    const big = name === "W";
    let start = at;
    const stop = lineEnd(text, at);
    const kind = kindOf(text[at], big);
    while (start > lineStart(text, at) && kindOf(text[start - 1], big) === kind) start--;
    let end = at;
    const run = () => {
      const of = kindOf(text[end], big);
      while (end < stop && kindOf(text[end], big) === of) end++;
    };
    for (let i = 0; i < count; i++) {
      run();
      if (around && end < stop && (kind === 0 || kindOf(text[end], big) === 0)) run();
      else if (around && i === count - 1 && kind !== 0) while (start > lineStart(text, at) && kindOf(text[start - 1], big) === 0) start--;
    }
    return { start, end };
  }
  if (name === "p") {
    const blank = (from: number) => text.slice(from, lineEnd(text, from)).trim() === "";
    let start = lineStart(text, at);
    const kind = blank(start);
    for (let up = moveLines(text, start, -1); up !== null && blank(up) === kind; up = moveLines(text, start, -1)) start = up;
    let end = lineStart(text, at);
    const down = (of: boolean) => {
      for (let next = moveLines(text, end, 1); next !== null && blank(next) === of; next = moveLines(text, end, 1)) end = next;
    };
    down(kind);
    for (let i = around ? 0 : 1; i < count; i++) down(((i - (around ? 0 : 1)) % 2 === 0) !== kind);
    return { start, end: Math.min(text.length, lineEnd(text, end) + 1), linewise: true };
  }
  if (name === "t") {
    // The innermost pair of tags around the caret.
    const tag = /<(\/?)([A-Za-z][\w:.-]*)[^<>]*?(\/?)>/g;
    const open: { name: string; start: number; end: number }[] = [];
    let left = count;
    for (let match = tag.exec(text); match; match = tag.exec(text)) {
      if (match[3]) continue;
      if (!match[1]) {
        open.push({ name: match[2]!, start: match.index, end: tag.lastIndex });
        continue;
      }
      const from = open.findLastIndex((item) => item.name === match![2]);
      if (from < 0) continue;
      const [found] = open.splice(from);
      if (found!.start <= at && tag.lastIndex > at && --left === 0) {
        return around ? { start: found!.start, end: tag.lastIndex } : { start: found!.end, end: match.index };
      }
    }
  }
  return null;
}
