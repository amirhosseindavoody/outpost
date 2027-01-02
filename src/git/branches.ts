import { signal } from "nsh";
import type { Command } from "../CommandPalette";
import { t } from "../i18n";
import { timeAgo } from "./blame";
import { git, type Branch, type Branches } from "./client";
import { useHost } from "../host";

/** Whether Git would take `name` for a branch, near enough to offer it. */
export function isBranchName(name: string): boolean {
  return name !== "" && name !== "HEAD" && name !== "@"
    && !/[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|\/\/|\.$|\/$|^[-/]/.test(name)
    && name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

function detail(branch: Branch): string {
  const parts: string[] = [];
  if (branch.is_current) parts.push(t("branches.current"));
  if (branch.elsewhere) parts.push(t("branches.elsewhere"));
  if (branch.ahead || branch.behind) parts.push(`${branch.behind}↓ ${branch.ahead}↑`);
  if (branch.date_unix) parts.push(timeAgo(branch.date_unix));
  if (branch.summary) parts.push(branch.summary);
  return parts.join(" · ");
}

/** The palette's rows: branches to switch to, and a new one named like the query. */
export function branchCommands(
  list: Branches | null,
  query: string,
  run: { switchTo: (name: string) => Promise<void>; create: (name: string) => Promise<void> },
): Command[] {
  const branches = list?.branches ?? [];
  const local = new Set(branches.filter((branch) => branch.kind === "local").map((branch) => branch.name));
  const rows: Command[] = branches
    // A remote branch with a local one of its name is that same branch here.
    .filter((branch) => branch.kind !== "remote" || !local.has(branch.name.slice(branch.name.indexOf("/") + 1)))
    .map((branch) => ({
      id: `branch-${branch.kind}-${branch.name}`,
      label: branch.name,
      detail: detail(branch),
      icon: branch.is_current ? "check" : branch.kind === "local" ? "git-branch" : branch.kind === "remote" ? "server" : "pin",
      disabled: branch.is_current || branch.elsewhere,
      run: () => run.switchTo(branch.name),
    }));
  // What can't be switched to comes last, so Enter always does something.
  rows.sort((a, b) => Number(a.disabled) - Number(b.disabled));
  const name = query.trim();
  if (isBranchName(name) && !local.has(name)) {
    rows.push({
      id: "branch-create",
      label: t("branches.create", { name }),
      detail: list?.current ? t("branches.createFrom", { branch: list.current }) : undefined,
      icon: "plus",
      run: () => run.create(name),
    });
  }
  return rows;
}

/** The repository's branches, and switching between them. */
export type BranchesState = ReturnType<typeof createBranches>;

export function createBranches(host: {
  runGit: (action: () => Promise<void>) => Promise<void>;
  /** Shows what the switch changed: open files, the explorer and the status. */
  switched: () => Promise<void>;
}) {
  const workspaceHost = useHost();
  const list = signal<Branches | null>(null);
  /** Whether Source Control shows the tree; it loads only then. */
  const open = signal(false);
  /** Folders of the tree pressed since it was first shown. */
  const toggled = signal<ReadonlySet<string>>(new Set());

  function toggleFolder(id: string) {
    const next = new Set(toggled());
    if (!next.delete(id)) next.add(id);
    toggled.set(next);
  }

  async function toggle() {
    open.set(!open());
    if (open()) await load();
  }

  async function load() {
    list.set(await git(workspaceHost, "branches", {}));
  }

  const go = (name: string, create: boolean) => host.runGit(async () => {
    await git(workspaceHost, "switch", create ? { name, create } : { name });
    await host.switched();
  });

  return {
    list,
    open,
    toggled,
    toggle,
    toggleFolder,
    switchTo: (name: string) => go(name, false),
    load,
    /** Reads the list again where it shows. */
    refresh: async () => { if (open()) await load(); },
    clear() {
      list.set(null);
      open.set(false);
    },
    commands: (query: string) => branchCommands(list(), query, {
      switchTo: (name) => go(name, false),
      create: (name) => go(name, true),
    }),
  };
}
