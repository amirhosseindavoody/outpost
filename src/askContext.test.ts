import { expect, test } from "nsh/test";
import { askAnswer, askContextExcerptLabel, askMessage, editorAskContext, insertAnswer } from "./askContext";

test("collects assistant text from the latest turn across tool calls", () => {
  expect(askAnswer([
    { kind: "user", key: "u1", text: "old" },
    { kind: "assistant", key: "a1", text: "old answer" },
    { kind: "user", key: "u2", text: "new" },
    { kind: "assistant", key: "a2", text: "first " },
    { kind: "tool", key: "t1", id: "t1", title: "Read", toolKind: "read", status: "completed", locations: [] },
    { kind: "assistant", key: "a3", text: "second" },
  ])).toBe("first second");
});

test("uses the selection and keeps the caret line when the selection is empty", () => {
  const text = "alpha\r\nbeta\ngamma\n";
  const selected = editorAskContext({
    path: "src/main.rs",
    text,
    caret: { line: 1, column: 1 },
    selection: { anchor: { line: 1, column: 0 }, head: { line: 2, column: 3 } },
  });
  expect(selected.excerpt).toBe("beta\ngam");
  expect(selected.line).toBe(2);
  expect(askMessage(selected, " explain ")).toBe("File: src/main.rs\nLine: 2\nCaret: line 1, column 1\nContext:\nbeta\ngam\nQuestion:\nexplain");

  const caret = editorAskContext({
    path: "README.md",
    text: "# Title\n## Section\n",
    caret: { line: 2, column: 1 },
    selection: { anchor: { line: 0, column: 1 }, head: { line: 0, column: 1 } },
  });
  expect(caret.line).toBe(2);
  expect(caret.excerpt).toBe("## Section");
  expect(askContextExcerptLabel(caret)).toBe("## Section");
});

test("uses the first line when the caret is missing and caps a long excerpt", () => {
  const text = "x".repeat(4005);
  const context = editorAskContext({ path: "big.txt", text, caret: null, selection: null });
  expect(context.line).toBe(1);
  expect(context.excerpt.length).toBe(4000);
  expect(context.truncated).toBe(true);
  expect(askMessage(context, "q")).toContain("[truncated]");
  expect(askContextExcerptLabel(context).endsWith("...")).toBe(true);

  const empty = editorAskContext({ path: null, text: "", caret: null, selection: null });
  expect(askMessage(empty, "hello")).toBe("Question:\nhello");
});

test("inserts an answer at the caret and replaces a selection", () => {
  const text = "alpha\nbeta\ngamma\n";
  const atCaret = insertAnswer(
    text,
    "X",
    { line: 1, column: 2 },
    { anchor: { line: 1, column: 1 }, head: { line: 1, column: 1 } },
  );
  expect(atCaret?.text).toBe("alpha\nbeXta\ngamma\n");
  expect(atCaret?.range).toEqual({
    start: { line: 1, column: 2 },
    end: { line: 1, column: 2 },
  });

  const replaced = insertAnswer(text, "YES", null, {
    anchor: { line: 2, column: 4 },
    head: { line: 2, column: 1 },
  });
  expect(replaced?.text).toBe("alpha\nbeta\ngYESa\n");
  expect(replaced?.range).toEqual({
    start: { line: 2, column: 1 },
    end: { line: 2, column: 4 },
  });

  const atHead = insertAnswer("abcd", "Q", null, {
    anchor: { line: 0, column: 2 },
    head: { line: 0, column: 2 },
  });
  expect(atHead?.text).toBe("abQcd");
  expect(insertAnswer(text, "", { line: 0, column: 0 }, null)).toBe(null);
  expect(insertAnswer("", "hi", null, null)?.text).toBe("hi");
});
