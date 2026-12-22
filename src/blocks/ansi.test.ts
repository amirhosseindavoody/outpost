import { expect, test } from "nsh/test";
import { ANSI_COLORS, applySgr, color256, lineText, parseAnsi } from "./ansi";

test("keeps colors and styles and drops other escape codes", () => {
  const { lines } = parseAnsi("\x1b[1;31merror\x1b[0m: bad\n\x1b]0;title\x07\x1b[2Kplain \x1b[38;5;208morange\x1b[39m done\n");
  expect(lines.length).toBe(2);
  expect(lines[0]).toEqual([{ text: "error", bold: true, fg: ANSI_COLORS[1] }, { text: ": bad" }]);
  expect(lineText(lines[1]!)).toBe("plain orange done");
  expect(lines[1]![1]).toEqual({ text: "orange", fg: color256(208) });
});

test("a carriage return starts the line over and a backspace removes a character", () => {
  const { lines } = parseAnsi("10%\r50%\r100%\nab\bc\r\nnext");
  expect(lines.map(lineText)).toEqual(["100%", "ac", "next"]);
});

test("true color, 256 colors and resets", () => {
  expect(applySgr({}, "38;2;255;0;16")).toEqual({ fg: "#ff0010" });
  expect(applySgr({ fg: "#fff", bold: true }, "22;49")).toEqual({ fg: "#fff" });
  expect(applySgr({ bold: true }, "")).toEqual({});
  expect(color256(16)).toBe("#000000");
  expect(color256(231)).toBe("#ffffff");
  expect(color256(255)).toBe("#eeeeee");
  expect(color256(300)).toBe(undefined);
});

test("a style carries from one page to the next", () => {
  const first = parseAnsi("\x1b[32mgreen");
  const second = parseAnsi(" still\n", first.style);
  expect(second.lines[0]).toEqual([{ text: " still", fg: ANSI_COLORS[2] }]);
  // An unfinished escape at the end of a page is dropped, not shown.
  expect(parseAnsi("ok\x1b[3").lines.map(lineText)).toEqual(["ok"]);
});
