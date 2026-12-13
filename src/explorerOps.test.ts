import { expect, test } from "nsh/test";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";
import {
  normalizeExplorerView,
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
