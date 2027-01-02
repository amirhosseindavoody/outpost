import { presentAgentDiff, type TranscriptItem } from "./agentTranscript";

/**
 * What an agent session changed and produced, read from its transcript.
 *
 * Every backend reports file edits as tool calls with a kind, the paths it
 * touched and, when it has one, a diff. Nothing here asks the daemon or git,
 * so the lists work for any agent and stay the same after a restart.
 */

export type ChangeStatus = "added" | "modified" | "deleted" | "moved";

export type FileEdit = {
  toolId: string;
  title: string;
  diff?: string;
  running: boolean;
};

export type ChangedFile = {
  /** The path as the agent reported it, for opening the file. */
  path: string;
  /** The path relative to the workspace root when it is inside it. */
  label: string;
  status: ChangeStatus;
  additions: number;
  deletions: number;
  edits: FileEdit[];
};

export type AgentArtifact =
  | { kind: "file"; key: string; path: string; label: string }
  | { kind: "code"; key: string; language: string; code: string; lines: number }
  | { kind: "link"; key: string; url: string; label: string };

const FILE_KINDS = new Set(["edit", "delete", "move"]);

function clean(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** `path` relative to `root` when it is inside it, else the path as given. */
export function workspaceRelative(path: string, root: string): string {
  const file = clean(path.trim());
  const base = clean(root.trim());
  if (base && file.startsWith(`${base}/`)) return file.slice(base.length + 1);
  return file.replace(/^\.\//, "");
}

/** Paths named in a diff's `+++ b/…` or `--- a/…` headers. */
function diffPaths(diff: string): string[] {
  const paths: string[] = [];
  for (const line of diff.split("\n")) {
    const header = /^(?:\+\+\+|---) (?:[ab]\/)?(.+)$/.exec(line);
    const path = header?.[1]?.trim();
    if (path && path !== "/dev/null" && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * The part of a multi-file diff that belongs to `path`. Git patches split at
 * `diff --git`; Codex file changes put each path on its own line before its
 * diff. A diff with one part is returned whole.
 */
export function diffForPath(diff: string, path: string, paths: readonly string[], label = path): string {
  const lines = diff.split("\n");
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (line.startsWith("diff --git ") || paths.includes(line.trim())) starts.push(index);
  });
  if (starts.length < 2) return diff;
  const sections = starts.map((start, index) => lines.slice(start, starts[index + 1]).join("\n"));
  const mentions = (section: string) => {
    const first = section.split("\n", 1)[0]?.trim() ?? "";
    const named = diffPaths(section);
    return [path, label].some((name) => first === name || named.includes(name) || first.endsWith(` b/${name}`));
  };
  return sections.find(mentions) ?? diff;
}

/** True when the diff writes a file that did not exist before. */
export function diffCreatesFile(diff: string): boolean {
  if (/(^|\n)new file mode /.test(diff) || /(^|\n)--- \/dev\/null(\n|$)/.test(diff)) return true;
  // A write with no old side: "+++ b/path" first, with no "--- a/path" header.
  if (diff.startsWith("+++ ")) return true;
  const shown = presentAgentDiff(diff);
  return shown.mode === "texts" && shown.oldText.trim() === "";
}

/** True when the diff removes the whole file. */
function diffDeletesFile(diff: string): boolean {
  return /(^|\n)deleted file mode /.test(diff) || /(^|\n)\+\+\+ \/dev\/null(\n|$)/.test(diff);
}

function textLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Added and removed line counts for one diff. */
export function diffStats(diff: string): { additions: number; deletions: number } {
  const shown = presentAgentDiff(diff);
  if (shown.mode === "texts") {
    const before = textLines(shown.oldText);
    const after = textLines(shown.newText);
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (
      end < before.length - start
      && end < after.length - start
      && before[before.length - 1 - end] === after[after.length - 1 - end]
    ) end++;
    return { additions: after.length - start - end, deletions: before.length - start - end };
  }
  const lines = shown.mode === "patch" ? shown.patch.split("\n") : shown.lines.map((line) => line.text);
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

type Touched = { path: string; label: string; status: ChangeStatus; diff?: string; additions: number; deletions: number };
const touched = new WeakMap<TranscriptItem, { root: string; files: Touched[] }>();

/** The files one call changed. A row that didn't change is read once. */
function touchedFiles(item: Extract<TranscriptItem, { kind: "tool" }>, root: string): Touched[] {
  const known = touched.get(item);
  if (known?.root === root) return known.files;
  const files: Touched[] = [];
  const paths = item.locations.length > 0 ? item.locations : item.diff ? diffPaths(item.diff) : [];
  for (const path of paths) {
    const label = workspaceRelative(path, root);
    if (!label) continue;
    const diff = item.diff ? diffForPath(item.diff, path, paths, label) : undefined;
    let status: ChangeStatus;
    if (item.toolKind === "delete" || (diff && diffDeletesFile(diff))) status = "deleted";
    else if (item.toolKind === "move") status = "moved";
    else status = diff && diffCreatesFile(diff) ? "added" : "modified";
    files.push({ path, label, status, diff, ...(diff ? diffStats(diff) : { additions: 0, deletions: 0 }) });
  }
  touched.set(item, { root, files });
  return files;
}

/**
 * Files the agent changed, in the order it first touched them. Failed and
 * still pending (not yet approved) tool calls are left out; a running one
 * counts, so the list fills in as the agent works.
 */
export function changedFiles(items: readonly TranscriptItem[], root: string): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const item of items) {
    if (item.kind !== "tool" || !FILE_KINDS.has(item.toolKind)) continue;
    if (item.status === "failed" || item.status === "pending") continue;
    for (const { path, label, status, diff, ...stats } of touchedFiles(item, root)) {
      const entry = files.get(label);
      const edit: FileEdit = { toolId: item.id, title: item.title, diff, running: item.status === "in_progress" };
      if (!entry) {
        files.set(label, { path, label, status, additions: stats.additions, deletions: stats.deletions, edits: [edit] });
        continue;
      }
      if (entry.edits.some((known) => known.toolId === item.id)) continue;
      entry.edits.push(edit);
      entry.additions += stats.additions;
      entry.deletions += stats.deletions;
      // A file the agent created stays new while it keeps editing it.
      if (status === "deleted" || status === "moved") entry.status = status;
      else if (entry.status === "deleted") entry.status = status === "added" ? "added" : "modified";
    }
  }
  return [...files.values()];
}

/** Fenced code blocks in a reply, with their language tag. */
export function codeBlocks(markdown: string): { language: string; code: string }[] {
  const blocks: { language: string; code: string }[] = [];
  const fence = /(^|\n)(```|~~~)([^\n`]*)\n([\s\S]*?)\n\2[ \t]*(?=\n|$)/g;
  for (let match = fence.exec(markdown); match; match = fence.exec(markdown)) {
    const language = (match[3] ?? "").trim().split(/\s+/)[0] ?? "";
    const code = match[4] ?? "";
    if (code.trim()) blocks.push({ language, code });
  }
  return blocks;
}

/** Web links in a reply: Markdown links first, then bare URLs. */
export function webLinks(markdown: string): { url: string; label: string }[] {
  const links: { url: string; label: string }[] = [];
  const seen = new Set<string>();
  const add = (url: string, label: string) => {
    const trimmed = url.replace(/[).,;:!?]+$/, "");
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    links.push({ url: trimmed, label: label || trimmed });
  };
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const markdownLink = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
  for (const match of withoutCode.matchAll(markdownLink)) add(match[2] ?? "", match[1] ?? "");
  const prose = withoutCode.replace(markdownLink, "$1");
  for (const match of prose.matchAll(/https?:\/\/[^\s<>()\]]+/g)) add(match[0], "");
  return links;
}

