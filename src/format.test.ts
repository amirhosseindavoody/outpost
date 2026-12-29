import { expect, test } from "nsh/test";
import { changedLines } from "./format";

function apply(text: string, edit: NonNullable<ReturnType<typeof changedLines>>): string {
  const lines = text.split("\n");
  const { start, end } = edit.range;
  return [...lines.slice(0, start.line), edit.newText + lines[end.line]!.slice(end.character), ...lines.slice(end.line + 1)].join("\n");
}

test("a formatted text comes back as the lines that changed", () => {
  expect(changedLines("a\nb", "a\nb")).toBe(null);
  expect(changedLines("a\nb=1\nc\n", "a\nb = 1\nc\n")).toEqual({
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } },
    newText: "b = 1",
  });
  for (const [before, after] of [["", "a\n"], ["a", ""], ["a\na\na", "a\na"], ["a\nb\n\n\n", "a\nb\n"], ["x\ny", "x\n\n\ny"], ["a\nb", "b"]] as const) {
    expect(apply(before, changedLines(before, after)!)).toBe(after);
  }
});
