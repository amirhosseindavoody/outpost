import { expect, test } from "nsh/test";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";
import { occurrenceDecorations, parseRulerText, sanitizeEditorViews } from "./editorView";

test("keeps valid folds and drops a bad editor view", () => {
  const views = sanitizeEditorViews({
    "src/main.rs": {
      folds: [{ startLine: 1, endLine: 3 }, { startLine: -1, endLine: 2 }, { startLine: 4, endLine: 2 }],
      showWhitespaces: true,
      rulers: [80, 80, 120, 0],
      readOnly: false,
    },
    "": { folds: [{ startLine: 0, endLine: 1 }] },
  });
  expect(views?.["src/main.rs"]?.folds).toEqual([{ startLine: 1, endLine: 3 }]);
  expect(views?.["src/main.rs"]?.showWhitespaces).toBe(true);
  expect(views?.["src/main.rs"]?.rulers).toEqual([80, 120]);
  expect(views?.["src/main.rs"]?.readOnly).toBe(false);
  expect(views?.[""]).toBeUndefined();
});

test("round-trips editor views in workspace state", () => {
  const saved = sanitizeEditorViews({
    "src/main.rs": { folds: [{ startLine: 0, endLine: 2 }], indentGuides: false },
  });
  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: ["src/main.rs"],
    activeFile: "src/main.rs",
    folder: "",
    editorViews: saved,
  });
  const restored = extractWorkspaceState(doc, "local:/repo");
  expect(restored?.editorViews?.["src/main.rs"]?.folds).toEqual([{ startLine: 0, endLine: 2 }]);
  expect(restored?.editorViews?.["src/main.rs"]?.indentGuides).toBe(false);
});

test("parses ruler columns and highlights other copies of a word", () => {
  expect(parseRulerText("80, 120, 80")).toEqual([80, 120]);
  expect(parseRulerText("none")).toEqual([]);
  expect(() => parseRulerText("0")).toThrow(/1 to 1000/);
  const marks = occurrenceDecorations("one two one\n", [{
    anchor: { line: 0, column: 0 },
    head: { line: 0, column: 3 },
  }]);
  expect(marks).toHaveLength(1);
  expect(marks[0]?.range).toEqual({
    start: { line: 0, column: 8 },
    end: { line: 0, column: 11 },
  });
});
