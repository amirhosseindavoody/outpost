import { expect, test } from "nsh/test";
import { askContextExcerptLabel, askMessage, editorAskContext } from "./askContext";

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
  expect(askMessage(selected, " explain ")).toBe("File: src/main.rs\nLine: 2\nContext:\nbeta\ngam\nQuestion:\nexplain");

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
