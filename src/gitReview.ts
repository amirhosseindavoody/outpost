import type { GitDiffSnapshot, GitEntry } from "./gitTree";
import {
  encodeDiffTabId,
  parseDiffTabId,
  type DiffComparisonMode,
  type DiffTabSpec,
} from "./gitDiff";

export type GitLogEntry = {
  sha: string;
  short_sha: string;
  summary: string;
  author: string;
  date_unix: number;
  refs: string[];
};

export type GitGraphLane = {
  column: number;
  color: number;
  kind: "pass" | "start" | "end" | "merge_in" | "fork_out";
};

export type GitGraphRow = {
  sha: string;
  short_sha: string;
  summary: string;
  author: string;
  date_unix: number;
  refs: string[];
  parents: string[];
  lane: number;
  lanes: GitGraphLane[];
};

export type GitWorktree = {
  path: string;
  head: string;
  branch: string | null;
  is_main: boolean;
  is_current: boolean;
  locked: boolean;
  prunable: boolean;
  dirty: number;
  ahead: number;
  behind: number;
};

export type GitCommitFile = {
  path: string;
  status: string;
  original_path?: string | null;
};

export type GitCommitDetails = {
  commit: GitLogEntry;
  message: string;
  files: GitCommitFile[];
};

export type GitConflictContents = {
  path: string;
  conflicted: boolean;
  base: string | null;
  current: string | null;
  incoming: string | null;
  binary: boolean;
  truncated: boolean;
};

export type PersistedDiffTab = {
  id: string;
  layout: "split" | "unified";
  editable: boolean;
  contextPath?: string | null;
};

const MAX_DIFF_TABS = 16;

export function gitRefJson(kind: "worktree" | "index" | "commit", rev?: string): string {
  if (kind === "commit") return JSON.stringify({ kind, rev: rev ?? "HEAD" });
  return JSON.stringify({ kind });
}

export function gitRefsForMode(mode: DiffComparisonMode, rev?: string): { base: string; target: string } {
  if (mode === "unstaged") {
    return { base: gitRefJson("index"), target: gitRefJson("worktree") };
  }
  if (mode === "staged") {
    return { base: gitRefJson("commit", "HEAD"), target: gitRefJson("index") };
  }
  if (mode === "commit") {
    const sha = rev || "HEAD";
    return { base: gitRefJson("commit", `${sha}^`), target: gitRefJson("commit", sha) };
  }
  return { base: gitRefJson("commit", "HEAD"), target: gitRefJson("worktree") };
}

export function normalizeGitDiff(raw: string): GitDiffSnapshot {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || typeof parsed.path !== "string") {
    throw new Error("Invalid Git diff");
  }
  return {
    path: parsed.path,
    old_text: typeof parsed.old_text === "string" ? parsed.old_text : "",
    new_text: typeof parsed.new_text === "string" ? parsed.new_text : "",
    old_exists: parsed.old_exists !== false,
    new_exists: parsed.new_exists !== false,
    binary: parsed.binary === true,
    truncated: parsed.truncated === true,
  };
}

function isLogEntry(value: unknown): value is GitLogEntry {
  if (!isRecord(value)) return false;
  return typeof value.sha === "string"
    && typeof value.short_sha === "string"
    && typeof value.summary === "string"
    && typeof value.author === "string"
    && typeof value.date_unix === "number"
    && Array.isArray(value.refs);
}

export function parseGitLog(raw: string): { entries: GitLogEntry[]; hasMore: boolean } {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) throw new Error("Invalid Git log");
  const entries = parsed.entries.filter(isLogEntry).map((entry) => ({
    ...entry,
    refs: entry.refs.filter((item): item is string => typeof item === "string"),
  }));
  return { entries, hasMore: parsed.has_more === true };
}

function isGraphLaneKind(value: unknown): value is GitGraphLane["kind"] {
  return value === "pass" || value === "start" || value === "end" || value === "merge_in" || value === "fork_out";
}

function graphLane(value: unknown): GitGraphLane | null {
  if (!isRecord(value) || typeof value.column !== "number" || typeof value.color !== "number" || !isGraphLaneKind(value.kind)) {
    return null;
  }
  return { column: value.column, color: value.color, kind: value.kind };
}

function isGraphRow(value: unknown): value is Omit<GitGraphRow, "refs" | "parents" | "lanes"> & {
  refs: unknown[];
  parents: unknown[];
  lanes: unknown[];
} {
  if (!isRecord(value)) return false;
  return typeof value.sha === "string"
    && typeof value.short_sha === "string"
    && typeof value.summary === "string"
    && typeof value.author === "string"
    && typeof value.date_unix === "number"
    && Array.isArray(value.refs)
    && Array.isArray(value.parents)
    && typeof value.lane === "number"
    && Array.isArray(value.lanes);
}

