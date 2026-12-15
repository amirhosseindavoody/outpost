import { expect, test } from "nsh/test";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";
import {
  explorerTreeRows,
  folderAncestors,
  normalizeExplorerView,
  parentFolder,
  remapMovedPath,
  sanitizeExplorerView,
  visibleExplorerEntries,
} from "./explorerOps";

const hidden = (name: string, patterns: string[]) => patterns.includes(name);

test("filters hidden names and gitignore matches separately", () => {
  const entries = [
    { name: ".git", kind: "directory" as const },
    { name: "secret.txt", kind: "file" as const, ignored: true },
    { name: "README.md", kind: "file" as const },
    { name: "src", kind: "directory" as const },
  ];
  const base = { patterns: [".git"], query: "", showHidden: false, showIgnored: false, foldersFirst: true };
  expect(visibleExplorerEntries(entries, base, hidden).map((entry) => entry.name)).toEqual(["src", "README.md"]);
  expect(visibleExplorerEntries(entries, { ...base, showIgnored: true }, hidden).map((entry) => entry.name)).toEqual([
    "src",
    "README.md",
    "secret.txt",
  ]);
  expect(visibleExplorerEntries(entries, { ...base, showHidden: true }, hidden).map((entry) => entry.name)[0]).toBe(".git");
  expect(visibleExplorerEntries(entries, { ...base, foldersFirst: false }, hidden).map((entry) => entry.name)).toEqual([
    "README.md",
    "src",
  ]);
});

test("remaps a moved file and keeps explorer view options", () => {
  expect(remapMovedPath("dir/file.txt", "dir", "moved")).toBe("moved/file.txt");
  expect(remapMovedPath("other.txt", "dir", "moved")).toBe(null);
  expect(normalizeExplorerView({ showHidden: false, showIgnored: false, foldersFirst: true })).toBe(undefined);
  const saved = { showHidden: true, showIgnored: false, foldersFirst: false };
  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
    explorer: saved,
  });
  expect(extractWorkspaceState(doc, "local:/repo")?.explorer).toEqual(saved);
  expect(sanitizeExplorerView({ showIgnored: true }).showIgnored).toBe(true);
});

const listed = {
  "": [
    { name: "src", kind: "directory" as const },
    { name: "docs", kind: "directory" as const },
    { name: "README.md", kind: "file" as const },
  ],
  src: [
    { name: "lib", kind: "directory" as const },
    { name: "main.rs", kind: "file" as const },
  ],
  "src/lib": [{ name: "parse.rs", kind: "file" as const }],
  docs: [{ name: "guide.md", kind: "file" as const }],
};
const treeOptions = { showHidden: false, showIgnored: false, foldersFirst: true, patterns: [] };
const rowsOf = (expanded: string[], query = "") =>
  explorerTreeRows(listed, expanded, query, treeOptions, hidden).map((row) => `${"  ".repeat(row.depth)}${row.path}${row.open ? "/" : ""}`);

test("shows the entries of open folders below them, indented", () => {
  expect(rowsOf([])).toEqual(["docs", "src", "README.md"]);
  expect(rowsOf(["src"])).toEqual(["docs", "src/", "  src/lib", "  src/main.rs", "README.md"]);
  expect(rowsOf(["src", "src/lib"])).toEqual(["docs", "src/", "  src/lib/", "    src/lib/parse.rs", "  src/main.rs", "README.md"]);
  // A folder inside a closed one stays hidden even when it is open.
  expect(rowsOf(["src/lib"])).toEqual(["docs", "src", "README.md"]);
});

test("filters every listed folder and keeps the folders of matches", () => {
  expect(rowsOf([], "parse")).toEqual(["src/", "  src/lib/", "    src/lib/parse.rs"]);
  expect(rowsOf([], "docs")).toEqual(["docs"]);
  expect(rowsOf(["src"], "readme")).toEqual(["README.md"]);
  expect(rowsOf([], "nothing")).toEqual([]);
  // An open folder whose name matches shows all it holds.
  expect(rowsOf(["src"], "src")).toEqual(["src/", "  src/lib", "  src/main.rs"]);
  expect(rowsOf([], "src")).toEqual(["src"]);
});

test("names the folders that contain a path", () => {
  expect(folderAncestors("")).toEqual([]);
  expect(folderAncestors("a.txt")).toEqual([""]);
  expect(folderAncestors("a/b/c.rs")).toEqual(["", "a", "a/b"]);
  expect(parentFolder("a/b/c.rs")).toBe("a/b");
  expect(parentFolder("c.rs")).toBe("");
});
