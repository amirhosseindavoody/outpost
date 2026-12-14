import { expect, test } from "nsh/test";
import {
  adjacentWorkspaceIndex,
  canRemoveWorktree,
  defaultWorktreePath,
  worktreeBranchLabel,
  worktreeFolderName,
  worktreeRailName,
} from "./worktrees";

test("builds a default worktree path and rail name", () => {
  expect(defaultWorktreePath("/home/dev/project", "feature/login")).toBe("/home/dev/project-feature-login");
  expect(defaultWorktreePath("/home/dev/project/", " topic ")).toBe("/home/dev/project-topic");
  expect(defaultWorktreePath("/project", "wip")).toBe("/project-wip");
  expect(worktreeRailName("/home/dev/project", "feature/login")).toBe("project:feature/login");
  expect(worktreeFolderName("/home/dev/project-feature-login/")).toBe("project-feature-login");
});

test("labels a detached worktree with a short sha", () => {
  expect(worktreeBranchLabel("main", "abcdef1234567890")).toBe("main");
  expect(worktreeBranchLabel(null, "deadbeefcafebabe")).toBe("deadbee");
  expect(worktreeBranchLabel("  ", "abc")).toBe("abc");
  expect(worktreeBranchLabel(null, "")).toBe("detached");
});

test("steps the workspace rail forward and backward", () => {
  expect(adjacentWorkspaceIndex(0, 3, 1)).toBe(1);
  expect(adjacentWorkspaceIndex(2, 3, 1)).toBe(0);
  expect(adjacentWorkspaceIndex(0, 3, -1)).toBe(2);
  expect(adjacentWorkspaceIndex(1, 3, -1)).toBe(0);
  expect(adjacentWorkspaceIndex(-1, 3, 1)).toBe(0);
  expect(adjacentWorkspaceIndex(-1, 4, -1)).toBe(3);
  expect(adjacentWorkspaceIndex(0, 0, 1)).toBe(-1);
});

test("keeps the main and current worktrees", () => {
  expect(canRemoveWorktree({ is_main: true, is_current: true }, true)).toBe(false);
  expect(canRemoveWorktree({ is_main: false, is_current: true }, false)).toBe(false);
  expect(canRemoveWorktree({ is_main: false, is_current: false }, true)).toBe(false);
  expect(canRemoveWorktree({ is_main: false, is_current: false }, false)).toBe(true);
});
