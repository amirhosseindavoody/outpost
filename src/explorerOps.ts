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
