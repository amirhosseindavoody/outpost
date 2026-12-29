// Vim's modes over one text. The engine keeps its own copy of the text and
// the caret, so that keys pressed faster than the editor answers still act on
// what the last one left. It tells the layer around it (VimLayer) what the
// text and selection are now and what else to do; typing in insert mode is
// the editor's own.
import { runEx } from "./ex";
import { type Command, OPERATORS, parse } from "./keys";
import { type Find, MOTIONS, motion, type MotionContext, textObject } from "./motions";
import {
  findMatch, firstNonBlank, lineEnd, lineLast, lineOf, lineStart, moveLines, searchPattern, type Span, startOfLine,
} from "./text";

export type Mode = "normal" | "insert" | "replace" | "visual" | "visualLine" | "visualBlock";

/** What the window does for a command: the engine only edits text. */
export type VimAction =
  | { do: "scroll"; to: "center" | "top" | "bottom" }
  | { do: "scrollLines"; lines: number }
  | { do: "copy"; text: string }
  | { do: "open"; path: string }
  | { do: "wrap"; on: boolean }
  | { do: "comment"; from: number; to: number }
  | { do: "run"; command: WindowCommand };

export type WindowCommand =
  | "save" | "saveAll" | "close" | "closeAnyway" | "saveClose" | "closeAll" | "nextTab" | "previousTab" | "splitRight" | "splitDown" | "nextPane"
  | "definition" | "usages" | "hover" | "rename" | "actions" | "format" | "nextProblem" | "previousProblem" | "back" | "forward"
  | "fold" | "unfold" | "toggleFold" | "foldAll" | "unfoldAll";

export type Register = { text: string; kind: "char" | "line" | "block" };

/** What was typed in insert mode, as a change beside the caret. */
/** The lines below that get what is typed on the first line of a block. */
type BlockInsert = { lines: number; column: number; fill: boolean };

type Typed = { offset: number; removed: number; text: string };
type Played = string | Typed;

/** One command's change of the text. */
type Change = { start: number; before: string; after: string };

export type Prompt = { kind: ":" | "/" | "?"; text: string };

const PAIRED = new Set(["d", "c", "y"]);

