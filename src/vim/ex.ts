// The commands of Vim's `:` line. Each says what should happen; the engine
// changes the text and the window does the rest.
import type { VimAction, WindowCommand } from "./engine";
import { lineOf, searchPattern, startOfLine } from "./text";

type Context = {
  text: string;
  /** The caret's line, from 0. */
  line: number;
  marks: (name: string) => number | null;
  lastSearch: string;
  lastSubstitute: string;
  /** The lines `:g` picked. */
  only?: (line: number) => boolean;
};

export type ExResult = { error: string } | {
  message?: string;
  highlight?: boolean;
  /** The line to repeat with `&`. */
  substitute?: string;
  /** The whole new text, and the line the caret goes to. */
  edit?: { text: string; line: number };
  goto?: number;
  operate?: { operator: string; first: number; last: number; register: string | null };
  /** Keys pressed as in normal mode, on each of the lines. */
  normal?: { lines: number[]; keys: string[] };
  actions?: VimAction[];
};

const WINDOW: [name: RegExp, ...commands: WindowCommand[]][] = [
  [/^w(rite)?!?$/, "save"], [/^wa(ll)?!?$/, "saveAll"], [/^(q(uit)?|bd(elete)?|clo(se)?|tabc(lose)?)$/, "close"], [/^(q(uit)?|bd(elete)?|clo(se)?|tabc(lose)?)!$/, "closeAnyway"],
  [/^(wq|x(it)?|exi(t)?)!?$/, "saveClose"], [/^(qa(ll)?|quita(ll)?)!?$/, "closeAll"], [/^(wqa(ll)?|xa(ll)?)!?$/, "saveAll", "closeAll"],
  [/^(bn(ext)?|tabn(ext)?)$/, "nextTab"], [/^(bp(revious)?|bN(ext)?|tabp(revious)?|tabN(ext)?)$/, "previousTab"],
  [/^sp(lit)?$/, "splitDown"], [/^vs(plit)?$/, "splitRight"], [/^cn(ext)?$/, "nextProblem"], [/^cp(revious)?$/, "previousProblem"],
  [/^(Format|format)$/, "format"], [/^(Rename|rename)$/, "rename"],
];

type Line = { line: number; rest: string };

