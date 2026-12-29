import { expect, test } from "nsh/test";
import { branchCommands, isBranchName } from "./branches";
import type { Branch, Branches } from "./client";

const branch = (name: string, kind: Branch["kind"], more: Partial<Branch> = {}): Branch => ({
  name, kind, sha: "a1", summary: "Work", date_unix: 0, is_current: false, elsewhere: false, ahead: 0, behind: 0, ...more,
});
const list: Branches = {
  current: "main",
  truncated: false,
  branches: [
    branch("main", "local", { is_current: true, upstream: "origin/main", ahead: 2 }),
    branch("side", "local", { elsewhere: true }),
    branch("origin/main", "remote"),
    branch("origin/feature/tree", "remote"),
    branch("v1", "tag"),
  ],
};

function rows(query: string) {
  const calls: string[] = [];
  const commands = branchCommands(list, query, {
    switchTo: async (name) => { calls.push(`switch ${name}`); },
    create: async (name) => { calls.push(`create ${name}`); },
  });
  return { commands, calls };
}

test("lists each branch once and leaves out what can't be switched to", async () => {
  const { commands, calls } = rows("");
  expect(commands.map((row) => row.label)).toEqual(["origin/feature/tree", "v1", "main", "side"]);
  expect(commands.map((row) => Boolean(row.disabled))).toEqual([false, false, true, true]);
  expect(commands[2]!.detail).toBe("Current · 0↓ 2↑ · Work");
  await commands[0]!.run();
  expect(calls).toEqual(["switch origin/feature/tree"]);
});

test("offers a new branch named like the query", async () => {
  const { commands, calls } = rows(" fix/typo ");
  const create = commands[commands.length - 1]!;
  expect(create.label).toBe("Create branch fix/typo");
  await create.run();
  expect(calls).toEqual(["create fix/typo"]);
  expect(rows("main").commands.some((row) => row.id === "branch-create")).toBe(false);
  expect(branchCommands(null, "", { switchTo: async () => {}, create: async () => {} })).toEqual([]);
});

test("knows which names Git refuses", () => {
  expect(["a", "fix/typo", "v1.2"].every(isBranchName)).toBe(true);
  expect(["", "-x", "a b", "a..b", "a/", "/a", "a.lock", ".a", "HEAD", "a~1", "x@{1}", "end."].some(isBranchName)).toBe(false);
});
