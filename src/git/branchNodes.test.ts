import { expect, test } from "nsh/test";
import { branchRows } from "./branchNodes";
import type { Branch } from "./client";

const branch = (name: string, kind: Branch["kind"], is_current = false): Branch => ({
  name, kind, sha: "a1", summary: "", date_unix: 0, is_current, elsewhere: false, ahead: 0, behind: 0,
});
const branches = [
  branch("fix/typo", "local"),
  branch("main", "local", true),
  branch("fix/ui/color", "local"),
  branch("dev", "local"),
  branch("origin/main", "remote"),
  branch("origin/fix/typo", "remote"),
  branch("v1", "tag"),
];
const show = (toggled: string[]) => branchRows(branches, new Set(toggled), { tags: "Tags" })
  .map((row) => "  ".repeat(row.depth) + row.name + (row.kind === "folder" ? ` ${row.open ? "-" : "+"}${row.count}` : ""));

test("groups branches by the parts of their names, with remotes and tags folded", () => {
  expect(show([])).toEqual(["main", "dev", "fix -2", "  typo", "  ui -1", "    color", "origin +2", "Tags +1"]);
});

test("a press folds or unfolds a folder", () => {
  expect(show(["local:fix/", "remote:origin/", "tag:Tags/"])).toEqual([
    "main", "dev", "fix +2", "origin -2", "  main", "  fix -1", "    typo", "Tags -1", "  v1",
  ]);
});
