import { expect, test } from "nsh/test";
import { buildPatchFromViewHunk, computeLineHunks, encodeDiffTabId, parseDiffTabId } from "./gitDiff";
import {
  baseReplacementForConflict,
  isConflictedGitEntry,
  parseMergeConflicts,
  resolveMergeConflict,
} from "./mergeConflicts";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";
import { formatGitDate, gitRefsForMode, normalizeGitDiff, parseGitGraph, parseGitLog, parseGitWorktrees, sanitizeDiffTabs } from "./gitReview";

test("builds a one-hunk patch from zero-based diff ranges", () => {
  const oldText = "alpha\nbeta\ngamma\n";
  const newText = "alpha\nBETA\ngamma\n";
  const patch = buildPatchFromViewHunk("src/main.rs", oldText, newText, {
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
  }, 1);
  expect(patch).toContain("--- a/src/main.rs");
  expect(patch).toContain("@@ -1,3 +1,3 @@");
  expect(patch).toContain("-beta");
  expect(patch).toContain("+BETA");
  expect(computeLineHunks(oldText, newText, 0)).toHaveLength(1);
});

/** How many lines two texts can keep, found by trying everything. */
function mostKept(before: string[], after: string[]): number {
  let below = new Array<number>(after.length + 1).fill(0);
  for (const line of [...before].reverse()) {
    const row = new Array<number>(after.length + 1).fill(0);
    for (let j = after.length - 1; j >= 0; j--) row[j] = line === after[j] ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
    below = row;
  }
  return below[0]!;
}

test("finds the shortest changes between two texts", () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const text = (lines: string[]) => lines.map((line) => `${line}\n`).join("");
  for (let round = 0; round < 500; round++) {
    const words = 1 + random(6);
    const some = () => Array.from({ length: random(14) }, () => `line ${random(words)}`);
    const before = some();
    const after = round % 2 ? some() : before.flatMap((line) => [[line], [line], [line], [], [line, ...some()], ["other"]][random(6)]!);
    const hunks = computeLineHunks(text(before), text(after), 0);
    // The changes make the new text of the old one, and leave as much of it as can stay.
    const made: string[] = [];
    let from = 0;
    for (const hunk of hunks) {
      made.push(...before.slice(from, hunk.oldStart0), ...hunk.newLines);
      from = hunk.oldStart0 + hunk.oldCount;
    }
    expect([...made, ...before.slice(from)]).toEqual(after);
    expect(before.length - hunks.reduce((sum, hunk) => sum + hunk.oldCount, 0)).toBe(mostKept(before, after));
  }
});

test("compares a long file with changes at both ends", () => {
  const before = Array.from({ length: 90_000 }, (_, index) => `line ${index % 700}`);
  const after = before.slice();
  after[0] = "first";
  after[10_000] = "middle";
  after[89_999] = "last";
  const hunks = computeLineHunks(before.join("\n"), after.join("\n"), 0);
  expect(hunks.map((hunk) => [hunk.kind, hunk.newStart0, hunk.newCount])).toEqual([["modify", 0, 1], ["modify", 10_000, 1], ["modify", 89_999, 1]]);
});

test("parses diff3 conflicts and keeps ordinary marker text out of Git status", () => {
  const text = [
    "keep",
    "<<<<<<< HEAD",
    "ours",
    "||||||| base",
    "base",
    "=======",
    "theirs",
    ">>>>>>> topic",
    "tail",
  ].join("\n");
  const conflicts = parseMergeConflicts(text);
  expect(conflicts).toHaveLength(1);
  expect(conflicts[0]?.currentText).toBe("ours");
  expect(conflicts[0]?.baseText).toBe("base");
  expect(conflicts[0]?.incomingText).toBe("theirs");
  expect(resolveMergeConflict(text, 0, "current")).toBe("keep\nours\ntail");
  expect(resolveMergeConflict(text, 0, "incoming")).toBe("keep\ntheirs\ntail");
  expect(resolveMergeConflict(text, 0, "both")).toBe("keep\nours\ntheirs\ntail");
  expect(resolveMergeConflict(text, 0, "base")).toBe("keep\nbase\ntail");
  expect(isConflictedGitEntry({ staged: "M", unstaged: "M" })).toBe(false);
  expect(isConflictedGitEntry({ staged: "U", unstaged: "U" })).toBe(true);
  expect(isConflictedGitEntry({ staged: "A", unstaged: "A" })).toBe(true);

  const plain = "line\n<<<<<<< not a conflict\n";
  expect(parseMergeConflicts(plain)).toHaveLength(0);
  const base = baseReplacementForConflict("a\nbase\nc\n", "a\nours\nc\n", {
    ...conflicts[0]!,
    currentText: "ours",
    baseText: null,
    baseLine: null,
    baseLabel: null,
  });
  expect(base).toBe("base");
});