/** `.`, `$`, `12`, `'a`, `/word/`, each with `+3` or `-1` after it. */
function address(source: string, context: Context, last: number): Line | { error: string } | null {
  let rest = source.trimStart();
  let line: number | null = null;
  let match: RegExpExecArray | null;
  if ((match = /^\d+/.exec(rest))) line = Number(match[0]) - 1;
  else if ((match = /^\./.exec(rest))) line = context.line;
  else if ((match = /^\$/.exec(rest))) line = last;
  else if ((match = /^'(.)/.exec(rest))) {
    line = context.marks(match[1]!);
    if (line === null) return { error: `No mark ${match[1]}` };
  } else if ((match = /^([/?])((?:\\.|(?!\1).)*)\1?/.exec(rest))) {
    const pattern = searchPattern(match[2] || context.lastSearch);
    const forward = match[1] === "/";
    const lines = context.text.split("\n");
    for (let i = 1; pattern && i <= lines.length && line === null; i++) {
      const at = (context.line + (forward ? i : -i) + lines.length) % lines.length;
      pattern.lastIndex = 0;
      if (pattern.test(lines[at]!)) line = at;
    }
    if (line === null) return { error: `Not found: ${match[2]}` };
  }
  if (match) rest = rest.slice(match[0].length);
  for (let step = /^\s*([+-])\s*(\d*)/.exec(rest); step; step = /^\s*([+-])\s*(\d*)/.exec(rest)) {
    line = (line ?? context.line) + (step[1] === "+" ? 1 : -1) * Number(step[2] || 1);
    rest = rest.slice(step[0].length);
  }
  return line === null ? null : { line, rest };
}

/** Splits `/old/new/flags` at its own separator. */
function parts(source: string): string[] | null {
  const separator = source[0];
  if (!separator || /[\w\s"|\\]/.test(separator)) return null;
  const found = [""];
  for (let i = 1; i < source.length; i++) {
    if (source[i] === "\\" && i + 1 < source.length) {
      const next = source[++i]!;
      found[found.length - 1] += next === separator ? next : "\\" + next;
    } else if (source[i] === separator && found.length < 3) found.push("");
    else found[found.length - 1] += source[i];
  }
  return found;
}

/** What `:s` puts in: `&` and `\1` are what matched, `\u` and `\U` change its case. */
function replacement(template: string, match: RegExpExecArray): string {
  let out = "";
  let once: "u" | "l" | "" = "";
  let all: "U" | "L" | "" = "";
  const add = (piece: string) => {
    let value = all === "U" ? piece.toUpperCase() : all === "L" ? piece.toLowerCase() : piece;
    if (once && value) {
      value = (once === "u" ? value[0]!.toUpperCase() : value[0]!.toLowerCase()) + value.slice(1);
      once = "";
    }
    out += value;
  };
  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (ch === "&") add(match[0]);
    else if (ch === "\\" && i + 1 < template.length) {
      const next = template[++i]!;
      if (/\d/.test(next)) add(match[Number(next)] ?? "");
      else if (next === "n" || next === "r") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "u" || next === "l") once = next;
      else if (next === "U" || next === "L") all = next;
      else if (next === "E" || next === "e") all = "";
      else add(next);
    } else add(ch);
  }
  return out;
}

export function runEx(source: string, context: Context): ExResult {
  const { text } = context;
  const last = lineOf(text, text.endsWith("\n") ? text.length - 1 : text.length);
  let rest = source.replace(/^[\s:]+/, "");
  let first = context.line;
  let end = context.line;
  let ranged = false;
  if (rest.startsWith("%")) {
    [first, end, ranged, rest] = [0, last, true, rest.slice(1)];
  } else {
    const from = address(rest, context, last);
    if (from && "error" in from) return from;
    if (from) [first, end, ranged, rest] = [from.line, from.line, true, from.rest];
    const comma = /^\s*[,;]/.exec(rest);
    if (comma) {
      const to = address(rest.slice(comma[0].length), context, last);
      if (to && "error" in to) return to;
      end = to?.line ?? context.line;
      rest = to?.rest ?? rest.slice(comma[0].length);
      ranged = true;
    }
  }
  if (first > end) [first, end] = [end, first];
  [first, end] = [Math.max(0, Math.min(first, last)), Math.max(0, Math.min(end, last))];
  rest = rest.trim();
  if (!rest) return ranged ? { goto: end } : {};

  for (const [name, ...commands] of WINDOW) {
    if (name.test(rest)) return { actions: commands.map((command) => ({ do: "run", command })) };
  }
  const word = /^([A-Za-z]+|[<>&@!=~#]+)(!?)\s*(.*)$/s.exec(rest);
  if (!word) return { error: `Not a command: ${rest}` };
  const [, name, , argument] = word as unknown as [string, string, string, string];
  // `:s/a/b/` and `:g/x/d` need no space before what they take.
  const begins = startOfLine(text, first);
  const stops = Math.min(text.length, text.indexOf("\n", startOfLine(text, end)) + 1 || text.length);
  const body = text.slice(begins, stops);
  const lines = body.replace(/\n$/, "").split("\n");
  const put = (changed: string[]) => text.slice(0, begins) + changed.join("\n") + (changed.length && body.endsWith("\n") ? "\n" : "") + text.slice(stops);

  const substitute = (what: string): ExResult => {
    const split = parts(what);
    if (!split) return { error: "Write it as s/old/new/" };
    const [old = "", by = "", flags = ""] = split;
    if (flags.includes("c")) return { error: "To replace one by one, use Find and replace" };
    const pattern = searchPattern((old || context.lastSearch) + (flags.includes("i") ? "\\c" : flags.includes("I") ? "\\C" : ""));
    if (!pattern) return { error: `Not a pattern: ${old}` };
    let out = "";
    let at = 0;
    let count = 0;
    let lastLine = -1;
    let line = first;
    let counted = 0;
    let changedAt = first;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(body); match; match = pattern.exec(body)) {
      if (match[0] === "") pattern.lastIndex++;
      // Behind the last line break is no line of the range.
      if (match.index >= body.length && body.endsWith("\n")) break;
      for (let i = body.indexOf("\n", counted); i >= 0 && i < match.index; i = body.indexOf("\n", i + 1)) {
        line++;
        counted = i + 1;
      }
      if ((!flags.includes("g") && line === lastLine) || (context.only && !context.only(line))) continue;
      lastLine = changedAt = line;
      count++;
      out += body.slice(at, match.index) + replacement(by, match);
      at = match.index + match[0].length;
    }
    if (!count) return { error: `Not found: ${old || context.lastSearch}` };
    const plural = `${count} ${count === 1 ? "match" : "matches"}`;
    if (flags.includes("n")) return { message: plural };
    return {
      edit: { text: text.slice(0, begins) + out + body.slice(at) + text.slice(stops), line: changedAt }, substitute: `s${what}`,
      message: count > 1 ? `${plural} replaced` : undefined,
    };
  };

  // `:s`, `:&` and `:&&` alone repeat the last one, on these lines.
  if (/^(s(ubstitute)?|&&?)$/.test(name)) return substitute(argument || context.lastSubstitute.slice(1));
  const global = /^(g(?:lobal)?|v(?:global)?)(!?)([^\w\s].*)$/s.exec(rest);
  if (global) {
    const separator = global[3]![0]!;
    const close = /^.((?:\\.|[^\\])*?)$/s.test(global[3]!) ? global[3]!.slice(1).search(new RegExp(`(?<!\\\\)\\${separator}`)) : -1;
    const source_ = close < 0 ? global[3]!.slice(1) : global[3]!.slice(1, close + 1);
    const command = close < 0 ? "" : global[3]!.slice(close + 2).trim();
    const pattern = searchPattern(source_ || context.lastSearch);
    if (!pattern) return { error: `Not a pattern: ${source_}` };
    const [from, to] = ranged ? [first, end] : [0, last];
    const wanted = !(global[1]!.startsWith("v") || global[2]);
    const all = text.split("\n");
    const hits = new Set<number>();
    for (let i = from; i <= to; i++) {
      pattern.lastIndex = 0;
      if (pattern.test(all[i]!) === wanted) hits.add(i);
    }
    if (!hits.size) return { error: `Not found: ${source_}` };
    if (/^d(elete)?$/.test(command)) {
      return { edit: { text: all.filter((_, index) => !hits.has(index)).join("\n"), line: Math.max(...hits) - hits.size + 1 }, message: `${hits.size} fewer ${hits.size === 1 ? "line" : "lines"}` };
    }
    const keys = /^norm(?:al)?!?\s(.*)$/s.exec(command);
    if (keys) return { normal: { lines: [...hits], keys: [...keys[1]!] } };
    const change = /^s(?:ubstitute)?([^\w\s].*)$/s.exec(command);
    if (change) {
      return runEx(`${from + 1},${to + 1}s${change[1]}`, { ...context, lastSearch: source_ || context.lastSearch, only: (line) => hits.has(line) });
    }
    return { error: `Not a command for :g: ${command || "none given"}` };
  }

  switch (name) {
    case "e": case "edit": case "tabe": case "tabedit": case "tabnew": case "new": case "vnew": case "sp": case "split": case "vs": case "vsplit":
      return argument ? { actions: [{ do: "open", path: argument }] } : { error: "Which file?" };
    case "noh": case "nohl": case "nohlsearch": return { highlight: false };
    case "d": case "delete": return { operate: { operator: "d", first, last: end, register: argument || null } };
    case "y": case "yank": return { operate: { operator: "y", first, last: end, register: argument || null } };
    case ">": case "<": return { operate: { operator: name, first, last: end, register: null } };
    case "j": case "join": return { edit: { text: put([(ranged && first !== end ? lines : [lines[0]!, text.split("\n")[first + 1] ?? ""]).map((line, index) => index ? line.trimStart() : line.trimEnd()).join(" ")]), line: first } };
    case "norm": case "normal": return { normal: { lines: Array.from({ length: end - first + 1 }, (_, index) => first + index), keys: [...argument] } };
    case "u": case "undo": return { normal: { lines: [context.line], keys: ["u"] } };
    case "red": case "redo": return { normal: { lines: [context.line], keys: ["C-r"] } };
    case "sor": case "sort": {
      const from = ranged ? lines : text.replace(/\n$/, "").split("\n");
      const flags = argument.replace(/[^nriu]/g, "");
      const key = (line: string) => flags.includes("i") ? line.toLowerCase() : line;
      const number = (line: string) => Number(/-?\d+(\.\d+)?/.exec(line)?.[0] ?? -Infinity);
      let sorted = [...from].sort((a, b) => flags.includes("n") ? number(a) - number(b) || 0 : key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
      if (flags.includes("r") || rest.startsWith(`${name}!`)) sorted.reverse();
      if (flags.includes("u")) sorted = sorted.filter((line, index) => !index || key(line) !== key(sorted[index - 1]!));
      return { edit: { text: ranged ? put(sorted) : sorted.join("\n") + (text.endsWith("\n") ? "\n" : ""), line: ranged ? first : 0 } };
    }
    case "t": case "co": case "copy": case "m": case "move": {
      const to = argument === "0" ? { line: -1, rest: "" } : address(argument, context, last);
      if (!to || "error" in to) return to ?? { error: "To which line?" };
      const all = text.replace(/\n$/, "").split("\n");
      const moving = name.startsWith("m");
      if (moving && to.line >= first && to.line < end) return { error: "Lines can't move into themselves" };
      const left = moving ? all.filter((_, index) => index < first || index > end) : all;
      const at = Math.min(left.length, to.line + 1 - (moving && to.line >= end ? end - first + 1 : 0));
      left.splice(at, 0, ...lines);
      return { edit: { text: left.join("\n") + (text.endsWith("\n") ? "\n" : ""), line: at + lines.length - 1 } };
    }
    case "se": case "set": {
      if (argument === "wrap" || argument === "nowrap") return { actions: [{ do: "wrap", on: argument === "wrap" }] };
      if (/^(no)?(hls|hlsearch)$/.test(argument)) return { highlight: !argument.startsWith("no") };
      return { error: `Set ${argument || "options"} in Settings` };
    }
    default: return { error: `Not a command: ${rest}` };
  }
}
