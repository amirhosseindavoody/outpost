import type { EditorDecoration, EditorSelection } from "nsh/base";

export type FoldRange = { startLine: number; endLine: number };

export type EditorViewState = {
  folds: FoldRange[];
  showWhitespaces?: boolean;
  indentGuides?: boolean;
  activeLine?: boolean;
  rulers?: number[];
  readOnly?: boolean;
};

const MAX_FOLDS = 200;
const MAX_VIEWS = 200;
const MAX_RULERS = 16;
const MAX_OCCURRENCES = 50;

export function sameFolds(left: FoldRange[], right: FoldRange[]): boolean {
  return left.length === right.length
    && left.every((fold, index) => fold.startLine === right[index]?.startLine && fold.endLine === right[index]?.endLine);
}

export function parseRulerText(text: string): number[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.toLowerCase() === "none") return [];
  const parts = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length > MAX_RULERS) throw new Error("Use at most 16 ruler columns");
  const rulers: number[] = [];
  for (const part of parts) {
    if (!/^[1-9]\d{0,3}$/.test(part)) throw new Error("Ruler columns must be numbers from 1 to 1000");
    const value = Number(part);
    if (value < 1 || value > 1000) throw new Error("Ruler columns must be numbers from 1 to 1000");
    if (!rulers.includes(value)) rulers.push(value);
  }
  return rulers;
}

export function formatRulerText(rulers: number[]): string {
  return rulers.join(", ");
}

export function sanitizeRulers(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rulers: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 1000) continue;
    if (!rulers.includes(item)) rulers.push(item);
    if (rulers.length >= MAX_RULERS) break;
  }
  return rulers;
}

export function sanitizeEditorViews(value: unknown): Record<string, EditorViewState> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const views: Record<string, EditorViewState> = {};
  for (const [path, raw] of Object.entries(value)) {
    if (Object.keys(views).length >= MAX_VIEWS) break;
    if (!path || path.includes("\0") || path.length > 4096) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const folds: FoldRange[] = [];
    if (Array.isArray(entry.folds)) {
      for (const fold of entry.folds) {
        if (!fold || typeof fold !== "object") continue;
        const startLine = (fold as { startLine?: unknown }).startLine;
        const endLine = (fold as { endLine?: unknown }).endLine;
        if (typeof startLine !== "number" || typeof endLine !== "number") continue;
        if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) continue;
        if (startLine < 0 || endLine < startLine) continue;
        folds.push({ startLine, endLine });
        if (folds.length >= MAX_FOLDS) break;
      }
    }
    const view: EditorViewState = { folds };
    if (typeof entry.showWhitespaces === "boolean") view.showWhitespaces = entry.showWhitespaces;
    if (typeof entry.indentGuides === "boolean") view.indentGuides = entry.indentGuides;
    if (typeof entry.activeLine === "boolean") view.activeLine = entry.activeLine;
    if (typeof entry.readOnly === "boolean") view.readOnly = entry.readOnly;
    const rulers = sanitizeRulers(entry.rulers);
    if (rulers && rulers.length) view.rulers = rulers;
    const empty = folds.length === 0
      && view.showWhitespaces === undefined
      && view.indentGuides === undefined
      && view.activeLine === undefined
      && view.readOnly === undefined
      && !view.rulers;
    if (!empty) views[path] = view;
  }
  return Object.keys(views).length ? views : undefined;
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function wordOnLine(row: string, line: number, start: number, end: number): { word: string; line: number; column: number } | null {
  if (start < 0 || end > row.length || end - start < 2) return null;
  const word = row.slice(start, end);
  if (![...word].every(isWordChar)) return null;
  return { word, line, column: start };
}

/** Whether two lists mark the same places. */
export function sameRanges(one: readonly EditorDecoration[], other: readonly EditorDecoration[]): boolean {
  return one.length === other.length && one.every(({ range }, index) => {
    const { start, end } = other[index]!.range;
    return range.start.line === start.line && range.start.column === start.column && range.end.line === end.line && range.end.column === end.column;
  });
}

export function occurrenceDecorations(text: string, selections: EditorSelection[]): EditorDecoration[] {
  const primary = selections[selections.length - 1];
  if (!primary) return [];
  const lines = text.split("\n");
  const line = primary.head.line;
  const row = lines[line];
  if (row === undefined) return [];
  let found: { word: string; line: number; column: number } | null = null;
  if (primary.anchor.line === primary.head.line && primary.anchor.column !== primary.head.column) {
    const start = Math.min(primary.anchor.column, primary.head.column);
    const end = Math.max(primary.anchor.column, primary.head.column);
    found = wordOnLine(row, line, start, end);
  } else if (primary.anchor.line === primary.head.line) {
    let index = Math.min(primary.head.column, row.length);
    if (index === row.length || !isWordChar(row[index] ?? "")) index -= 1;
    if (index >= 0 && isWordChar(row[index] ?? "")) {
      let start = index;
      let end = index + 1;
      while (start > 0 && isWordChar(row[start - 1] ?? "")) start -= 1;
      while (end < row.length && isWordChar(row[end] ?? "")) end += 1;
      found = wordOnLine(row, line, start, end);
    }
  }
  if (!found) return [];
  const decorations: EditorDecoration[] = [];
  for (let rowIndex = 0; rowIndex < lines.length; rowIndex++) {
    const current = lines[rowIndex] ?? "";
    let from = 0;
    while (from <= current.length - found.word.length) {
      const index = current.indexOf(found.word, from);
      if (index < 0) break;
      const before = index > 0 ? current[index - 1] ?? "" : "";
      const after = current[index + found.word.length] ?? "";
      const whole = !isWordChar(before) && !isWordChar(after);
      const isPrimary = rowIndex === found.line && index === found.column;
      if (whole && !isPrimary) {
        decorations.push({
          range: {
            start: { line: rowIndex, column: index },
            end: { line: rowIndex, column: index + found.word.length },
          },
          style: { backgroundColor: "rgba(65, 111, 210, 0.16)" },
        });
        if (decorations.length >= MAX_OCCURRENCES) return decorations;
      }
      from = index + found.word.length;
    }
  }
  return decorations;
}
