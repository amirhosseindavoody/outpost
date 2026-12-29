import { expect, test } from "nsh/test";
import { liveDecorations } from "./live";

const style = { size: 14, mono: "Mono", link: "#00f", muted: "#888", code: "#333", codeBackground: "#eee", quote: "#666" };

/** What shows when the caret is elsewhere: labels in place of what they cover. */
function shown(text: string): string {
  const lines = text.split("\n");
  const labels = liveDecorations(text, style).filter((item) => item.label !== undefined);
  for (const { range, label } of labels.sort((a, b) => b.range.start.line - a.range.start.line || b.range.start.column - a.range.start.column)) {
    const line = lines[range.start.line]!;
    lines[range.start.line] = line.slice(0, range.start.column) + label + line.slice(range.end.column);
  }
  return lines.join("\n");
}
/** The text under decorations that `wanted` holds for. */
function covered(text: string, wanted: (item: ReturnType<typeof liveDecorations>[number]) => boolean): string[] {
  return liveDecorations(text, style).filter(wanted).map(({ range }) => text.split("\n")[range.start.line]!.slice(range.start.column, range.end.column));
}

test("marks hide and lists get their signs", () => {
  expect(shown("# Title")).toBe("Title");
  expect(shown("a **bold** and *slanted* and `co*de*` word")).toBe("a bold and slanted and co*de* word");
  expect(shown("**all _of_ it**")).toBe("all of it");
  expect(shown("see [the page](https://a.b/c_(d)) and ![a cat](cat.png)")).toBe("see the page and a cat");
  expect(shown("- one\n  * two\n- [ ] three\n- [x] four\n> said")).toBe("• one\n  • two\n☐ three\n☑ four\n▎ said");
  expect(shown("1. one")).toBe("1. one");
  expect(shown("a \\*star\\* ~~gone~~")).toBe("a *star* gone");
});

test("what is no mark stays", () => {
  expect(shown("snake_case_name and 2 * 3 * 4")).toBe("snake_case_name and 2 * 3 * 4");
  expect(shown("```js\n# no **title**\n```\n# Yes")).toBe("```js\n# no **title**\n```\nYes");
  expect(shown("---\ntitle: **a**\n---\n**b**")).toBe("---\ntitle: **a**\n---\nb");
});

test("headings are larger and code is in its own font", () => {
  expect(covered("## Two\ntext", (item) => (item.fontSize ?? 0) > 14)).toEqual(["Two"]);
  expect(covered("a `b` c", (item) => item.fontFamily === "Mono")).toEqual(["b"]);
  expect(covered("**b** c", (item) => item.fontWeight === 700)).toEqual(["b"]);
});
