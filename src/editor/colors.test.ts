import { expect, test } from "nsh/test";
import { findColors, hexOf, parseColor, writeLike } from "./colors";

const found = (path: string, text: string) => findColors(path, text).map((item) => `${item.range.start.line}:${item.range.start.column} ${item.text}`);

test("colors are found where they are written, and numbers of issues are not", () => {
  expect(found("a.css", "a { color: #fff; background: rgb(1 2 3 / 50%) }\n#abc-id {}\nb { fill: hsla(210, 50%, 40%, .5) }"))
    .toEqual(["0:11 #fff", "0:29 rgb(1 2 3 / 50%)", "2:10 hsla(210, 50%, 40%, .5)"]);
  expect(found("a.ts", 'const a = "#0af"; // see #123 and #654321')).toEqual(["0:11 #0af", "0:34 #654321"]);
  expect(found("a.md", "Fixes #123, x/#abcdef and &#123456;")).toEqual([]);
  expect(found("a.css", "a { color: rgb(var(--x), 1, 2) }")).toEqual([]);
});

test("colors are found on their lines in any case, and not over the end of one", () => {
  expect(found("a.css", "\n\na { color: RGB(1, 2, 3) }\nb { color: Hsl(210, 50%, 40%); fill: #FFF }\nrgb(1,\n2, 3)\n#00ff00"))
    .toEqual(["2:11 RGB(1, 2, 3)", "3:11 Hsl(210, 50%, 40%)", "3:37 #FFF", "6:0 #00ff00"]);
  expect(found("a.css", `${"x".repeat(2_100)} #ffffff\n#ffffff`)).toEqual(["1:0 #ffffff"]);
});

test("each notation reads as the same color", () => {
  for (const text of ["#336699", "#369", "rgb(51, 102, 153)", "rgb(20% 40% 60%)", "hsl(210, 50%, 40%)", "hsl(210deg 50% 40%)"]) {
    expect(hexOf(parseColor(text)!)).toBe("#336699");
  }
  expect(hexOf(parseColor("rgba(51, 102, 153, 0.5)")!)).toBe("#33669980");
  for (const bad of ["#12345", "#12", "rgb(1, 2)", "hsl(1, 2, 3)", "rgb(a, b, c)"]) expect(parseColor(bad)).toBe(null);
});

test("a changed color keeps the notation it had", () => {
  const color = { r: 51, g: 102, b: 153, a: 1 };
  expect(writeLike("#FFF", color)).toBe("#336699");
  expect(writeLike("#ABC", { ...color, r: 171 })).toBe("#AB6699");
  expect(writeLike("rgb(1, 2, 3)", color)).toBe("rgb(51, 102, 153)");
  expect(writeLike("rgb(1 2 3)", { ...color, a: 0.5 })).toBe("rgb(51 102 153 / 0.5)");
  expect(writeLike("rgba(1, 2, 3, 1)", { ...color, a: 0.25 })).toBe("rgba(51, 102, 153, 0.25)");
  expect(writeLike("hsl(1, 2%, 3%)", color)).toBe("hsl(210, 50%, 40%)");
});
