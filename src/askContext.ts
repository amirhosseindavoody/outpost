import type { TranscriptItem } from "./agentTranscript";

export type AskPoint = { line: number; column: number };
export type AskSelection = { anchor: AskPoint; head: AskPoint };
export type AskCaret = { line: number; column: number };
export type AskContext = {
  file: string;
  line: number | null;
  excerpt: string;
  truncated: boolean;
  caret: AskCaret | null;
};

const CONTEXT_LIMIT = 4000;
const QUESTION_LIMIT = 4000;

type Span = { text: string; start: number; end: number };

function linesOf(text: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index !== text.length && text[index] !== "\n") continue;
    let end = index;
    if (end > start && text[end - 1] === "\r") end -= 1;
    spans.push({ text: text.slice(start, end), start, end });
    start = index + 1;
  }
  return spans;
}

export function lineAt(text: string, line: number): string {
  if (line < 1) return "";
  return linesOf(text)[line - 1]?.text ?? "";
}

function pointOffset(text: string, point: AskPoint): number {
  const spans = linesOf(text);
  const span = spans[Math.max(0, point.line)] ?? spans[spans.length - 1];
  if (!span) return 0;
  const column = Math.max(0, Math.min(span.text.length, point.column));
  return span.start + column;
}

export function selectionText(text: string, selection: AskSelection | null): string {
  if (!selection) return "";
  const start = pointOffset(text, selection.anchor);
  const end = pointOffset(text, selection.head);
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  if (to <= from) return "";
  return text.slice(from, to);
}

function offsetToPoint(text: string, offset: number): AskPoint {
  const spans = linesOf(text);
  const clamped = Math.max(0, Math.min(offset, text.length));
  for (let line = 0; line < spans.length; line += 1) {
    const span = spans[line]!;
    const next = line + 1 < spans.length ? spans[line + 1]!.start : text.length + 1;
    if (clamped < next || line === spans.length - 1) {
      return { line, column: Math.max(0, Math.min(span.text.length, clamped - span.start)) };
    }
  }
  return { line: 0, column: 0 };
}

export type AnswerEdit = {
  text: string;
  range: { start: AskPoint; end: AskPoint };
};

export function insertAnswer(
  text: string,
  answer: string,
  caret: AskPoint | null,
  selection: AskSelection | null,
): AnswerEdit | null {
  if (!answer) return null;
  let start: number;
  let end: number;
  if (selection && selectionText(text, selection)) {
    const anchor = pointOffset(text, selection.anchor);
    const head = pointOffset(text, selection.head);
    start = Math.min(anchor, head);
    end = Math.max(anchor, head);
  } else {
    const point = caret ?? selection?.head ?? { line: 0, column: 0 };
    start = pointOffset(text, point);
    end = start;
  }
  return {
    text: text.slice(0, start) + answer + text.slice(end),
    range: { start: offsetToPoint(text, start), end: offsetToPoint(text, end) },
  };
}

function clip(text: string): { text: string; truncated: boolean } {
  if (text.length <= CONTEXT_LIMIT) return { text, truncated: false };
  return { text: text.slice(0, CONTEXT_LIMIT), truncated: true };
}

export function editorAskContext(input: {
  path: string | null;
  text: string;
  caret: AskCaret | null;
  selection: AskSelection | null;
}): AskContext {
  const file = input.path ?? "";
  const selected = selectionText(input.text, input.selection);
  if (selected.trim()) {
    const clipped = clip(selected);
    const line = Math.min(input.selection!.anchor.line, input.selection!.head.line) + 1;
    return { file, line, excerpt: clipped.text, truncated: clipped.truncated, caret: input.caret };
  }
  const line = input.caret && input.caret.line >= 1 ? input.caret.line : (input.text ? 1 : null);
  const clipped = clip(line ? lineAt(input.text, line) : "");
  return { file, line, excerpt: clipped.text, truncated: clipped.truncated, caret: input.caret };
}

export function askMessage(context: AskContext, question: string): string {
  const lines: string[] = [];
  if (context.file) lines.push(`File: ${context.file}`);
  if (context.line) lines.push(`Line: ${context.line}`);
  if (context.caret) lines.push(`Caret: line ${context.caret.line}, column ${context.caret.column}`);
  if (context.excerpt) {
    lines.push("Context:");
    lines.push(context.excerpt);
    if (context.truncated) lines.push("[truncated]");
  }
  lines.push("Question:");
  lines.push(question.trim().slice(0, QUESTION_LIMIT));
  return lines.join("\n");
}

/** The assistant text from the most recent turn, including text around tool calls. */
export function askAnswer(items: readonly TranscriptItem[]): string {
  const parts: string[] = [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.kind === "user") break;
    if (item?.kind === "assistant") parts.unshift(item.text);
  }
  return parts.join("");
}

export function askContextFileLabel(context: AskContext): string {
  if (!context.file) return "No file is open.";
  return context.line ? `${context.file}:${context.line}` : context.file;
}

export function askContextExcerptLabel(context: AskContext): string {
  const flat = context.excerpt.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > 120 ? `${flat.slice(0, 120)}...` : flat;
}