export function parseGitGraph(raw: string): { rows: GitGraphRow[]; hasMore: boolean } {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.rows)) throw new Error("Invalid Git graph");
  const rows = parsed.rows.filter(isGraphRow).map((row) => ({
    sha: row.sha,
    short_sha: row.short_sha,
    summary: row.summary,
    author: row.author,
    date_unix: row.date_unix,
    refs: row.refs.filter((item): item is string => typeof item === "string"),
    parents: row.parents.filter((item): item is string => typeof item === "string"),
    lane: row.lane,
    lanes: row.lanes.map(graphLane).filter((lane): lane is GitGraphLane => lane !== null),
  }));
  return { rows, hasMore: parsed.has_more === true };
}

function isWorktree(value: unknown): value is GitWorktree {
  if (!isRecord(value)) return false;
  return typeof value.path === "string"
    && typeof value.head === "string"
    && (typeof value.branch === "string" || value.branch == null)
    && typeof value.dirty === "number"
    && typeof value.ahead === "number"
    && typeof value.behind === "number";
}

export function parseGitWorktrees(raw: string): GitWorktree[] {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.worktrees)) throw new Error("Invalid Git worktrees");
  return parsed.worktrees.filter(isWorktree).map((item) => ({
    path: item.path,
    head: item.head,
    branch: typeof item.branch === "string" ? item.branch : null,
    is_main: item.is_main === true,
    is_current: item.is_current === true,
    locked: item.locked === true,
    prunable: item.prunable === true,
    dirty: item.dirty,
    ahead: item.ahead,
    behind: item.behind,
  }));
}

export function parseGitCommit(raw: string): GitCommitDetails {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isLogEntry(parsed.commit) || typeof parsed.message !== "string" || !Array.isArray(parsed.files)) {
    throw new Error("Invalid Git commit");
  }
  const files: GitCommitFile[] = [];
  for (const file of parsed.files) {
    if (!isRecord(file) || typeof file.path !== "string" || typeof file.status !== "string") continue;
    files.push({
      path: file.path,
      status: file.status,
      original_path: typeof file.original_path === "string" ? file.original_path : null,
    });
  }
  return {
    commit: {
      ...parsed.commit,
      refs: parsed.commit.refs.filter((item): item is string => typeof item === "string"),
    },
    message: parsed.message,
    files,
  };
}

export function parseGitConflict(raw: string): GitConflictContents {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || typeof parsed.path !== "string") throw new Error("Invalid Git conflict");
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    path: parsed.path,
    conflicted: parsed.conflicted === true,
    base: text(parsed.base),
    current: text(parsed.current),
    incoming: text(parsed.incoming),
    binary: parsed.binary === true,
    truncated: parsed.truncated === true,
  };
}

export function formatGitDate(unix: number): string {
  if (!Number.isFinite(unix) || unix <= 0) return "";
  const date = new Date(unix * 1000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function diffSpecFromEntry(path: string, entry: GitEntry | undefined): DiffTabSpec {
  if (!entry) return { path, mode: "head" };
  const staged = entry.staged !== " " && entry.staged !== "." && entry.staged !== "?";
  const unstaged = entry.unstaged !== " " && entry.unstaged !== "." && entry.unstaged !== "?";
  if (staged && !unstaged) return { path, mode: "staged", contextPath: entry.original_path ?? null };
  return { path, mode: "head", contextPath: entry.original_path ?? null };
}

export function sanitizeDiffTabs(value: unknown): PersistedDiffTab[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tabs: PersistedDiffTab[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    const id = item.id;
    if (!id || id.length > 1024 || seen.has(id) || !parseDiffTabId(id)) continue;
    seen.add(id);
    const layout = item.layout === "unified" ? "unified" : "split";
    const editable = item.editable === true && layout === "split";
    const contextPath = typeof item.contextPath === "string" && item.contextPath.length > 0 && item.contextPath.length <= 1024
      ? item.contextPath
      : null;
    const tab: PersistedDiffTab = { id, layout, editable };
    if (contextPath) tab.contextPath = contextPath;
    tabs.push(tab);
    if (tabs.length >= MAX_DIFF_TABS) break;
  }
  return tabs.length ? tabs : undefined;
}

export function specFromPersistedTab(tab: PersistedDiffTab): DiffTabSpec | null {
  const spec = parseDiffTabId(tab.id);
  if (!spec) return null;
  if (tab.contextPath) spec.contextPath = tab.contextPath;
  return spec;
}

export function persistedTabId(spec: DiffTabSpec): string {
  return encodeDiffTabId(spec);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
