/** Explorer filters, moves, and the saved folder view. */

export type ExplorerEntry = {
  name: string;
  kind: "directory" | "file" | "other";
  ignored?: boolean;
};

export type ExplorerViewOptions = {
  showHidden: boolean;
  showIgnored: boolean;
  foldersFirst: boolean;
};

export function defaultExplorerView(): ExplorerViewOptions {
  return { showHidden: false, showIgnored: false, foldersFirst: true };
}

export function normalizeExplorerView(value: ExplorerViewOptions): ExplorerViewOptions | undefined {
  const defaults = defaultExplorerView();
  if (
    value.showHidden === defaults.showHidden
    && value.showIgnored === defaults.showIgnored
    && value.foldersFirst === defaults.foldersFirst
  ) return undefined;
  return value;
}

export function sanitizeExplorerView(value: unknown): ExplorerViewOptions {
  const defaults = defaultExplorerView();
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const record = value as Record<string, unknown>;
  return {
    showHidden: record.showHidden === true,
    showIgnored: record.showIgnored === true,
    foldersFirst: record.foldersFirst !== false,
  };
}

export function remapMovedPath(path: string, from: string, to: string): string | null {
  if (!from || from === to) return null;
  if (path === from) return to;
  const prefix = `${from}/`;
  if (path.startsWith(prefix)) return `${to}/${path.slice(prefix.length)}`;
  return null;
}

/** One row of the explorer tree. */
export type ExplorerTreeRow = {
  entry: ExplorerEntry;
  /** Workspace-relative path. */
  path: string;
  /** Nesting level; root entries are 0. */
  depth: number;
  /** A folder whose entries show below it. */
  open: boolean;
};

/** The folders that contain `path`, outermost first, starting with the root (""). */
export function folderAncestors(path: string): string[] {
  if (!path) return [];
  const parts = path.split("/");
  return parts.slice(0, -1).reduce<string[]>((all, _part, index) => [...all, parts.slice(0, index + 1).join("/")], [""]);
}

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * Flattens the listed folders (`tree`, keyed by path, "" for the root) into
 * rows: an open folder's entries follow it. With a query, every listed folder
 * is searched, and a folder shows when its name or something inside it matches.
 */
export function explorerTreeRows(
  tree: Record<string, ExplorerEntry[]>,
  expanded: string[],
  query: string,
  options: ExplorerViewOptions & { patterns: string[] },
  hiddenByPattern: (name: string, patterns: string[]) => boolean,
  /** The folder the tree starts at, "" for the workspace root; depths count from it. */
  root = "",
): ExplorerTreeRow[] {
  const open = new Set(expanded);
  const needle = query.trim().toLowerCase();
  const rows: ExplorerTreeRow[] = [];
  // `filter` is false inside an open folder whose own name matches: it shows all it holds.
  const walk = (dir: string, depth: number, filter: boolean): boolean => {
    const children = tree[dir];
    if (!children) return false;
    let shown = false;
    for (const entry of visibleExplorerEntries(children, { ...options, query: "" }, hiddenByPattern)) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      const matches = !filter || entry.name.toLowerCase().includes(needle);
      if (entry.kind !== "directory") {
        if (matches) {
          rows.push({ entry, path, depth, open: false });
          shown = true;
        }
        continue;
      }
      const at = rows.length;
      const row: ExplorerTreeRow = { entry, path, depth, open: open.has(path) };
      rows.push(row);
      let inner = false;
      if (!filter) {
        if (row.open) walk(path, depth + 1, false);
      } else if (matches && row.open) {
        walk(path, depth + 1, false);
      } else if (tree[path]) {
        inner = walk(path, depth + 1, true);
        row.open = inner;
      } else {
        row.open = false;
      }
      if (matches || inner) shown = true;
      else rows.splice(at, rows.length - at);
    }
    return shown;
  };
  walk(root, 0, needle !== "");
  return rows;
}

export function visibleExplorerEntries(
  entries: ExplorerEntry[],
  options: ExplorerViewOptions & { patterns: string[]; query: string },
  hiddenByPattern: (name: string, patterns: string[]) => boolean,
): ExplorerEntry[] {
  const query = options.query.trim().toLowerCase();
  const visible = entries.filter((entry) => {
    const hidden = entry.name.startsWith(".") || hiddenByPattern(entry.name, options.patterns);
    if (hidden && !options.showHidden) return false;
    if (entry.ignored && !options.showIgnored) return false;
    if (query && !entry.name.toLowerCase().includes(query)) return false;
    return true;
  });
  visible.sort((left, right) => {
    if (options.foldersFirst) {
      const leftDir = left.kind === "directory" ? 0 : 1;
      const rightDir = right.kind === "directory" ? 0 : 1;
      if (leftDir !== rightDir) return leftDir - rightDir;
    }
    return left.name.localeCompare(right.name);
  });
  return visible;
}
