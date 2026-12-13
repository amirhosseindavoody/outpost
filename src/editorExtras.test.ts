import { expect, test } from "nsh/test";
import {
  BOOKMARK_MAX,
  MACRO_MAX,
  extrasStatus,
  nextBookmark,
  previousBookmark,
  pushMacro,
  sanitizeEditorExtras,
  toggleBookmark,
} from "./editorExtras";

test("toggles bookmarks and wraps the next mark", () => {
  const once = toggleBookmark([], 2);
  expect(once).toEqual([2]);
  expect(toggleBookmark(once, 2)).toEqual([]);
  const marks = toggleBookmark(toggleBookmark([4], 1), 8);
  expect(nextBookmark(marks, 1)).toBe(4);
  expect(nextBookmark(marks, 8)).toBe(1);
  expect(previousBookmark(marks, 4)).toBe(1);
  expect(previousBookmark(marks, 1)).toBe(8);
  expect(toggleBookmark(Array.from({ length: BOOKMARK_MAX }, (_, index) => index), BOOKMARK_MAX)).toHaveLength(BOOKMARK_MAX);
});

test("keeps the newest macro commands and drops empty extras", () => {
  let commands: ReturnType<typeof pushMacro> = [];
  for (let index = 0; index < MACRO_MAX + 2; index += 1) commands = pushMacro(commands, "moveDown");
  expect(commands).toHaveLength(MACRO_MAX);
  expect(sanitizeEditorExtras({ keymap: "vim", bookmarks: { "a.ts": [1, 1, -3] }, macro: ["moveDown", "bad command"] })).toEqual({
    keymap: "vim",
    bookmarks: { "a.ts": [1] },
    macro: ["moveDown"],
  });
  expect(sanitizeEditorExtras({ keymap: "default", bookmarks: {}, macro: [] })).toBeUndefined();
  expect(extrasStatus("emacs", true, true, 2)).toBe("Emacs · Bookmark · Recording");
  expect(extrasStatus("default", false, false, 0)).toBe("");
});
