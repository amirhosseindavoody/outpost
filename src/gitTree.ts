export type GitEntry = {
  path: string;
  staged: string;
  unstaged: string;
  original_path?: string | null;
};

export type GitStatusSnapshot = {
  repo: boolean;
  branch: string;
  entries: GitEntry[];
};

export type GitDiffSnapshot = {
  path: string;
  old_text: string;
  new_text: string;
  old_exists: boolean;
  new_exists: boolean;
  binary: boolean;
  truncated: boolean;
};

/** `all` is both halves in one list, for commits made of ticked files. */
export type GitSection = "staged" | "changes" | "all";

const STATUS_PRIORITY: Record<string, number> = {
  U: 5,
  D: 4,
  M: 3,
  R: 2,
  C: 2,
  "?": 1,
  A: 1,
};

/** Resolves the highest-priority Git status code affecting a file or directory path. */
export function gitEntryStatus(
  entries: ReadonlyArray<GitEntry>,
  path: string,
  isDir: boolean,
): { code: string; staged: boolean } | null {
  if (!entries.length) return null;
  if (!isDir) {
    const match = entries.find((entry) => entry.path === path);
    if (!match) return null;
    if (match.unstaged === "?" || match.unstaged === "U") return { code: match.unstaged, staged: false };
    if (match.staged === "U") return { code: "U", staged: false };
    if (match.unstaged && match.unstaged !== " " && match.unstaged !== ".") {
      return { code: match.unstaged, staged: false };
    }
    if (match.staged && match.staged !== " " && match.staged !== ".") {
      return { code: match.staged, staged: true };
    }
    return null;
  }
  const prefix = path + "/";
  let best: { code: string; staged: boolean; weight: number } | null = null;
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const status = gitEntryStatus([entry], entry.path, false);
    if (!status) continue;
    const weight = STATUS_PRIORITY[status.code] ?? 1;
    if (!best || weight > best.weight) {
      best = { code: status.code, staged: status.staged, weight };
    }
  }
  return best ? { code: best.code, staged: best.staged } : null;
}

export type GitSectionItem = {
  entry: GitEntry;
  status: string;
  untracked: boolean;
};

export type GitTreeNode =
  | {
      kind: "dir";
      id: string;
      dir: string;
      name: string;
      depth: number;
      count: number;
    }
  | {
      kind: "file";
      id: string;
      path: string;
      name: string;
      depth: number;
      status: string;
      entry: GitEntry;
      untracked: boolean;
    };

type DirBucket = {
  dir: string;
  name: string;
  dirs: Map<string, DirBucket>;
  files: GitSectionItem[];
  count: number;
};

/** New files wait to be ticked: they may be there by accident. */
export function tickedAtFirst(entry: GitEntry): boolean {
  return entry.staged !== "?";
}

export function sectionItems(entries: GitEntry[], section: GitSection): GitSectionItem[] {
  const items: GitSectionItem[] = [];
  for (const entry of entries) {
    const untracked = entry.staged === "?" && entry.unstaged === "?";
    if (section === "all") {
      items.push({ entry, status: untracked ? "?" : entry.unstaged === " " ? entry.staged : entry.unstaged, untracked });
    } else if (section === "staged") {
      if (!untracked && entry.staged !== " ") {
        items.push({ entry, status: entry.staged, untracked: false });
      }
    } else if (untracked) {
      items.push({ entry, status: "?", untracked: true });
    } else if (entry.unstaged !== " ") {
      items.push({ entry, status: entry.unstaged, untracked: false });
    }
  }
  return items;
}

export function buildGitTree(entries: GitEntry[], section: GitSection, collapsed: Set<string>): GitTreeNode[] {
  const root: DirBucket = { dir: "", name: "", dirs: new Map(), files: [], count: 0 };
  for (const item of sectionItems(entries, section)) {
    const parts = item.entry.path.split("/");
    let cursor = root;
    cursor.count++;
    for (let index = 0; index < parts.length - 1; index++) {
      const part = parts[index];
      const nextDir = cursor.dir ? `${cursor.dir}/${part}` : part;
      let child = cursor.dirs.get(part);
      if (!child) {
        child = { dir: nextDir, name: part, dirs: new Map(), files: [], count: 0 };
        cursor.dirs.set(part, child);
      }
      child.count++;
      cursor = child;
    }
    cursor.files.push(item);
  }

  const rows: GitTreeNode[] = [];
  function visit(bucket: DirBucket, depth: number) {
    const dirs = [...bucket.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const dir of dirs) {
      const id = `${section}:dir:${dir.dir}`;
      rows.push({ kind: "dir", id, dir: dir.dir, name: dir.name, depth, count: dir.count });
      if (!collapsed.has(id)) visit(dir, depth + 1);
    }
    const files = [...bucket.files].sort((a, b) => a.entry.path.localeCompare(b.entry.path));
    for (const item of files) {
      const name = item.entry.path.split("/").pop() ?? item.entry.path;
      rows.push({
        kind: "file",
        id: `${section}:file:${item.entry.path}`,
        path: item.entry.path,
        name,
        depth,
        status: item.status,
        entry: item.entry,
        untracked: item.untracked,
      });
    }
  }
  visit(root, 0);
  return rows;
}
