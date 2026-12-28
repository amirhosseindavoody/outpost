import { expect, test } from "nsh/test";
import { fileChangeQueue, filesToCheck, foldersToList, mergeFileChanges, touchesGit, type FileChange } from "./fileChanges";

const change = (part: Partial<FileChange>): FileChange => ({ files: [], folders: [], git: false, rescan: false, ...part });

test("lists only shown folders whose entries changed, or all after a rescan", () => {
  const listed = ["", "src", "src/deep"];
  expect(foldersToList(change({ folders: ["", "docs"] }), listed)).toEqual([""]);
  expect(foldersToList(change({ files: ["src/a.ts"] }), listed)).toEqual([]);
  expect(foldersToList(change({ rescan: true }), listed)).toEqual(listed);
});

test("checks open files that changed, also when their folder did", () => {
  const open = ["src/a.ts", "src/deep/b.ts", "readme.md"];
  expect(filesToCheck(change({ files: ["readme.md", "x"] }), open)).toEqual(["readme.md"]);
  expect(filesToCheck(change({ folders: ["src/deep", ""] }), open)).toEqual(["src/deep/b.ts"]);
  expect(filesToCheck(change({ rescan: true }), open)).toEqual(open);
});

test("a new empty folder is nothing to Git", () => {
  expect(touchesGit(change({ folders: ["src"] }))).toBe(false);
  expect(touchesGit(change({ files: ["a"] }))).toBe(true);
  expect(touchesGit(change({ git: true }))).toBe(true);
});

test("merging keeps each path once and a rescan drops the lists", () => {
  const both = mergeFileChanges(change({ files: ["a"], folders: [""] }), change({ files: ["a", "b"], git: true }));
  expect(both).toEqual(change({ files: ["a", "b"], folders: [""], git: true }));
  expect(mergeFileChanges(both, change({ rescan: true }))).toEqual(change({ git: true, rescan: true }));
});

test("the queue runs once at a time and joins what came meanwhile", async () => {
  const seen: string[][] = [];
  let release = () => {};
  const queue = fileChangeQueue(async (next) => {
    seen.push(next.files);
    if (seen.length === 1) await new Promise<void>((resolve) => { release = resolve; });
  }, 0);
  queue.push(change({ files: ["a"] }));
  queue.push(change({ files: ["b"] }));
  queue.push(change({ files: ["c"] }));
  expect(seen).toEqual([["a"]]);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seen).toEqual([["a"], ["b", "c"]]);
});
