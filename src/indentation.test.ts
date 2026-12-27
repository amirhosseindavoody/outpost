import { expect, test } from "nsh/test";
import { detectIndentation, selectedLength } from "./indentation";

test("reads the indentation from the file's own lines", () => {
  expect(detectIndentation("def a():\n    x = 1\n    if x:\n        y = 2\n\nb = 3\n")).toEqual({ kind: "spaces", size: 4 });
  expect(detectIndentation("a:\n  b:\n    c: 1\n  d: 2\n")).toEqual({ kind: "spaces", size: 2 });
  expect(detectIndentation("all:\n\tcc -o a a.c\n\tstrip a\n")).toEqual({ kind: "tabs" });
  expect(detectIndentation("# Title\n\nText.\n")).toBe(null);
  expect(detectIndentation("")).toBe(null);
});

test("counts the selected characters in either direction", () => {
  const text = "one\ntwo\nthree\n";
  expect(selectedLength(text, { line: 0, column: 1 }, { line: 1, column: 2 })).toBe(5);
  expect(selectedLength(text, { line: 1, column: 2 }, { line: 0, column: 1 })).toBe(5);
  expect(selectedLength(text, { line: 2, column: 0 }, { line: 9, column: 9 })).toBe(6);
});
