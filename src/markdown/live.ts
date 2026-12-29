// Markdown drawn as it will look while it is edited: the marks around a word
// hide until the caret comes to them, headings are large, lists have bullets.
// The text stays the file's own; only how it is drawn changes.
import type { ViewStyle } from "nsh";
import type { EditorDecoration } from "nsh/base";

export type LiveStyle = {
  size: number;
  mono: string;
  link: string;
  muted: string;
  code: string;
  codeBackground: string;
  quote: string;
};

const HEADING_SCALE = [1.7, 1.45, 1.25, 1.1, 1, 1];

/** The editor colors a range's text by its style too, which the type of a view's style doesn't say. */
const ink = (color: string, rest: ViewStyle = {}): ViewStyle => ({ color, ...rest }) as ViewStyle;

type Add = (line: number, from: number, to: number, rest: Omit<EditorDecoration, "range">) => void;

/** Marks and words within one line of text, from `at` on. */
function inline(line: number, text: string, at: number, style: LiveStyle, add: Add) {
  const hide = (from: number, to: number) => add(line, from, to, { label: "" });
  // One pattern, tried from the left: code first, since nothing counts inside it.
  const pattern = /(`+)(?!`)(.+?)(?<!`)\1(?!`)|(!?)\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)|(\*\*|__)(?=\S)(.+?)(?<=\S)\6|(~~)(?=\S)(.+?)(?<=\S)~~|(?<![\w*])([*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\10(?![\w*])|\\([\\`*_{}[\]()#+\-.!~|>])/g;
  pattern.lastIndex = at;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index;
    const end = start + match[0].length;
    const within = (marks: number, rest: Omit<EditorDecoration, "range">) => {
      hide(start, start + marks);
      add(line, start + marks, end - marks, rest);
      hide(end - marks, end);
      inline(line, text.slice(0, end - marks), start + marks, style, add);
    };
    if (match[1]) {
      hide(start, start + match[1].length);
      add(line, start + match[1].length, end - match[1].length, { fontFamily: style.mono, style: ink(style.code, { backgroundColor: style.codeBackground }) });
      hide(end - match[1].length, end);
    } else if (match[4] !== undefined) {
      const words = start + match[3]!.length + 1;
      hide(start, words);
      add(line, words, words + match[4].length, { class: "underline", style: ink(style.link) });
      hide(words + match[4].length, end);
    } else if (match[6]) within(2, { fontWeight: 700 });
    else if (match[8]) within(2, { class: "line-through", style: ink(style.muted) });
    else if (match[10]) within(1, { class: "italic" });
    else hide(start, start + 1);
  }
}

/** The decorations that make `text` look rendered. */
export function liveDecorations(text: string, style: LiveStyle): EditorDecoration[] {
  const items: EditorDecoration[] = [];
  const add: Add = (line, from, to, rest) => {
    if (to > from) items.push({ range: { start: { line, column: from }, end: { line, column: to } }, ...rest });
  };
  const lines = text.split("\n");
  let fence: string | null = null;
  let front = lines[0] === "---" && lines.indexOf("---", 1) > 0;
  lines.forEach((content, line) => {
    const whole = (rest: Omit<EditorDecoration, "range">) => add(line, 0, content.length, rest);
    if (front) {
      whole({ fontFamily: style.mono, style: ink(style.muted) });
      if (line > 0 && content === "---") front = false;
      return;
    }
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(content)?.[1];
    if (fence !== null || mark) {
      const closes: boolean = fence !== null && mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && content.trim() === mark;
      items.push({ range: { start: { line, column: 0 }, end: { line, column: content.length } }, fontFamily: style.mono, lineStyle: { backgroundColor: style.codeBackground }, style: ink(mark && (fence === null || closes) ? style.muted : style.code) });
      fence = fence === null ? mark! : closes ? null : fence;
      return;
    }
    const heading = /^(\s{0,3}(#{1,6})\s+)\S/.exec(content);
    if (heading) {
      const scale = HEADING_SCALE[heading[2]!.length - 1]!;
      add(line, 0, heading[1]!.length, { label: "" });
      add(line, heading[1]!.length, content.length, { fontSize: Math.round(style.size * scale), fontWeight: 600 });
      inline(line, content, heading[1]!.length, style, add);
      return;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(content)) {
      whole({ label: "─".repeat(32), labelStyle: ink(style.muted) });
      return;
    }
    if (/^\s*\|.*\|\s*$/.test(content)) {
      whole({ fontFamily: style.mono, style: /^[\s|:-]+$/.test(content) ? ink(style.muted) : undefined });
      return;
    }
    let at = 0;
    const quote = /^(\s{0,3}>\s?)+/.exec(content)?.[0];
    if (quote) {
      add(line, 0, quote.length, { label: "▎ ".repeat(quote.split(">").length - 1), labelStyle: ink(style.muted) });
      add(line, quote.length, content.length, { style: ink(style.quote) });
      at = quote.length;
    }
    const item = /^(\s*)([-*+])(\s+)(\[[ xX]\]\s)?/.exec(content.slice(at));
    if (item) {
      const from = at + item[1]!.length;
      const box = item[4]?.trim();
      at += item[0].length;
      add(line, from, at, { label: box ? (box === "[ ]" ? "☐ " : "☑ ") : "• ", labelStyle: ink(style.muted) });
      if (box && box !== "[ ]") add(line, at, content.length, { class: "line-through", style: ink(style.muted) });
    }
    inline(line, content, at, style, add);
  });
  return items;
}