/** The one region in which two texts differ, starting no later than `most`. */
export function difference(before: string, after: string, most = Infinity): { start: number; removed: number; text: string } {
  let start = 0;
  const limit = Math.min(before.length, after.length, most);
  while (start < limit && before[start] === after[start]) start++;
  let same = 0;
  const left = Math.min(before.length, after.length) - start;
  while (same < left && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
  return { start, removed: before.length - same - start, text: after.slice(start, after.length - same) };
}

export type Shared = {
  registers: Map<string, Register>;
  search: { pattern: RegExp; forward: boolean; source: string } | null;
  highlight: boolean;
  lastFind: Find | null;
  lastSubstitute: string;
  change: { played: Played[]; region: { lines: number; columns: number; mode: Mode } | null } | null;
  macros: Map<string, Played[]>;
  lastMacro: string;
  history: Record<Prompt["kind"], string[]>;
};

/** What every file's engine has in common. */
export function createShared(): Shared {
  return {
    registers: new Map(), search: null, highlight: true, lastFind: null, lastSubstitute: "", change: null, macros: new Map(), lastMacro: "",
    history: { ":": [], "/": [], "?": [] },
  };
}

export type VimHost = {
  shared: Shared;
  /** What the system's clipboard held when it was last looked at. */
  clipboard: () => string;
  /** Lines in view, from 0. */
  view: () => { first: number; last: number };
  /** One step of indentation. */
  indent: () => string;
  readOnly: () => boolean;
};

export function createVim(host: VimHost) {
  const { shared } = host;
  let text = "";
  let caret = 0;
  /** The other end of the selection in visual mode. */
  let anchor = 0;
  let mode: Mode = "normal";
  let column = 0;
  let keys: string[] = [];
  let prompt: Prompt | null = null;
  let message = "";
  let actions: VimAction[] = [];
  let recording: { name: string; played: Played[] } | null = null;
  let playing = 0;
  let insertion: { text: string; caret: number; count: number; block?: BlockInsert } | null = null;
  let current: Played[] = [];
  let lastVisual: { anchor: number; caret: number; mode: Mode } | null = null;
  let historyAt = -1;
  /** The text after the last change that is in `done`. */
  let committed = "";
  const done: Change[] = [];
  const undone: Change[] = [];
  const marks = new Map<string, number>();

  const typing = () => mode === "insert" || mode === "replace";
  const visual = () => mode === "visual" || mode === "visualLine" || mode === "visualBlock";
  const act = (action: VimAction) => { actions.push(action); };
  const run = (command: WindowCommand) => act({ do: "run", command });

  function moveTo(at: number, keepColumn = false) {
    const last = visual() ? Math.max(lineStart(text, at), lineEnd(text, at) - (lineEnd(text, at) > lineStart(text, at) ? 1 : 0)) : lineLast(text, at);
    caret = Math.max(0, Math.min(at, mode === "insert" ? lineEnd(text, at) : last));
    if (!keepColumn) column = caret - lineStart(text, caret);
  }

  /** Every change of the text goes through here. */
  function replace(start: number, end: number, insert: string) {
    text = text.slice(0, start) + insert + text.slice(end);
    const by = insert.length - (end - start);
    for (const [name, at] of marks) if (at >= end) marks.set(name, at + by); else if (at > start) marks.set(name, start);
  }

  /** Ends a change that `u` takes back as one. */
  function commit(always = false) {
    if (text === committed || (playing && !always)) return;
    const change = difference(committed, text);
    undone.length = 0;
    done.push({ start: change.start, before: committed.slice(change.start, change.start + change.removed), after: change.text });
    if (done.length > 1000) done.shift();
    committed = text;
  }

  function stepBack(count: number, redo: boolean) {
    commit(true);
    const [from, to] = redo ? [undone, done] : [done, undone];
    for (let i = 0; i < count; i++) {
      const change = from.pop();
      if (!change) {
        message = redo ? "Nothing to redo" : "Nothing to undo";
        break;
      }
      to.push(change);
      const [out, back] = redo ? [change.before, change.after] : [change.after, change.before];
      replace(change.start, change.start + out.length, back);
      moveTo(change.start);
    }
    committed = text;
  }

  // Registers

  function store(value: Register, name: string | null, deleted: boolean) {
    const { registers } = shared;
    if (name === "_") return;
    if (name && /^[a-z]$/i.test(name)) {
      const lower = name.toLowerCase();
      const old = registers.get(lower);
      const joined = name !== lower && old ? { text: old.text + (old.kind === "line" || value.kind !== "line" ? "" : "\n") + value.text, kind: old.kind === "line" ? old.kind : value.kind } : value;
      registers.set(lower, joined);
    } else if (!name && deleted && (value.kind === "line" || value.text.includes("\n"))) {
      for (let i = 9; i > 1; i--) {
        const from = registers.get(String(i - 1));
        if (from) registers.set(String(i), from);
      }
      registers.set("1", value);
    } else if (!name) {
      registers.set(deleted ? "-" : "0", value);
    }
    registers.set("\"", value);
    if (name === "+" || name === "*") {
      registers.set("+", value);
      act({ do: "copy", text: value.text });
    }
  }

  function recall(name: string | null): Register | null {
    if (name === "+" || name === "*") {
      const own = shared.registers.get("+");
      const held = host.clipboard();
      if (own && own.text === held) return own;
      return held ? { text: held, kind: held.endsWith("\n") ? "line" : "char" } : own ?? null;
    }
    if (name === "/") return shared.search ? { text: shared.search.source, kind: "char" } : null;
    return shared.registers.get(name ? name.toLowerCase() : "\"") ?? null;
  }

  // Insert mode

  function insert(count = 1, block?: BlockInsert) {
    if (host.readOnly()) {
      message = "This file can't be changed";
      return;
    }
    mode = "insert";
    insertion = { text, caret, count, block };
  }

  /** What was typed since insert mode began, and one step left, as Escape does. */
  function leaveInsert() {
    const started = insertion;
    insertion = null;
    const was = mode;
    mode = "normal";
    if (started && was === "insert") {
      const change = difference(started.text, text, started.caret);
      const typed: Typed = { offset: change.start - started.caret, removed: change.removed, text: change.text };
      for (let i = 1; i < started.count && change.text; i++) {
        replace(caret, caret, change.text);
        caret += change.text.length;
      }
      current.push(typed);
      if (started.block && change.text && !change.text.includes("\n")) {
        repeatBelow(started.block, started.caret, change.text);
        caret = started.caret + 1;
      }
      finishChange();
    }
    moveTo(caret > lineStart(text, caret) ? caret - 1 : caret);
  }

  function repeatBelow(block: BlockInsert, from: number, typed: string) {
    let start: number | null = lineStart(text, from);
    for (let i = 1; i < block.lines && start !== null; i++) {
      start = moveLines(text, start, 1);
      if (start === null) break;
      const end = lineEnd(text, start);
      const place = Math.min(end, start + block.column);
      const missing = block.column === Infinity ? 0 : start + block.column - place;
      if (!missing || block.fill) replace(place, place, " ".repeat(missing) + typed);
    }
  }

  function type(typed: Typed) {
    const start = Math.max(0, caret + typed.offset);
    replace(start, Math.min(text.length, start + typed.removed), typed.text);
    caret = start + typed.text.length;
  }

  /** The keys of the change just made, for `.` and for a macro. */
  function finishChange() {
    if (!playing) shared.change = { played: current, region: region };
    current = [];
    region = null;
  }
  let region: NonNullable<Shared["change"]>["region"] = null;

  // Operators

  /** The selection of visual mode as a span: its last character included, or whole lines. */
  function selected(): Span & { linewise: boolean } {
    const [start, end] = anchor <= caret ? [anchor, caret] : [caret, anchor];
    if (mode === "visualLine") return { start: lineStart(text, start), end: Math.min(text.length, lineEnd(text, end) + 1), linewise: true };
    return { start, end: Math.min(text.length, end + 1), linewise: false };
  }

  /** The piece of each line that a block selects. */
  function block(): Span[] {
    const columnOf = (at: number) => at - lineStart(text, at);
    const left = Math.min(columnOf(anchor), columnOf(caret));
    const right = column === Infinity ? Infinity : Math.max(columnOf(anchor), columnOf(caret)) + 1;
    const spans: Span[] = [];
    const last = lineStart(text, Math.max(anchor, caret));
    for (let start: number | null = lineStart(text, Math.min(anchor, caret)); start !== null && start <= last; start = moveLines(text, start, 1)) {
      const end = lineEnd(text, start);
      spans.push({ start: Math.min(end, start + left), end: Math.min(end, start + right) });
    }
    return spans;
  }

  function changeLines(span: Span, change: (line: string) => string) {
    const start = lineStart(text, span.start);
    const end = lineEnd(text, Math.max(span.start, span.end - 1));
    replace(start, end, text.slice(start, end).split("\n").map(change).join("\n"));
    moveTo(firstNonBlank(text, start));
  }

  const flip = (value: string) => [...value].map((ch) => ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()).join("");

  function operate(operator: string, span: Span & { linewise?: boolean }, command: Pick<Command, "register" | "count">) {
    const { start, end } = span;
    const piece = text.slice(start, end);
    if (operator === "y") {
      store({ text: span.linewise && !piece.endsWith("\n") ? piece + "\n" : piece, kind: span.linewise ? "line" : "char" }, command.register, false);
      const lines = piece.split("\n").length - 1;
      if (span.linewise && lines > 2) message = `${lines} lines copied`;
      if (span.linewise) moveTo(Math.min(caret, start + Math.max(0, caret - lineStart(text, caret))));
      else moveTo(start);
      return;
    }
    if (operator === "=") {
      run("format");
      return;
    }
    if (host.readOnly()) {
      message = "This file can't be changed";
      return;
    }
    switch (operator) {
      case "d": case "c": {
        store({ text: span.linewise && !piece.endsWith("\n") ? piece + "\n" : piece, kind: span.linewise ? "line" : "char" }, command.register, true);
        if (span.linewise && operator === "c") {
          const indent = /^[ \t]*/.exec(piece)![0];
          replace(start, piece.endsWith("\n") ? end - 1 : end, indent);
          mode = "insert";
          caret = start + indent.length;
          insert();
          return;
        }
        // The last line goes with the break before it, since none is after it.
        const from = span.linewise && end === text.length && !piece.endsWith("\n") && start > 0 ? start - 1 : start;
        replace(from, end, "");
        if (operator === "c") {
          mode = "insert";
          caret = start;
          insert();
          return;
        }
        moveTo(span.linewise ? firstNonBlank(text, Math.min(from === start ? start : lineStart(text, from), text.length)) : start);
        break;
      }
      case ">": changeLines(span, (line) => line ? host.indent().repeat(shifts) + line : line); break;
      case "<": {
        const step = host.indent();
        const width = step === "\t" ? 4 : step.length;
        changeLines(span, (line) => {
          let rest = line;
          for (let i = 0; i < shifts; i++) rest = rest.startsWith("\t") ? rest.slice(1) : rest.replace(new RegExp(`^ {1,${width}}`), "");
          return rest;
        });
        break;
      }
      case "gu": case "gU": case "g~": case "g?": {
        const next = operator === "gu" ? piece.toLowerCase() : operator === "gU" ? piece.toUpperCase() : operator === "g~" ? flip(piece)
          : piece.replace(/[a-z]/gi, (ch) => String.fromCharCode(ch.charCodeAt(0) + (ch.toLowerCase() < "n" ? 13 : -13)));
        replace(start, end, next);
        moveTo(start);
        break;
      }
      case "gc":
        act({ do: "comment", from: start, to: Math.max(start, end - (text[end - 1] === "\n" ? 1 : 0)) });
        moveTo(start);
        break;
    }
    finishChange();
  }
  /** How many steps `>` and `<` move a visual selection. */
  let shifts = 1;

  function operateBlock(operator: string, register: string | null) {
    const spans = block();
    const pieces = spans.map((span) => text.slice(span.start, span.end));
    if (operator === "y" || operator === "d" || operator === "c") store({ text: pieces.join("\n"), kind: "block" }, register, operator !== "y");
    const first = spans[0]!.start;
    if (operator !== "y") {
      for (const span of [...spans].reverse()) {
        const piece = text.slice(span.start, span.end);
        replace(span.start, span.end, operator === "gu" ? piece.toLowerCase() : operator === "gU" ? piece.toUpperCase() : operator === "g~" ? flip(piece) : "");
      }
    }
    mode = "normal";
    caret = first;
    column = first - lineStart(text, first);
    if (operator === "c") {
      mode = "insert";
      insert(1, { lines: spans.length, column, fill: false });
    } else {
      moveTo(first);
      if (operator !== "y") finishChange();
    }
  }

  /** Types beside a block: on its first line, and on the others once that is done. */
  function insertBeside(behind: boolean) {
    const spans = block();
    const start = lineStart(text, spans[0]!.start);
    const toEnd = column === Infinity;
    const columns = [anchor, caret].map((at) => at - lineStart(text, at));
    const place = !behind ? Math.min(...columns) : toEnd ? Infinity : Math.max(...columns) + 1;
    const end = lineEnd(text, start);
    if (place !== Infinity && start + place > end) replace(end, end, " ".repeat(start + place - end));
    mode = "insert";
    caret = place === Infinity ? end : start + place;
    insert(1, { lines: spans.length, column: place, fill: behind });
  }

  // Commands

  function put(command: Command, behind: boolean) {
    const from = recall(command.register);
    if (!from) {
      message = `Nothing in register ${command.register ?? "\""}`;
      return;
    }
    const count = command.count ?? 1;
    const over = visual() ? selected() : null;
    let at = caret;
    if (over) {
      const old = { text: text.slice(over.start, over.end), kind: over.linewise ? "line" as const : "char" as const };
      replace(over.start, over.end, over.linewise && from.kind === "char" ? "\n" : "");
      if (command.key !== "P") store(old, null, true);
      mode = "normal";
      at = over.start;
    }
    if (from.kind === "line") {
      const body = (from.text.endsWith("\n") ? from.text : from.text + "\n").repeat(count);
      if (over && !over.linewise) {
        replace(at, at, "\n" + body);
        moveTo(at + 1);
      } else if (over || !behind) {
        const start = lineStart(text, at);
        replace(start, start, body);
        moveTo(firstNonBlank(text, start));
      } else {
        const end = lineEnd(text, at);
        // Without a line break at its end, the last line gets one before.
        if (end === text.length) replace(end, end, "\n" + body.slice(0, -1));
        else replace(end + 1, end + 1, body);
        moveTo(firstNonBlank(text, end + 1));
      }
    } else if (from.kind === "block") {
      const start = lineStart(text, at);
      const inLine = at - start + (behind && !over && lineEnd(text, at) > start ? 1 : 0);
      const pieces = from.text.split("\n");
      const width = Math.max(...pieces.map((piece) => piece.length));
      let line: number | null = start;
      let last = start;
      pieces.forEach((piece, index) => {
        if (index > 0) line = moveLines(text, last, 1);
        if (line === null) {
          replace(text.length, text.length, "\n");
          line = text.length;
        }
        last = line;
        const end = lineEnd(text, line);
        const place = Math.min(end, line + inLine);
        const rest = end > place;
        replace(place, place, " ".repeat(Math.max(0, inLine - (end - line))) + (rest ? piece.padEnd(width).repeat(count) : piece));
      });
      moveTo(start + inLine);
    } else {
      const place = over ? at : behind && lineEnd(text, at) > at ? at + 1 : at;
      replace(place, place, from.text.repeat(count));
      moveTo(from.text.includes("\n") ? place : place + from.text.length * count - 1);
    }
    finishChange();
  }

  function join(lines: number, spaced: boolean, from: number) {
    let at = from;
    for (let i = 0; i < lines; i++) {
      const end = lineEnd(text, at);
      if (end >= text.length) break;
      const next = spaced ? firstNonBlank(text, end + 1) : end + 1;
      const space = spaced && end > lineStart(text, at) && text[end - 1] !== " " && next < lineEnd(text, end + 1) && text[next] !== ")";
      replace(end, next, space ? " " : "");
      caret = end;
      at = end;
    }
    moveTo(caret);
    finishChange();
  }

  /** Adds to the number at or after the caret, as Ctrl+A does. */
  function add(by: number) {
    const start = lineStart(text, caret);
    const number = /0x[0-9a-f]+|-?\d+/gi;
    const line = text.slice(start, lineEnd(text, caret));
    for (let match = number.exec(line); match; match = number.exec(line)) {
      if (start + match.index + match[0].length <= caret) continue;
      const hex = /^0x/i.test(match[0]);
      const sum = Number(match[0]) + by;
      const digits = hex ? "0x" + Math.max(0, sum).toString(16).padStart(match[0].length - 2, "0")
        : /^-?0\d/.test(match[0]) ? (sum < 0 ? "-" : "") + String(Math.abs(sum)).padStart(match[0].replace("-", "").length, "0") : String(sum);
      replace(start + match.index, start + match.index + match[0].length, digits);
      moveTo(start + match.index + digits.length - 1);
      finishChange();
      return;
    }
  }

  function overwrite(ch: string, count: number) {
    const spans = mode === "visualBlock" ? block() : visual() ? [selected()] : [{ start: caret, end: caret + count }];
    if (!visual() && caret + count > lineEnd(text, caret)) return;
    const start = spans[0]!.start;
    if (!visual() && ch === "Enter") {
      replace(caret, caret + count, "\n");
      moveTo(caret + 1);
    } else {
      const with_ = ch === "Enter" ? "\n" : ch === "Tab" ? "\t" : ch;
      for (const span of spans) replace(span.start, span.end, text.slice(span.start, span.end).replace(/[^\n]/g, () => with_));
      const single = !visual();
      mode = "normal";
      moveTo(single ? caret + count - 1 : start);
    }
    finishChange();
  }

  function startVisual(next: Mode) {
    if (mode === next) {
      leaveVisual();
      return;
    }
    if (!visual()) anchor = caret;
    mode = next;
  }

  function leaveVisual() {
    if (!visual()) return;
    lastVisual = { anchor, caret, mode };
    marks.set("<", Math.min(anchor, caret));
    marks.set(">", Math.max(anchor, caret));
    mode = "normal";
    moveTo(caret, true);
  }

  function searchWord(forward: boolean, whole: boolean) {
    const found = textObject(text, caret, "w", false, 1);
    if (!found || !/[\p{L}\p{N}_]/u.test(text.slice(found.start, found.end))) return;
    const word = text.slice(found.start, found.end);
    look(whole ? `\\<${word}\\>` : word, forward, found.start);
  }

  function look(source: string, forward: boolean, from = caret) {
    const pattern = searchPattern(source);
    const found = pattern && findMatch(text, pattern, from, forward);
    if (!pattern || !found) {
      message = pattern ? `Not found: ${source}` : `Not a pattern: ${source}`;
      return;
    }
    shared.search = { pattern, forward, source };
    shared.highlight = true;
    marks.set("'", caret);
    moveTo(found.start);
  }

  function play(played: readonly Played[], times: number) {
    if (playing > 20) return;
    playing++;
    try {
      for (let i = 0; i < times; i++) {
        for (const item of played) {
          if (typeof item !== "string") {
            type(item);
            leaveInsert();
          } else press(item);
        }
      }
    } finally {
      playing--;
    }
  }

  function repeatChange(count: number | null) {
    const { change } = shared;
    if (!change) return;
    const { played, region: over } = change;
    if (over) {
      anchor = caret;
      const line = moveLines(text, caret, over.lines) ?? caret;
      mode = over.mode;
      const from = over.mode === "visualBlock" ? caret - lineStart(text, caret) : 0;
      caret = over.lines ? Math.min(lineLast(text, line), line + from + over.columns) : Math.min(lineLast(text, caret), caret + over.columns);
    }
    // A new count takes the place of the old one.
    const typed = count === null || over ? played : [...String(count), ...dropCount(played)];
    play(typed, 1);
    keys = [];
  }

  const dropCount = (played: readonly Played[]) => {
    let at = 0;
    while (typeof played[at] === "string" && /^[1-9]$/.test(played[at] as string)) at++;
    while (at > 0 && played[at] === "0") at++;
    return played.slice(at);
  };

  const context = (command: Command, at = caret): MotionContext => ({
    text, at, column, count: command.count, arg: command.arg, operator: command.operator !== null, lastFind: shared.lastFind, marks,
    search: shared.search, view: host.view(),
  });

  /** A motion with an operator: what it covers. */
  function covered(command: Command): (Span & { linewise?: boolean }) | null {
    const operator = command.operator!;
    if (command.object) return textObject(text, caret, command.object.name, command.object.around, command.count ?? 1);
    if (command.key === operator) {
      const last = (command.count ?? 1) > 1 ? moveLines(text, caret, command.count! - 1) ?? caret : caret;
      return { start: lineStart(text, caret), end: Math.min(text.length, lineEnd(text, last) + 1), linewise: true };
    }
    // `cw` changes to the end of the word and leaves the space after it.
    const key = operator === "c" && (command.key === "w" || command.key === "W") && !/\s/.test(text[caret] ?? " ") ? (command.key === "w" ? "e" : "E") : command.key;
    const ends = key !== command.key && command.count === null && /\s|^$/.test(text[caret + 1] ?? "");
    const moved = ends ? { to: caret, inclusive: true } : motion(key, context(command));
    if (!moved) return null;
    note(command);
    const [start, end] = moved.to < caret ? [moved.to, caret] : [caret, moved.to];
    if (moved.linewise) return { start: lineStart(text, start), end: Math.min(text.length, lineEnd(text, end) + 1), linewise: true };
    return { start, end: Math.min(text.length, moved.inclusive ? end + 1 : end) };
  }

  function note(command: Command) {
    if ("fFtT".includes(command.key) && command.arg) shared.lastFind = { key: command.key, char: command.arg };
  }

  function execute(command: Command) {
    const count = command.count ?? 1;
    if (command.operator) {
      const span = covered(command);
      if (span && (span.end > span.start || command.operator === "c")) {
        shifts = 1;
        operate(command.operator, span, command);
      }
      return;
    }
    if (visual() && command.object) {
      const found = textObject(text, caret, command.object.name, command.object.around, count);
      if (!found) return;
      anchor = anchor === caret ? found.start : Math.min(anchor, found.start);
      caret = Math.max(found.start, found.end - 1);
      if (found.linewise && mode === "visual") mode = "visualLine";
      return;
    }
    if (MOTIONS.has(command.key)) {
      const moved = motion(command.key, context(command));
      note(command);
      if (!moved) return;
      if (["gg", "G", "%", "n", "N", "'", "`", "H", "M", "L", "{", "}"].includes(command.key)) marks.set("'", caret);
      if (command.key === "n" || command.key === "N") shared.highlight = true;
      moveTo(moved.to, moved.vertical);
      if (command.key === "$" || command.key === "End") column = Infinity;
      return;
    }
    if (visual() && visualCommand(command, count)) return;
    normalCommand(command, count);
  }

  /** The size of a block, for `.` to take as large a one at the caret. */
  function rememberBlock() {
    const columns = [anchor, caret].map((at) => at - lineStart(text, at));
    region = { lines: Math.abs(lineOf(text, caret) - lineOf(text, anchor)), columns: Math.abs(columns[0]! - columns[1]!), mode: "visualBlock" };
  }

  function visualCommand(command: Command, count: number): boolean {
    const same: Record<string, string> = { x: "d", Delete: "d", s: "c", u: "gu", U: "gU", "~": "g~" };
    const whole: Record<string, string> = { X: "d", D: "d", Y: "y", C: "c", S: "c", R: "c" };
    const key = same[command.key] ?? whole[command.key] ?? command.key;
    const upper = command.key in whole;
    if (OPERATORS.has(key)) {
      if (mode === "visualBlock" && !upper && (PAIRED.has(key) || key === "gu" || key === "gU" || key === "g~")) {
        lastVisual = { anchor, caret, mode };
        if (key !== "y") rememberBlock();
        operateBlock(key, command.register);
        return true;
      }
      if (upper || (mode === "visualBlock" && (key === "<" || key === ">"))) mode = "visualLine";
      const span = selected();
      region = { lines: lineOf(text, span.end - 1) - lineOf(text, span.start), columns: 0, mode };
      region.columns = region.lines ? span.end - 1 - lineStart(text, span.end - 1) : span.end - 1 - span.start;
      leaveVisual();
      shifts = count;
      if (key === "y") caret = span.start;
      operate(key, span, command);
      if (key === "y" || key === "=") region = null;
      return true;
    }
    switch (command.key) {
      case "v": startVisual("visual"); return true;
      case "V": startVisual("visualLine"); return true;
      case "C-v": startVisual("visualBlock"); return true;
      case "o": case "O": [anchor, caret] = [caret, anchor]; column = caret - lineStart(text, caret); return true;
      case "p": case "P": put(command, true); return true;
      case "J": case "gJ": {
        const { start, end } = selected();
        leaveVisual();
        join(Math.max(1, lineOf(text, Math.max(start, end - 1)) - lineOf(text, start)), command.key === "J", start);
        return true;
      }
      case "I": case "A": {
        if (mode === "visualBlock") {
          lastVisual = { anchor, caret, mode };
          rememberBlock();
          insertBeside(command.key === "A");
        } else {
          const { start, end } = selected();
          leaveVisual();
          caret = command.key === "I" ? start : end;
          insert();
        }
        return true;
      }
      case "r": overwrite(command.arg ?? "", 1); return true;
      case "C-a": case "C-x": leaveVisual(); add(command.key === "C-a" ? count : -count); return true;
      case "*": case "#": {
        const { start, end } = selected();
        leaveVisual();
        look(text.slice(start, end).replace(/[\\.*[\]^$/]/g, "\\$&"), command.key === "*", start);
        return true;
      }
      default: return false;
    }
  }

  function normalCommand(command: Command, count: number) {
    const changing = "iaIAoOxXsSDCpPJr~R.".includes(command.key) || ["gi", "gI", "gJ", "gp", "gP", "Delete", "C-a", "C-x"].includes(command.key);
    if (changing && host.readOnly()) {
      message = "This file can't be changed";
      return;
    }
    const alias = (operator: string, key: string) => execute({ ...command, operator, key });
    switch (command.key) {
      case "i": case "Insert": insert(count); return;
      case "a": caret = Math.min(lineEnd(text, caret), caret + 1); insert(count); return;
      case "I": case "gI": caret = command.key === "I" ? firstNonBlank(text, caret) : lineStart(text, caret); insert(count); return;
      case "A": caret = lineEnd(text, caret); insert(count); return;
      case "gi": caret = Math.min(text.length, marks.get("^") ?? caret); insert(count); return;
      case "o": case "O": {
        const indent = text.slice(lineStart(text, caret), firstNonBlank(text, caret));
        const place = command.key === "o" ? lineEnd(text, caret) : lineStart(text, caret);
        const extra = command.key === "o" && /[([{:]\s*$/.test(text.slice(lineStart(text, caret), place)) ? host.indent() : "";
        replace(place, place, command.key === "o" ? "\n" + indent + extra : indent + "\n");
        caret = place + indent.length + extra.length + (command.key === "o" ? 1 : 0);
        insert(1);
        return;
      }
      case "x": case "Delete": if (caret < lineEnd(text, caret)) operate("d", { start: caret, end: Math.min(lineEnd(text, caret), caret + count) }, command); return;
      case "X": if (caret > lineStart(text, caret)) operate("d", { start: Math.max(lineStart(text, caret), caret - count), end: caret }, command); return;
      case "s": operate("c", { start: caret, end: Math.min(lineEnd(text, caret), caret + count) }, command); return;
      case "S": alias("c", "c"); return;
      case "D": if (caret < lineEnd(text, caret)) alias("d", "$"); return;
      case "C": operate("c", { start: caret, end: lineEnd(text, count > 1 ? moveLines(text, caret, count - 1) ?? caret : caret) }, command); return;
      case "Y": alias("y", "y"); return;
      case "p": case "gp": put(command, true); return;
      case "P": case "gP": put(command, false); return;
      case "J": join(Math.max(1, count - 1), true, caret); return;
      case "gJ": join(Math.max(1, count - 1), false, caret); return;
      case "r": overwrite(command.arg ?? "", count); return;
      case "R": mode = "replace"; insertion = { text, caret, count: 1 }; return;
      case "~": {
        const end = Math.min(lineEnd(text, caret), caret + count);
        if (end === caret) return;
        operate("g~", { start: caret, end }, command);
        moveTo(end);
        return;
      }
      case "C-a": add(count); return;
      case "C-x": add(-count); return;
      case "u": case "C-r": stepBack(count, command.key === "C-r"); return;
      case ".": repeatChange(command.count); return;
      case "v": startVisual("visual"); return;
      case "V": startVisual("visualLine"); return;
      case "C-v": case "C-q": startVisual("visualBlock"); return;
      case "gv":
        if (lastVisual) {
          ({ anchor, mode } = lastVisual);
          moveTo(Math.min(lastVisual.caret, text.length));
        }
        return;
      case "m": marks.set(command.arg ?? "", caret); return;
      case "q":
        if (recording) {
          shared.macros.set(recording.name, recording.played.slice(0, -1));
          recording = null;
        } else if (/^[a-z0-9]$/i.test(command.arg ?? "")) recording = { name: command.arg!.toLowerCase(), played: [] };
        return;
      case "@": {
        const name = command.arg === "@" ? shared.lastMacro : (command.arg ?? "").toLowerCase();
        const macro = shared.macros.get(name);
        if (!macro) {
          message = `No macro in ${name}`;
          return;
        }
        shared.lastMacro = name;
        play(macro, count);
        return;
      }
      case "*": case "#": searchWord(command.key === "*", true); return;
      case "g*": case "g#": searchWord(command.key === "g*", false); return;
      case "gn": {
        const found = shared.search && findMatch(text, shared.search.pattern, caret - 1, true);
        if (found) {
          mode = "visual";
          anchor = found.start;
          caret = Math.max(found.start, found.end - 1);
        }
        return;
      }
      case "&": ex(shared.lastSubstitute); return;
      case "C-d": case "C-u": case "C-f": case "C-b": case "PageDown": case "PageUp": {
        const view = host.view();
        const page = Math.max(1, view.last - view.first);
        const lines = (command.key === "C-d" || command.key === "C-u" ? Math.ceil(page / 2) : page) * count * ("C-d C-f PageDown".includes(command.key) ? 1 : -1);
        const start = moveLines(text, caret, lines);
        act({ do: "scrollLines", lines });
        if (start !== null) moveTo(Math.min(lineLast(text, start), start + column), true);
        return;
      }
      case "C-e": act({ do: "scrollLines", lines: count }); return;
      case "C-y": act({ do: "scrollLines", lines: -count }); return;
      case "zz": case "z.": act({ do: "scroll", to: "center" }); return;
      case "zt": case "zEnter": act({ do: "scroll", to: "top" }); return;
      case "zb": case "z-": act({ do: "scroll", to: "bottom" }); return;
      default: {
        const known: Record<string, WindowCommand> = {
          ZZ: "saveClose", ZQ: "closeAnyway", gd: "definition", gD: "definition", gr: "usages", K: "hover", gh: "hover", gt: "nextTab", gT: "previousTab",
          "C-wv": "splitRight", "C-ws": "splitDown", "C-ww": "nextPane", "C-wC-w": "nextPane", "C-wl": "nextPane", "C-wh": "nextPane", "C-wj": "nextPane", "C-wk": "nextPane",
          "C-wq": "close", "C-wc": "close", "C-o": "back", "C-i": "forward", Tab: "forward", "]d": "nextProblem", "[d": "previousProblem",
          za: "toggleFold", zo: "unfold", zc: "fold", zM: "foldAll", zR: "unfoldAll", "g.": "actions", "C-]": "definition", "C-t": "back",
        };
        const window = known[command.key];
        if (window) run(window);
      }
    }
  }

  // The line below: `:`, `/` and `?`

  function ex(line: string) {
    const lines = (at: number) => startOfLine(text, at);
    const result = runEx(line, { text, line: lineOf(text, caret), marks: (name) => (marks.has(name) ? lineOf(text, marks.get(name)!) : null), lastSearch: shared.search?.source ?? "", lastSubstitute: shared.lastSubstitute });
    if ("error" in result) {
      message = result.error;
      return;
    }
    if (result.substitute) shared.lastSubstitute = result.substitute;
    if (result.highlight !== undefined) shared.highlight = result.highlight;
    if (result.edit) {
      if (host.readOnly()) {
        message = "This file can't be changed";
        return;
      }
      replace(0, text.length, result.edit.text);
      moveTo(firstNonBlank(text, lines(result.edit.line)));
      current = [];
    }
    if (result.goto !== undefined) {
      marks.set("'", caret);
      moveTo(firstNonBlank(text, lines(result.goto)));
    }
    if (result.operate) {
      const { operator, first, last, register } = result.operate;
      operate(operator, { start: lines(first), end: Math.min(text.length, lineEnd(text, lines(last)) + 1), linewise: true }, { register, count: null });
    }
    if (result.normal) {
      let shift = 0;
      const count = () => text.split("\n").length;
      for (const line of result.normal.lines) {
        const was = count();
        moveTo(lines(line + shift));
        play([...result.normal.keys, "Escape"], 1);
        shift += count() - was;
      }
    }
    if (result.message) message = result.message;
    for (const action of result.actions ?? []) act(action);
  }

  function pressPrompt(key: string) {
    const { kind, text: typed } = prompt!;
    if (key === "Escape" || key === "C-c" || key === "C-[" || (key === "Backspace" && !typed)) {
      prompt = null;
      return;
    }
    if (key === "Enter") {
      prompt = null;
      if (typed) shared.history[kind] = [typed, ...shared.history[kind].filter((line) => line !== typed)].slice(0, 50);
      historyAt = -1;
      if (kind === ":") {
        ex(typed);
        if (visual()) leaveVisual();
      } else look(typed || shared.search?.source || "", kind === "/");
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      historyAt = Math.max(-1, Math.min(shared.history[kind].length - 1, historyAt + (key === "ArrowUp" ? 1 : -1)));
      prompt = { kind, text: shared.history[kind][historyAt] ?? "" };
      return;
    }
    if (key === "Backspace") prompt = { kind, text: typed.slice(0, -1) };
    else if (key === "C-u") prompt = { kind, text: "" };
    else if (key === "C-w") prompt = { kind, text: typed.replace(/\S+\s*$/, "") };
    else if ([...key].length === 1) prompt = { kind, text: typed + key };
  }

  function pressReplace(key: string) {
    if (key === "Escape" || key === "C-c" || key === "C-[") {
      const started = insertion;
      if (started) {
        const change = difference(started.text, text, started.caret);
        current = ["R", ...[...change.text].map((ch) => ch === "\n" ? "Enter" : ch), "Escape"];
        finishChange();
      }
      leaveInsert();
      return;
    }
    if (key === "Backspace") {
      if (insertion && caret > insertion.caret) {
        const was = insertion.text[caret - 1];
        replace(caret - 1, caret, was && was !== "\n" ? was : "");
        caret--;
      }
      return;
    }
    const ch = key === "Enter" ? "\n" : key === "Tab" ? "\t" : key;
    if ([...ch].length !== 1) return;
    replace(caret, ch !== "\n" && caret < lineEnd(text, caret) ? caret + 1 : caret, ch);
    caret++;
  }

  /** Takes a key as the DOM names it, with `C-` before it for Control. */
  function press(key: string) {
    message = "";
    take(key);
    if (!typing()) commit();
  }

  function take(key: string) {
    if (recording && !playing) recording.played.push(key);
    if (prompt) {
      pressPrompt(key);
      return;
    }
    if (mode === "replace") {
      pressReplace(key);
      return;
    }
    if (mode === "insert") {
      // Only what comes before the editor has the keyboard, or from a macro.
      if (key === "Escape" || key === "C-c" || key === "C-[") leaveInsert();
      else if (key === "Backspace") {
        if (caret > 0) replace(--caret, caret + 1, "");
      } else {
        const ch = key === "Enter" ? "\n" : key === "Tab" ? "\t" : key;
        if ([...ch].length === 1) {
          replace(caret, caret, ch);
          caret += ch.length;
        }
      }
      return;
    }
    if (key === "Escape" || key === "C-c" || key === "C-[") {
      if (!keys.length && !visual()) shared.highlight = false;
      keys = [];
      leaveVisual();
      return;
    }
    if (keys.length === 0 && (key === ":" || key === "/" || key === "?")) {
      const range = key === ":" && visual() ? "'<,'>" : "";
      if (range) {
        marks.set("<", Math.min(anchor, caret));
        marks.set(">", Math.max(anchor, caret));
      }
      prompt = { kind: key, text: range };
      return;
    }
    keys.push(key);
    const command = parse(keys, visual(), recording !== null);
    if (command === "more") return;
    const pressed = keys;
    keys = [];
    if (!command) return;
    if (!playing) current = [...pressed];
    const was = text;
    execute(command);
    if (!typing() && was === text && !playing) current = [];
  }

  return {
    press,
    /** The text or the caret changed in the editor: typing, a click, another program. */
    sync(next: { text: string; anchor: number; caret: number }) {
      const changed = next.text !== text;
      if (changed && mode !== "insert") {
        const change = difference(text, next.text);
        for (const [name, at] of marks) if (at >= change.start + change.removed) marks.set(name, at + change.text.length - change.removed);
      }
      text = next.text;
      caret = Math.min(next.caret, text.length);
      if (typing()) return;
      if (changed) commit();
      if (next.anchor !== next.caret) {
        // A selection made with the mouse is one of visual mode; its end is after its last character.
        if (!visual()) mode = "visual";
        anchor = next.anchor;
        if (next.caret > next.anchor) caret--;
        else anchor = Math.max(caret, anchor - 1);
        column = caret - lineStart(text, caret);
        return;
      }
      if (visual()) mode = "normal";
      moveTo(caret);
    },
    /** Starts anew on another text, with nothing to undo. */
    reset() {
      committed = text;
      done.length = undone.length = 0;
    },
    /** What was typed until now, when Escape leaves the editor's insert mode. */
    escape(next: { text: string; caret: number }) {
      text = next.text;
      caret = next.caret;
      marks.set("^", caret);
      if (recording && insertion && !playing) {
        const change = difference(insertion.text, text, insertion.caret);
        recording.played.push({ offset: change.start - insertion.caret, removed: change.removed, text: change.text });
      }
      leaveInsert();
      commit();
    },
    /** What to show and do after a key. The actions are handed out once. */
    takeActions() {
      const taken = actions;
      actions = [];
      return taken;
    },
    state: () => ({
      text,
      caret,
      anchor,
      mode,
      /** The piece of each line that a block selects. */
      block: mode === "visualBlock" ? block() : null,
      prompt,
      message,
      recording: recording?.name ?? null,
      pending: keys.join(""),
      highlight: shared.highlight ? shared.search?.pattern ?? null : null,
      /** The selection as the editor holds it: past its last character. */
      selection: !visual() ? { anchor: caret, head: caret }
        : mode === "visualLine" ? (({ start, end }) => (caret >= anchor ? { anchor: start, head: Math.max(start, end - (text[end - 1] === "\n" ? 1 : 0)) } : { anchor: Math.max(start, end - (text[end - 1] === "\n" ? 1 : 0)), head: start }))(selected())
        : caret >= anchor ? { anchor, head: Math.min(text.length, caret + 1) } : { anchor: Math.min(text.length, anchor + 1), head: caret },
    }),
  };
}

export type Vim = ReturnType<typeof createVim>;
