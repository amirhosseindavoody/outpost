import { expect, test } from "nsh/test";
import { parseHoverMarkdown } from "./hoverMarkdown";

test("reads fenced code without the fence lines", () => {
  const source = ["```python", "def high_tide(levels: list[float]) -> float", "```", "---", "still code"].join("\n");
  expect(parseHoverMarkdown(source)).toEqual([
    {
      kind: "code",
      language: "python",
      text: "def high_tide(levels: list[float]) -> float",
    },
    { kind: "rule" },
    { kind: "paragraph", spans: [{ text: "still code" }] },
  ]);

  const nested = ["```", "---", "not a rule", "```"].join("\n");
  expect(parseHoverMarkdown(nested)).toEqual([
    { kind: "code", text: "---\nnot a rule" },
  ]);
});

test("turns a --- line into a rule", () => {
  expect(parseHoverMarkdown("Signature\n\n---\n\nDocs")).toEqual([
    { kind: "paragraph", spans: [{ text: "Signature" }] },
    { kind: "rule" },
    { kind: "paragraph", spans: [{ text: "Docs" }] },
  ]);
  expect(parseHoverMarkdown("---")).toEqual([{ kind: "rule" }]);
});

test("drops inline code backticks", () => {
  expect(parseHoverMarkdown("Call `high_tide` now.")).toEqual([
    {
      kind: "paragraph",
      spans: [{ text: "Call " }, { text: "high_tide", code: true }, { text: " now." }],
    },
  ]);
  expect(parseHoverMarkdown("A `` `tick` `` here.")).toEqual([
    {
      kind: "paragraph",
      spans: [{ text: "A " }, { text: "`tick`", code: true }, { text: " here." }],
    },
  ]);
});

test("unescapes markdown backslashes", () => {
  expect(parseHoverMarkdown("a \\*b\\* and \\`c\\` \\\\")).toEqual([
    { kind: "paragraph", spans: [{ text: "a *b* and `c` \\" }] },
  ]);
  expect(parseHoverMarkdown("keep `\\*literal\\*`")).toEqual([
    {
      kind: "paragraph",
      spans: [{ text: "keep " }, { text: "\\*literal\\*", code: true }],
    },
  ]);
});

test("splits blank lines into paragraphs and keeps a single newline", () => {
  expect(parseHoverMarkdown("one\ntwo\n\nthree")).toEqual([
    { kind: "paragraph", spans: [{ text: "one\ntwo" }] },
    { kind: "paragraph", spans: [{ text: "three" }] },
  ]);
  expect(parseHoverMarkdown("")).toEqual([]);
});
