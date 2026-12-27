import { expect, test } from "nsh/test";
import { rangeMapper } from "./LanguageTools";

const span = (line: number, from: number, to: number) => ({ start: { line, character: from }, end: { line, character: to } });
const editorSpan = (line: number, from: number, to: number) => ({ start: { line, column: from }, end: { line, column: to } });

test("ranges from a server that saw more typing move back to the editor's request", () => {
  const same = rangeMapper("fn a\nHa\nend\n", "fn a\nHa\nend\n");
  expect(same(span(1, 0, 2))).toEqual(editorSpan(1, 0, 2));
  expect(same(undefined)).toBe(undefined);

  // The editor asked at `H|`; `ashMap` came while the request waited.
  const later = rangeMapper("use x;\nlet m = H;\nend\n", "use x;\nlet m = HashMap;\nend\n");
  expect(later(span(1, 8, 15))).toEqual(editorSpan(1, 8, 9));
  expect(later(span(0, 0, 0))).toEqual(editorSpan(0, 0, 0));
  expect(later(span(1, 15, 16))).toEqual(editorSpan(1, 9, 10));
  expect(later(span(2, 0, 3))).toEqual(editorSpan(2, 0, 3));
  expect(later(span(1, 8, 40))).toBe(undefined);
  expect(later(span(9, 0, 0))).toBe(undefined);
});
