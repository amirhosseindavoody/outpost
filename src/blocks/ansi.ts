// Terminal output saved to a file (a build log, `script` output) holds escape
// codes. The colored-output viewer draws their colors and styles and drops the
// rest (cursor moves, titles, links), so the text reads as it did in the
// terminal instead of as `^[[31m` noise.

export type AnsiStyle = {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
};

export type AnsiSpan = AnsiStyle & { text: string };
export type AnsiLine = AnsiSpan[];

/** The 16 base colors: a theme-neutral palette that reads on light and dark. */
export const ANSI_COLORS = [
  "#000000", "#c23621", "#25bc24", "#adad27", "#492ee1", "#d338d3", "#33bbc8", "#cbcccd",
  "#818383", "#fc391f", "#31e722", "#eaec23", "#5833ff", "#f935f8", "#14f0f0", "#e9ebeb",
];

function hex(value: number): string {
  return value.toString(16).padStart(2, "0");
}

/** A color of the 256-color table. */
export function color256(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined;
  if (index < 16) return ANSI_COLORS[index];
  if (index < 232) {
    const n = index - 16;
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    return `#${hex(level(Math.floor(n / 36)))}${hex(level(Math.floor(n / 6) % 6))}${hex(level(n % 6))}`;
  }
  const gray = 8 + (index - 232) * 10;
  return `#${hex(gray)}${hex(gray)}${hex(gray)}`;
}

/** Applies one SGR parameter list (`1;31`, `38;5;208`, `38;2;255;0;0`) to `style`. */
export function applySgr(style: AnsiStyle, params: string): AnsiStyle {
  const codes = params === "" ? [0] : params.split(/[;:]/).map((part) => (part === "" ? 0 : Number(part)));
  let next: AnsiStyle = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 27) delete next.inverse;
    else if (code >= 30 && code <= 37) next.fg = ANSI_COLORS[code - 30];
    else if (code >= 90 && code <= 97) next.fg = ANSI_COLORS[code - 90 + 8];
    else if (code >= 40 && code <= 47) next.bg = ANSI_COLORS[code - 40];
    else if (code >= 100 && code <= 107) next.bg = ANSI_COLORS[code - 100 + 8];
    else if (code === 39) delete next.fg;
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) {
      const key = code === 38 ? "fg" : "bg";
      if (codes[i + 1] === 5) {
        const value = color256(codes[i + 2] ?? -1);
        if (value) next[key] = value;
        i += 2;
      } else if (codes[i + 1] === 2) {
        const [r, g, b] = [codes[i + 2], codes[i + 3], codes[i + 4]].map((v) => Math.max(0, Math.min(255, v ?? 0)));
        next[key] = `#${hex(r!)}${hex(g!)}${hex(b!)}`;
        i += 4;
      }
    }
  }
  return next;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.dim === !!b.dim
    && !!a.italic === !!b.italic && !!a.underline === !!b.underline && !!a.inverse === !!b.inverse;
}

/** Splits terminal output into lines of styled spans. Colors and styles are
 * kept; other escape sequences are dropped. A carriage return starts the line
 * over (a progress bar keeps its last state), and a backspace removes the
 * character before it. */
export function parseAnsi(text: string, style: AnsiStyle = {}): { lines: AnsiLine[]; style: AnsiStyle } {
  const lines: AnsiLine[] = [];
  let line: AnsiLine = [];
  let current: AnsiStyle = { ...style };
  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    const last = line[line.length - 1];
    if (last && sameStyle(last, current)) last.text += buffer;
    else line.push({ ...current, text: buffer });
    buffer = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\x1b") {
      flush();
      const next = text[i + 1];
      if (next === "[") {
        let end = i + 2;
        while (end < text.length && !/[@-~]/.test(text[end]!)) end++;
        if (end >= text.length) break;
        if (text[end] === "m") current = applySgr(current, text.slice(i + 2, end).replace(/^[?<=>]/, ""));
        i = end + 1;
        continue;
      }
      if (next === "]" || next === "P" || next === "_" || next === "^") {
        // OSC, DCS, APC, PM: up to BEL or ST (ESC \).
        let end = i + 2;
        while (end < text.length && text[end] !== "\x07" && !(text[end] === "\x1b" && text[end + 1] === "\\")) end++;
        i = end >= text.length ? end : text[end] === "\x07" ? end + 1 : end + 2;
        continue;
      }
      i += next === undefined ? 1 : 2;
      continue;
    }
    if (ch === "\n") {
      flush();
      lines.push(line);
      line = [];
    } else if (ch === "\r") {
      if (text[i + 1] !== "\n") {
        buffer = "";
        line = [];
      }
    } else if (ch === "\b") {
      if (buffer) buffer = buffer.slice(0, -1);
      else {
        const last = line[line.length - 1];
        if (last) {
          last.text = last.text.slice(0, -1);
          if (!last.text) line.pop();
        }
      }
    } else if (ch === "\t" || ch >= " ") {
      buffer += ch;
    }
    i++;
  }
  flush();
  if (line.length || !text.endsWith("\n")) lines.push(line);
  return { lines, style: current };
}

/** The plain text of a line. */
export function lineText(line: AnsiLine): string {
  return line.map((span) => span.text).join("");
}
