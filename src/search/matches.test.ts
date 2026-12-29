import { expect, test } from "nsh/test";
import { groupSearchMatches, searchRows, type WorkspaceSearchMatch } from "./matches";

const match = (path: string, line: number): WorkspaceSearchMatch => ({ path, line, column: 1, match_len: 1, snippet: "x", open_buffer: false, dirty: false });
const groups = groupSearchMatches([match("README.md", 1), match("src/ui/deep/a.ts", 2), match("src/ui/deep/a.ts", 5), match("src/main.ts", 3)]);
const shown = (tree: boolean, closed: string[] = []) => searchRows(groups, tree, new Set(closed)).map((row) =>
  "  ".repeat(row.depth) + (row.kind === "match" ? row.match.line : row.kind === "folder" ? `${row.name}/ ${row.count}` : row.name));

test("results are files with their matches, or the same under folders", () => {
  expect(shown(false)).toEqual(["README.md", "  1", "src/ui/deep/a.ts", "  2", "  5", "src/main.ts", "  3"]);
  expect(shown(true)).toEqual(["src/ 3", "  ui/deep/ 2", "    a.ts", "      2", "      5", "  main.ts", "    3", "README.md", "  1"]);
});

test("folded folders and files keep their row alone", () => {
  expect(shown(true, ["src/ui/deep/", "src/main.ts"])).toEqual(["src/ 3", "  ui/deep/ 2", "  main.ts", "README.md", "  1"]);
  expect(shown(false, ["README.md"])[1]).toBe("src/ui/deep/a.ts");
});