test("round-trips diff tab ids and persisted workspace diff tabs", () => {
  const id = encodeDiffTabId({ path: "src/main.rs", mode: "commit", rev: "abcdef1" });
  expect(parseDiffTabId(id)).toEqual({ path: "src/main.rs", mode: "commit", rev: "abcdef1" });
  expect(gitRefsForMode("staged").target).toContain("index");
  expect(formatGitDate(1_700_000_000)).toBe("2023-11-14");
  expect(normalizeGitDiff(JSON.stringify({
    path: "a.txt",
    old_text: "a",
    new_text: "b",
    old_exists: false,
    new_exists: true,
    binary: false,
    truncated: false,
  })).old_exists).toBe(false);
  const log = parseGitLog(JSON.stringify({
    entries: [{ sha: "abc", short_sha: "abc", summary: "Init", author: "Dev", date_unix: 10, refs: ["HEAD"] }],
    has_more: true,
  }));
  expect(log.hasMore).toBe(true);
  expect(log.entries[0]?.summary).toBe("Init");

  const saved = sanitizeDiffTabs([
    { id: "diff:src/main.rs", layout: "unified", editable: true },
    { id: "nope", layout: "split" },
  ]);
  expect(saved).toEqual([{ id: "diff:src/main.rs", layout: "unified", editable: false }]);
  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
    diffTabs: saved,
    activeDiffId: "diff:src/main.rs",
  });
  const restored = extractWorkspaceState(doc, "local:/repo");
  expect(restored?.activeDiffId).toBe("diff:src/main.rs");
  expect(restored?.diffTabs?.[0]?.layout).toBe("unified");
});

test("parses git graph rows and drops invalid lanes", () => {
  const graph = parseGitGraph(JSON.stringify({
    type: "git_graph",
    rows: [
      {
        sha: "0123456789abcdef0123456789abcdef01234567",
        short_sha: "0123456",
        summary: "Merge branch",
        author: "Dev",
        date_unix: 1_700_000_000,
        refs: ["HEAD -> main", 1],
        parents: [
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ],
        lane: 0,
        lanes: [
          { column: 0, color: 0, kind: "start" },
          { column: 1, color: 1, kind: "fork_out" },
          { column: 1, color: 1, kind: "not_a_lane" },
        ],
      },
      {
        sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        short_sha: "bbbbbbb",
        summary: "Side",
        author: "Dev",
        date_unix: 1_699_000_000,
        refs: [],
        parents: ["cccccccccccccccccccccccccccccccccccccccc"],
        lane: 1,
        lanes: [{ column: 1, color: 2, kind: "unknown" }],
      },
      { sha: "missing fields" },
    ],
    has_more: true,
  }));
  expect(graph.hasMore).toBe(true);
  expect(graph.rows).toHaveLength(2);
  expect(graph.rows[0]?.summary).toBe("Merge branch");
  expect(graph.rows[0]?.refs).toEqual(["HEAD -> main"]);
  expect(graph.rows[0]?.parents).toHaveLength(2);
  expect(graph.rows[0]?.lanes.map((lane) => lane.kind)).toEqual(["start", "fork_out"]);
  expect(graph.rows[1]?.lanes).toEqual([]);
});

test("parses git worktrees and drops invalid rows", () => {
  const worktrees = parseGitWorktrees(JSON.stringify({
    type: "git_worktrees",
    worktrees: [
      {
        path: "/repo",
        head: "abc",
        branch: "main",
        is_main: true,
        is_current: true,
        locked: false,
        prunable: false,
        dirty: 2,
        ahead: 1,
        behind: 0,
      },
      {
        path: "/repo-wt",
        head: "def",
        branch: null,
        is_main: false,
        is_current: false,
        locked: true,
        prunable: false,
        dirty: 0,
        ahead: 0,
        behind: 3,
      },
      { path: 1 },
    ],
  }));
  expect(worktrees).toHaveLength(2);
  expect(worktrees[0]?.branch).toBe("main");
  expect(worktrees[0]?.is_main).toBe(true);
  expect(worktrees[0]?.dirty).toBe(2);
  expect(worktrees[0]?.ahead).toBe(1);
  expect(worktrees[1]?.branch).toBe(null);
  expect(worktrees[1]?.locked).toBe(true);
  expect(worktrees[1]?.behind).toBe(3);
  expect(() => parseGitWorktrees("{}")).toThrow("Invalid Git worktrees");
});
