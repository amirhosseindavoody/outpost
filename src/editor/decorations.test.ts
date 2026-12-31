import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type { EditorSelection } from "nsh/base";
import { fileDecorations } from "./decorations";

const at = (line: number, from: number, to = from): EditorSelection[] => [{ anchor: { line, column: from }, head: { line, column: to } } as EditorSelection];

test("a selection that moves makes only the marks of its word again", () => {
  const text = signal("one two\nthree\none four\n");
  const committed = signal<string | null>("one two\n3\none four\n");
  const selections = signal(at(1, 5));
  const conflict = signal<number | null>(null);
  let read = 0;
  const shown = fileDecorations({
    path: "a.txt", text, selections, conflict,
    committed: () => { read++; return committed(); },
    bookmarks: () => [],
    more: () => { read++; return []; },
  });
  const lines = () => shown().map(({ range }) => range.start.line);
  expect(lines()).toEqual([1]);
  expect(read).toBe(2);

  // A drag over three lines: no word is selected, so not even the list is new.
  const before = shown();
  selections.set([{ anchor: { line: 0, column: 2 }, head: { line: 2, column: 1 } } as EditorSelection]);
  expect(shown()).toBe(before);
  // The other "one" is marked beside the changed line.
  selections.set(at(0, 0, 3));
  expect(lines()).toEqual([1, 2]);
  expect(read).toBe(2);

  // A new text makes all of them again.
  text.set("one two\nthree\none 4\n");
  expect(lines()).toEqual([1, 2]);
  expect(shown().filter((item) => item.gutter).map(({ range }) => [range.start.line, range.end.line])).toEqual([[1, 2]]);
  expect(read).toBe(4);
  conflict.set(0);
  expect(lines()).toEqual([]);
});
