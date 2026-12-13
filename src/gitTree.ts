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

export type GitSection = "staged" | "changes";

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

export function sectionItems(entries: GitEntry[], section: GitSection): GitSectionItem[] {
  const items: GitSectionItem[] = [];
  for (const entry of entries) {
    const untracked = entry.staged === "?" && entry.unstaged === "?";
    if (section === "staged") {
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
