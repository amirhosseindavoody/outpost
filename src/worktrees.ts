import type { GitWorktree } from "./gitReview";

/** Folder name of a repository or worktree path. */
export function worktreeFolderName(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, "");
  const name = trimmed.split("/").filter(Boolean).pop();
  return name || trimmed || path;
}

/** Branch name, or a detached HEAD's short sha. */
export function worktreeBranchLabel(branch: string | null, head: string): string {
  const name = branch?.trim();
  if (name) return name;
  const sha = head.trim();
  if (!sha) return "detached";
  return sha.slice(0, 7);
}

/**
 * Default linked-worktree path: `<repo parent>/<repo name>-<branch>`,
 * with `/` in the branch replaced by `-`.
 */
export function defaultWorktreePath(repoRoot: string, branch: string): string {
  const root = repoRoot.trim().replace(/\/+$/, "") || "/";
  const slash = root.lastIndexOf("/");
  const parent = slash > 0 ? root.slice(0, slash) : "";
  const name = (slash >= 0 ? root.slice(slash + 1) : root) || "repo";
  const slug = branch.trim().replace(/\//g, "-");
  const folder = `${name}-${slug}`;
  if (!parent) return `/${folder}`;
  return `${parent}/${folder}`;
}

/** Rail label for a worktree of `repoRoot`: `<repo>:<branch>`. */
export function worktreeRailName(repoRoot: string, branch: string): string {
  return `${worktreeFolderName(repoRoot)}:${branch.trim()}`;
}

/**
 * Index `direction` steps from `current` in a rail of `count` entries.
 * Wraps. An unknown current index steps from the start (next) or the end (previous).
 */
export function adjacentWorkspaceIndex(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  const origin = current >= 0 && current < count ? current : direction > 0 ? -1 : 0;
  return (origin + direction + count) % count;
}

/** Whether this linked worktree can be removed from the open repository. */
export function canRemoveWorktree(tree: Pick<GitWorktree, "is_main" | "is_current">, active: boolean): boolean {
  return !tree.is_main && !tree.is_current && !active;
}
