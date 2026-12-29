import { expect, test } from "nsh/test";
import { carryHints, readHints } from "./inlayHints";

const hint = (line: number, text = ": int") => ({ line, column: 1, text, before: false, after: false });

test("reads both shapes of a label and leaves out what it can't place", () => {
  expect(readHints([
    { position: { line: 2, character: 4 }, label: [{ value: "count" }, { value: ":" }], paddingRight: true },
    { position: { line: 0, character: 1 }, label: ": int", kind: 1 },
    { position: { line: 0, character: 9 }, label: "  " },
    { position: { line: 0, character: 3 }, label: ": Unknown" },
    { label: "lost" },
    null,
  ])).toEqual([
    { line: 0, column: 1, text: ": int", before: false, after: false },
    { line: 2, column: 4, text: "count:", before: false, after: true },
  ]);
  expect(readHints(null)).toEqual([]);
  expect(readHints([{ position: { line: 0, character: 0 }, label: "x".repeat(90) }])[0]!.text.length).toBe(40);
});

test("hints stay beside their lines while the text changes", () => {
  const then = "a\nb\nc";
  const hints = [hint(0), hint(1), hint(2)];
  expect(carryHints(hints, then, "a\nb2\nc").map((item) => item.line)).toEqual([0, 2]);
  expect(carryHints(hints, then, "a\nb\nnew\nc").map((item) => item.line)).toEqual([0, 1, 3]);
  expect(carryHints(hints, then, "a\nc").map((item) => item.line)).toEqual([0, 1]);
  expect(carryHints(hints, then, "").length).toBe(0);
});
