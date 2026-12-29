export type WorkspaceSearchMatch = {
  path: string;
  line: number;
  column: number;
  match_len: number;
  snippet: string;
  open_buffer: boolean;
  dirty: boolean;
};

export type WorkspaceSearchGroup = {
  path: string;
  dirty: boolean;
  matches: WorkspaceSearchMatch[];
};

export function parseGlobList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function groupSearchMatches(matches: WorkspaceSearchMatch[]): WorkspaceSearchGroup[] {
  const byPath = new Map<string, WorkspaceSearchGroup>();
  for (const match of matches) {
    let group = byPath.get(match.path);
    if (!group) {
      group = { path: match.path, dirty: match.dirty, matches: [] };
      byPath.set(match.path, group);
    }
    if (match.dirty) group.dirty = true;
    group.matches.push(match);
  }
  return [...byPath.values()];
}

export type SearchRow =
  | { kind: "folder"; id: string; name: string; depth: number; count: number; open: boolean }
  | { kind: "file"; id: string; name: string; depth: number; group: WorkspaceSearchGroup; open: boolean }
  | { kind: "match"; id: string; depth: number; match: WorkspaceSearchMatch };

type Folder = { folders: Map<string, Folder>; files: WorkspaceSearchGroup[] };

/**
 * The results as rows: files with their matches, or the same under their
 * folders as a tree. `closed` holds the ids of folded rows, a folder's ending
 * in a slash. A folder that only leads to another shares its row.
 */
export function searchRows(groups: WorkspaceSearchGroup[], tree: boolean, closed: ReadonlySet<string>): SearchRow[] {
  const rows: SearchRow[] = [];
  function file(group: WorkspaceSearchGroup, name: string, depth: number) {
    const open = !closed.has(group.path);
    rows.push({ kind: "file", id: group.path, name, depth, group, open });
    if (!open) return;
    for (const match of group.matches) rows.push({ kind: "match", id: `${match.path}:${match.line}:${match.column}`, depth: depth + 1, match });
  }
  if (!tree) {
    for (const group of groups) file(group, group.path, 0);
    return rows;
  }
  const root: Folder = { folders: new Map(), files: [] };
  for (const group of groups) {
    let folder = root;
    for (const part of group.path.split("/").slice(0, -1)) {
      let next = folder.folders.get(part);
      if (!next) folder.folders.set(part, next = { folders: new Map(), files: [] });
      folder = next;
    }
    folder.files.push(group);
  }
  const count = (folder: Folder): number =>
    folder.files.reduce((sum, group) => sum + group.matches.length, 0) + [...folder.folders.values()].reduce((sum, child) => sum + count(child), 0);
  function visit(folder: Folder, prefix: string, depth: number) {
    for (let [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
      while (!child.files.length && child.folders.size === 1) {
        const [only] = child.folders;
        name += `/${only![0]}`;
        child = only![1];
      }
      const id = `${prefix}${name}/`;
      const open = !closed.has(id);
      rows.push({ kind: "folder", id, name, depth, count: count(child), open });
      if (open) visit(child, id, depth + 1);
    }
    for (const group of folder.files) file(group, group.path.split("/").pop()!, depth);
  }
  visit(root, "", 0);
  return rows;
}
