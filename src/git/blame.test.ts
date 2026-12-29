import { expect, test } from "nsh/test";
import { blameDecorations, blameLabel, commitAt, isCommitted, timeAgo } from "./blame";
import type { Blame } from "./client";

const blame: Blame = {
  commits: [
    { sha: "a1", author: "Ada", date_unix: 1_000_000, summary: "Start" },
    { sha: "0000000000", author: "Not Committed Yet", date_unix: 2_000_000, summary: "" },
  ],
  lines: [
    { start: 0, count: 2, commit: 0 },
    { start: 2, count: 1, commit: 1 },
    { start: 3, count: 4, commit: 0 },
  ],
};

test("finds the commit behind a line", () => {
  expect([0, 1, 2, 3, 6].map((line) => commitAt(blame, line)?.sha)).toEqual(["a1", "a1", "0000000000", "a1", "a1"]);
  expect(commitAt(blame, 7)).toBe(null);
  expect(commitAt({ commits: [], lines: [] }, 0)).toBe(null);
});

test("names the author once per run and keeps every line's text aligned", () => {
  const decorations = blameDecorations(blame);
  expect(decorations.length).toBe(7);
  expect(decorations.filter((item) => item.label !== " ").map((item) => item.range.start.line)).toEqual([0, 2, 3]);
  expect(new Set(decorations.map((item) => (item.labelStyle as { width: number }).width)).size).toBe(1);
  expect(blameDecorations({ commits: blame.commits, lines: [{ start: 0, count: 50_000, commit: 0 }] })).toEqual([]);
});

test("says when a line was written", () => {
  const now = 100_000_000;
  const at = (seconds: number) => timeAgo(now - seconds, now);
  expect([5, 60, 7200, 86_400, 86_400 * 3, 86_400 * 70, 86_400 * 800].map(at)).toEqual([
    "just now", "1 minute ago", "2 hours ago", "yesterday", "3 days ago", "2 months ago", "2 years ago",
  ]);
  expect(timeAgo(now + 50, now)).toBe("just now");
  expect(isCommitted(blame.commits[1]!)).toBe(false);
  expect(blameLabel(blame.commits[1]!)).toBe("Not committed yet");
});
