// Places in a text as language servers count them, and as the editor does.
import type { EditorRange } from "nsh/base";

type Position = { line: number; character: number };

function posCompare(aLine: number, aCol: number, bLine: number, bCol: number): number {
  return aLine !== bLine ? aLine - bLine : aCol - bCol;
}

export function diagnosticOverlapsRange(diag: { start: Position; end: Position }, selection: EditorRange): boolean {
  return posCompare(diag.end.line, diag.end.character, selection.start.line, selection.start.column) >= 0
    && posCompare(selection.end.line, selection.end.column, diag.start.line, diag.start.character) >= 0;
}