const replies = new WeakMap<TranscriptItem, { blocks: ReturnType<typeof codeBlocks>; links: ReturnType<typeof webLinks> }>();

/** A reply's code and links. A row that didn't change is read once. */
function replyParts(item: Extract<TranscriptItem, { kind: "assistant" }>) {
  let parts = replies.get(item);
  if (!parts) replies.set(item, parts = { blocks: codeBlocks(item.text), links: webLinks(item.text) });
  return parts;
}

/**
 * What the agent produced: files it created and still exist, code blocks and
 * web links from its replies. Changed files that already existed belong to
 * the changes list, not here.
 */
export function agentArtifacts(items: readonly TranscriptItem[], root: string): AgentArtifact[] {
  const artifacts: AgentArtifact[] = [];
  for (const file of changedFiles(items, root)) {
    if (file.status === "added") artifacts.push({ kind: "file", key: `file:${file.label}`, path: file.path, label: file.label });
  }
  const code = new Set<string>();
  const links = new Set<string>();
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    for (const block of replyParts(item).blocks) {
      if (code.has(block.code)) continue;
      code.add(block.code);
      artifacts.push({
        kind: "code",
        key: `code:${item.key}:${code.size}`,
        language: block.language,
        code: block.code,
        lines: block.code.split("\n").length,
      });
    }
    for (const link of replyParts(item).links) {
      if (links.has(link.url)) continue;
      links.add(link.url);
      artifacts.push({ kind: "link", key: `link:${link.url}`, url: link.url, label: link.label });
    }
  }
  return artifacts;
}

type TreeInfo = { id: string; updated_ms: number; created_ms: number; forked_from?: string; side_of?: string };

