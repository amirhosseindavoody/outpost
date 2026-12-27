import type { EditorEdit, EditorPosition, EditorRange } from "nsh/base";

function compare(a: EditorPosition, b: EditorPosition): number {
  return a.line - b.line || a.column - b.column;
}

/** Text that a snippet inserts as it is. */
function escapeSnippet(text: string): string {
  return text.replace(/[\\$}]/g, "\\$&");
}

/**
 * What accepting a completion replaces, with the other edits its server sent
 * (an import, an include) in a shape the editor takes.
 *
 * The editor drops the whole item when two of its edits start at one place.
 * Servers do send that: the import of a file whose first word is being typed
 * goes right where the word is. Such an edit becomes part of the item's own
 * text, and edits that start together become one. An edit that overlaps the
 * word is left out, so that the word still goes in.
 */
export function completionEdits(
  word: EditorRange,
  text: string,
  snippet: boolean,
  extras: readonly EditorEdit[],
): { range: EditorRange; insertText: string; additionalTextEdits?: EditorEdit[] } {
  const sorted = extras
    .map((edit, order) => ({ edit, order }))
    .sort((a, b) => compare(a.edit.range.start, b.edit.range.start) || compare(a.edit.range.end, b.edit.range.end) || a.order - b.order)
    .map(({ edit }) => edit);
  const edits: EditorEdit[] = [];
  for (const edit of sorted) {
    const last = edits[edits.length - 1];
    if (!last || compare(last.range.end, edit.range.start) < 0) edits.push(edit);
    else if (compare(last.range.end, edit.range.start) === 0) {
      edits[edits.length - 1] = { range: { start: last.range.start, end: edit.range.end }, text: last.text + edit.text };
    }
  }
  let range = word;
  let insertText = text;
  const others: EditorEdit[] = [];
  for (const edit of edits) {
    if (compare(edit.range.end, word.start) === 0) {
      range = { start: edit.range.start, end: word.end };
      insertText = (snippet ? escapeSnippet(edit.text) : edit.text) + insertText;
    } else if (compare(edit.range.end, word.start) < 0 || compare(edit.range.start, word.end) >= 0) {
      others.push(edit);
    }
  }
  return others.length ? { range, insertText, additionalTextEdits: others } : { range, insertText };
}
