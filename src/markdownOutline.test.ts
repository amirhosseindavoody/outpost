import { expect, test } from "nsh/test";
import { activeHeadingIndex, markdownHeadings } from "./markdownOutline";

test("lists ATX headings and skips fenced text", () => {
  const source = [
    "# Title",
    "",
    "intro line",
    "keeps going",
    "",
    "## Section ##",
    "###nope",
    "    # indented",
    "```",
    "# hidden",
    "```",
    "~~~",
    "## also hidden",
    "~~~",
    "### Deep",
  ].join("\n");
  expect(markdownHeadings(source)).toEqual([
    { level: 1, text: "Title", line: 1 },
    { level: 2, text: "Section", line: 6 },
    { level: 3, text: "Deep", line: 15 },
  ]);
});

test("reads setext headings and CRLF lines", () => {
  const source = "Title\r\n====\r\n\r\n- item\r\n\r\n---\r\n\r\nPart two\r\n---\r\n";
  expect(markdownHeadings(source)).toEqual([
    { level: 1, text: "Title", line: 1 },
    { level: 2, text: "Part two", line: 8 },
  ]);
  const headings = markdownHeadings("# A\n\n## B\n");
  expect(activeHeadingIndex(headings, 1)).toBe(0);
  expect(activeHeadingIndex(headings, 3)).toBe(1);
  expect(activeHeadingIndex(headings, 0)).toBe(-1);
});

test("stops after 400 headings", () => {
  const source = Array.from({ length: 401 }, (_, index) => `# H${index}`).join("\n");
  const headings = markdownHeadings(source);
  expect(headings).toHaveLength(400);
  expect(headings[399]?.text).toBe("H399");
});
