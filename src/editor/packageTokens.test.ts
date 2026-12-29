import { expect, test } from "nsh/test";
import { packageTokens, tokenDecorations } from "./packageTokens";

const rules = [
  { match: "//.*|/\\*[\\s\\S]*?\\*/", token: "comment" as const },
  { match: "\"[^\"]*\"", token: "string" as const },
  { match: "(", token: "keyword" as const },
  { match: "\\b(?:module|analog|endmodule)\\b", token: "keyword" as const },
];

test("the leftmost rule colors, across lines, and a bad pattern leaves the rest", () => {
  const text = "module r; // \"no\"\n/* two\nlines */ analog \"a // b\"";
  expect(tokenDecorations(text, rules)).toEqual([
    { range: { start: { line: 0, column: 0 }, end: { line: 0, column: 6 } }, token: "keyword" },
    { range: { start: { line: 0, column: 10 }, end: { line: 0, column: 17 } }, token: "comment" },
    { range: { start: { line: 1, column: 0 }, end: { line: 2, column: 8 } }, token: "comment" },
    { range: { start: { line: 2, column: 9 }, end: { line: 2, column: 15 } }, token: "keyword" },
    { range: { start: { line: 2, column: 16 }, end: { line: 2, column: 24 } }, token: "string" },
  ]);
  expect(tokenDecorations("x".repeat(600_000), rules)).toEqual([]);
});

test("files get the colors of the language they are in, by name or as picked", () => {
  const language = { id: "veriloga", extensions: [".va"], filenames: [], tokens: rules };
  const context = { associations: {}, addedLanguages: [language], overrides: {} as Record<string, string> };
  const colors = packageTokens(() => context);
  expect(colors("models/r.va", "analog").length).toBe(1);
  expect(colors("notes.txt", "analog")).toEqual([]);
  expect(colors("models/r.va", "analog")).toBe(colors("models/r.va", "analog"));
  context.overrides["notes.txt"] = "veriloga";
  expect(colors("notes.txt", "analog").length).toBe(1);
  context.overrides["models/r.va"] = "plaintext";
  expect(colors("models/r.va", "analog")).toEqual([]);
});
