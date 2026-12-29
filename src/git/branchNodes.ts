import type { Branch } from "./client";

export type BranchRow =
  | { kind: "folder"; id: string; name: string; depth: number; count: number; open: boolean }
  | { kind: "branch"; id: string; name: string; depth: number; branch: Branch };

type Folder = { folders: Map<string, Folder>; branches: { name: string; branch: Branch }[]; count: number };

const empty = (): Folder => ({ folders: new Map(), branches: [], count: 0 });

/**
 * Branches as a tree: local ones, then each remote's, then tags, with a
 * folder for each part of a name before a `/`. `toggled` holds the folders
 * pressed: remotes and tags start folded, the rest open.
 */
export function branchRows(branches: Branch[], toggled: ReadonlySet<string>, names: { tags: string }): BranchRow[] {
  const place = (root: Folder, parts: string[], branch: Branch) => {
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      folder.count++;
      let next = folder.folders.get(part);
      if (!next) folder.folders.set(part, next = empty());
      folder = next;
    }
    folder.count++;
    folder.branches.push({ name: parts[parts.length - 1]!, branch });
  };
  const rows: BranchRow[] = [];
  function visit(folder: Folder, prefix: string, depth: number, folded: boolean) {
    // The list is the newest first; the branch you are on leads.
    const leaves = [...folder.branches].sort((a, b) => Number(b.branch.is_current) - Number(a.branch.is_current));
    for (const { name, branch } of leaves) rows.push({ kind: "branch", id: `${prefix}${name}`, name, depth, branch });
    for (const [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
      const id = `${prefix}${name}/`;
      const open = toggled.has(id) === folded;
      rows.push({ kind: "folder", id, name, depth, count: child.count, open });
      if (open) visit(child, id, depth + 1, false);
    }
  }
  for (const kind of ["local", "remote", "tag"] as const) {
    const root = empty();
    for (const branch of branches) {
      if (branch.kind === kind) place(root, kind === "tag" ? [names.tags, ...branch.name.split("/")] : branch.name.split("/"), branch);
    }
    visit(root, `${kind}:`, 0, kind !== "local");
  }
  return rows;
}
