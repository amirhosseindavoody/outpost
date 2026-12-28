// The state of one file tree: the folder it starts at, the folders it has
// listed and opened, and the entry it has selected. Each explorer block in the
// dock has one, so two explorers can show different folders side by side.
import { signal } from "nsh";
import { explorerTreeRows, parentFolder, type ExplorerEntry, type ExplorerTreeRow, type ExplorerViewOptions } from "../explorerOps";
import { foldersToList, type FileChange } from "./fileChanges";

export interface FileTreeOptions {
  /** Lists a workspace-relative folder ("" for the root). */
  list: (path: string) => Promise<ExplorerEntry[]>;
  view: () => ExplorerViewOptions & { patterns: string[] };
  hidden: (name: string, patterns: string[]) => boolean;
  root: string;
  onError: (failure: unknown) => void;
}

export type FileTree = ReturnType<typeof createFileTree>;

/** Whether `path` is `root` or inside it. */
export function within(root: string, path: string): boolean {
  return root === "" || path === root || path.startsWith(`${root}/`);
}

/** The folders between `root` (excluded) and `path` (excluded), outermost first. */
export function foldersBetween(root: string, path: string): string[] {
  if (!within(root, path) || path === root) return [];
  const rest = root === "" ? path : path.slice(root.length + 1);
  const parts = rest.split("/").slice(0, -1);
  return parts.map((_, index) => (root ? `${root}/` : "") + parts.slice(0, index + 1).join("/"));
}

export function createFileTree(options: FileTreeOptions) {
  const root = signal(options.root);
  const tree = signal<Record<string, ExplorerEntry[]>>({});
  const expanded = signal<string[]>([]);
  const selected = signal<string | null>(null);

  async function load(path: string) {
    const listed = await options.list(path);
    tree.set({ ...tree(), [path]: listed });
  }

  const rows = (): ExplorerTreeRow[] => explorerTreeRows(tree(), expanded(), "", options.view(), options.hidden, root());

  async function toggle(path: string) {
    if (expanded().includes(path)) {
      expanded.set(expanded().filter((open) => open !== path));
      return;
    }
    if (!tree()[path]) await load(path);
    expanded.set([...expanded(), path]);
  }

  /** Starts the tree at `path`, a folder. */
  async function navigate(path: string) {
    if (!tree()[path]) await load(path);
    root.set(path);
    expanded.set(expanded().filter((open) => within(path, open) && open !== path));
    if (selected() !== null && !within(path, selected()!)) selected.set(null);
  }

  async function up() {
    if (root() === "") return;
    await navigate(parentFolder(root()));
  }

  /** Opens the folders down to `path` and selects it, starting the tree higher up if `path` is outside it. */
  async function reveal(path: string) {
    if (!within(root(), path)) await navigate(parentFolder(path));
    for (const folder of foldersBetween(root(), path)) {
      if (!tree()[folder]) await load(folder);
      if (!expanded().includes(folder)) expanded.set([...expanded(), folder]);
    }
    selected.set(path);
  }

  async function refresh() {
    const shown = [root(), ...expanded()].filter((path) => tree()[path]);
    for (const path of shown) await load(path);
  }

  /** Lists again what `change` touched. Folders that went away close. */
  async function follow(change: FileChange) {
    for (const path of foldersToList(change, Object.keys(tree()))) {
      try {
        await load(path);
      } catch {
        const { [path]: _gone, ...rest } = tree();
        tree.set(rest);
        expanded.set(expanded().filter((open) => open !== path && !within(path, open)));
      }
    }
  }

  void load(options.root).catch(options.onError);

  return { root, tree, expanded, selected, rows, toggle, navigate, up, reveal, refresh, follow, select: (path: string | null) => selected.set(path) };
}
