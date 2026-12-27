import { expect, test } from "nsh/test";
import { completionEdits } from "./completionEdits";

const at = (line: number, from: number, to = from) => ({ start: { line, column: from }, end: { line, column: to } });

test("an import elsewhere stays beside the word", () => {
  const extra = { range: at(0, 0), text: "import os\n" };
  expect(completionEdits(at(3, 4, 6), "path", false, [extra])).toEqual({
    range: at(3, 4, 6), insertText: "path", additionalTextEdits: [extra],
  });
  expect(completionEdits(at(3, 4, 6), "path", false, [])).toEqual({ range: at(3, 4, 6), insertText: "path" });
});

test("an import that goes where the word starts becomes part of it", () => {
  const extra = { range: at(1, 0), text: "from a import B$\n" };
  expect(completionEdits(at(1, 0, 2), "B", false, [extra])).toEqual({ range: at(1, 0, 2), insertText: "from a import B$\nB" });
  expect(completionEdits(at(1, 0, 2), "B(${1:x})", true, [extra])).toEqual({
    range: at(1, 0, 2), insertText: "from a import B\\$\nB(${1:x})",
  });
  // clangd turns `p.` into `p->` with an edit that ends at the word.
  expect(completionEdits(at(1, 2, 3), "size", false, [{ range: at(1, 1, 2), text: "->" }])).toEqual({
    range: at(1, 1, 3), insertText: "->size",
  });
});

test("edits that start together become one and an overlapping one is left out", () => {
  const word = at(5, 0, 2);
  const result = completionEdits(word, "B", false, [
    { range: at(0, 0), text: "a\n" },
    { range: at(5, 1, 4), text: "!" },
    { range: at(0, 0), text: "b\n" },
    { range: at(5, 2, 4), text: "" },
  ]);
  expect(result).toEqual({
    range: word, insertText: "B",
    additionalTextEdits: [{ range: at(0, 0), text: "a\nb\n" }],
  });
});