/** One row of the session list's fork tree. */
export type TreeRow<T> = {
  view: T;
  depth: number;
  /** For each level above the row's own: whether a guide line passes through. */
  lines: boolean[];
  /** The last fork of its parent: its guide line stops at the row. */
  last: boolean;
  /** Forks under this session, shown or folded. */
  forks: number;
  folded: boolean;
};

/**
 * Sessions as a fork tree: each root (newest first), then its forks under it
 * (oldest first), with what the guide lines of a file tree need. Forks of a
 * session in `folded` are left out. A fork whose parent is gone is a root.
 * Side questions are left out; they show inside their session.
 */
export function sessionTree<T extends { info: TreeInfo }>(
  views: readonly T[],
  folded: ReadonlySet<string> = new Set(),
): TreeRow<T>[] {
  const shown = views.filter((view) => !view.info.side_of);
  const ids = new Set(shown.map((view) => view.info.id));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const view of shown) {
    const parent = view.info.forked_from;
    if (parent && ids.has(parent) && parent !== view.info.id) {
      const list = children.get(parent) ?? [];
      list.push(view);
      children.set(parent, list);
    } else {
      roots.push(view);
    }
  }
  roots.sort((left, right) => right.info.updated_ms - left.info.updated_ms || left.info.id.localeCompare(right.info.id));
  const rows: TreeRow<T>[] = [];
  const seen = new Set<string>();
  const walk = (view: T, depth: number, lines: boolean[], last: boolean) => {
    if (seen.has(view.info.id)) return;
    seen.add(view.info.id);
    const forks = (children.get(view.info.id) ?? []).filter((fork) => !seen.has(fork.info.id))
      .sort((left, right) => left.info.created_ms - right.info.created_ms || left.info.id.localeCompare(right.info.id));
    const isFolded = forks.length > 0 && folded.has(view.info.id);
    rows.push({ view, depth, lines, last, forks: forks.length, folded: isFolded });
    if (isFolded) {
      for (const fork of forks) markSeen(fork);
      return;
    }
    const below = depth >= 1 ? [...lines, !last] : [];
    forks.forEach((fork, index) => walk(fork, depth + 1, below, index === forks.length - 1));
  };
  const markSeen = (view: T) => {
    if (seen.has(view.info.id)) return;
    seen.add(view.info.id);
    for (const fork of children.get(view.info.id) ?? []) markSeen(fork);
  };
  for (const root of roots) walk(root, 0, [], true);
  // A cycle of forks has no root; show what is left at the top level.
  for (const view of shown) walk(view, 0, [], true);
  return rows;
}

/** The last folder of a workspace root, which names its group. */
export function workspaceRootName(root: string): string {
  const parts = root.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.pop() || root || "/";
}

/** A workspace with its sessions, for the list of all of them. */
export type SessionPlace<T> = {
  /** Its target, which names its machine too. */
  target: string;
  name: string;
  /** What the window calls its machine, or "" for this computer, which goes without saying. */
  machine: string;
  sessions: readonly T[];
};

/** The sessions of one workspace in the list of all. */
export type WorkspaceGroup<T> = Omit<SessionPlace<T>, "sessions"> & {
  /** The workspace that is open in this window. */
  current: boolean;
  /** Sessions of the workspace, side questions not counted. */
  count: number;
  rows: TreeRow<T>[];
};

export type WaitingSession<T> = Omit<SessionPlace<T>, "sessions"> & { current: boolean; view: T };

/**
 * The list of all sessions: on top those that wait for the user, the one that
 * waits longest first, then each workspace that has others, the open one first.
 * `others` come in the order of their machines.
 * Each group is its own fork tree; a fork of a session on top is a root.
 */
export function allSessions<T extends { info: TreeInfo & { status: string } }>(
  current: SessionPlace<T>,
  others: readonly SessionPlace<T>[],
  folded: ReadonlySet<string> = new Set(),
): { waiting: WaitingSession<T>[]; groups: WorkspaceGroup<T>[] } {
  const waits = (view: T) => view.info.status === "waiting_approval" && !view.info.side_of;
  const machines = [...new Set(others.map((place) => place.machine))];
  const places = [current, ...[...others].sort((left, right) =>
    machines.indexOf(left.machine) - machines.indexOf(right.machine) || left.name.localeCompare(right.name) || left.target.localeCompare(right.target))];
  return {
    waiting: places
      .flatMap(({ sessions, ...place }) => sessions.filter(waits).map((view) => ({ ...place, view, current: place.target === current.target })))
      .sort((left, right) => left.view.info.updated_ms - right.view.info.updated_ms),
    groups: places
      .map(({ sessions, ...place }) => ({
        ...place,
        current: place.target === current.target,
        count: sessions.filter((view) => !view.info.side_of).length,
        rows: sessionTree(sessions.filter((view) => !waits(view)), folded),
      }))
      .filter((group) => group.current || group.rows.length > 0),
  };
}
