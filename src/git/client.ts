// The Git requests that go through `WorkspaceHost.git`, typed on both sides
// (`GitRequest` and `GitReply` in crates/outpost-protocol/src/git.rs).

import { WorkspaceHost } from "outpost-native";

export type GitRef = { kind: "worktree" } | { kind: "index" } | { kind: "commit"; rev: string };

export type BlameCommit = {
  /** All zeros for lines that are not committed. */
  sha: string;
  author: string;
  date_unix: number;
  summary: string;
  original_path?: string;
};

/** `count` lines from `start` (from 0) that `commits[commit]` wrote. */
export type BlameRun = { start: number; count: number; commit: number };

export type Blame = { commits: BlameCommit[]; lines: BlameRun[] };

export type Branch = {
  name: string;
  kind: "local" | "remote" | "tag";
  sha: string;
  summary: string;
  date_unix: number;
  is_current: boolean;
  /** Checked out in another worktree. */
  elsewhere: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
};

export type Branches = { current: string | null; branches: Branch[]; truncated: boolean };

/** A repository in the workspace: `folder` is "" for the one around it. */
export type Repository = { folder: string; branch: string; changed: number };

type Requests = {
  blame: [{ path: string; revision?: number }, Blame];
  branches: [{}, Branches];
  repositories: [{}, { repositories: Repository[] }];
  switch: [{ name: string; create?: boolean; from?: string }, { branch: string }];
  patch: [{ base?: GitRef; target?: GitRef; paths?: string[] }, { patch: string; omitted: string[] }];
  commit_paths: [{ message: string; paths: string[] }, { sha: string }];
};

/** Sends one Git request to the daemon and returns its reply. */
export async function git<Op extends keyof Requests>(op: Op, fields: Requests[Op][0]): Promise<Requests[Op][1]> {
  const { reply } = JSON.parse(await WorkspaceHost.git(JSON.stringify({ op, ...fields })));
  if (reply?.op !== op) throw new Error("Unexpected answer from Git");
  return reply;
}
