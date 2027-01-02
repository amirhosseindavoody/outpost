import { effect, signal } from "nsh";
import { blockId } from "../blocks/registry";
import type { FileEditorState } from "../FileEditor";
import { t } from "../i18n";
import { git, type GitRef } from "./client";
import { useHost } from "../host";

/**
 * What a tab of changes compares, which is also its key in the dock:
 * - `all`: everything that is not committed, staged or not
 * - `staged`, `unstaged`: one half of that
 * - `commit:<sha>`: what a commit did
 * - `against:<sha>`: a commit and the working tree
 */
export type ChangesKey = "all" | "staged" | "unstaged" | `commit:${string}` | `against:${string}`;

export type Changes = { patch: string; omitted: string[] };

const HEAD: GitRef = { kind: "commit", rev: "HEAD" };

export function changesRefs(key: string): { base: GitRef; target: GitRef } | null {
  if (key === "all") return { base: HEAD, target: { kind: "worktree" } };
  if (key === "staged") return { base: HEAD, target: { kind: "index" } };
  if (key === "unstaged") return { base: { kind: "index" }, target: { kind: "worktree" } };
  const [kind, rev] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (!/^[0-9a-f]{4,64}$/.test(rev)) return null;
  if (kind === "commit") return { base: { kind: "commit", rev: `${rev}^` }, target: { kind: "commit", rev } };
  if (kind === "against") return { base: { kind: "commit", rev }, target: { kind: "worktree" } };
  return null;
}

export function changesTitle(key: string): string {
  if (key === "staged") return t("changes.staged");
  if (key === "unstaged") return t("changes.unstaged");
  const sha = key.slice(key.indexOf(":") + 1, key.indexOf(":") + 8);
  if (key.startsWith("commit:")) return t("changes.commit", { sha });
  if (key.startsWith("against:")) return t("changes.against", { sha });
  return t("changes.all");
}

/** Tabs that show every changed file of a comparison, one under the other. */
export function createChanges(host: {
  editor: FileEditorState;
  /** Changes whenever the repository or a file in it did. */
  version: () => unknown;
  reportError: (failure: unknown) => void;
}) {
  const workspaceHost = useHost();
  const open = signal<Record<string, Changes | null>>({});

  async function load(key: string) {
    const refs = changesRefs(key);
    if (!refs) return;
    const { patch, omitted } = await git(workspaceHost, "patch", refs);
    // Closed while Git worked.
    if (!(key in open())) return;
    const known = open()[key];
    if (known?.patch === patch && known.omitted.join("\n") === omitted.join("\n")) return;
    open.set({ ...open(), [key]: { patch, omitted } });
  }

  async function show(key: ChangesKey) {
    if (!(key in open())) open.set({ ...open(), [key]: null });
    host.editor.openBlock(blockId("changes", key), { title: changesTitle(key), icon: "file-diff" });
    try {
      await load(key);
    } catch (failure) {
      close(key);
      host.editor.closeBlock(blockId("changes", key));
      host.reportError(failure);
    }
  }

  function close(key: string) {
    const { [key]: _, ...rest } = open();
    open.set(rest);
  }

  let seen: unknown;
  effect(() => {
    const version = host.version();
    if (version === seen) return;
    seen = version;
    // A commit never changes; the rest may have.
    for (const key of Object.keys(open())) if (!key.startsWith("commit:")) void load(key).catch(() => {});
  });

  return { of: (key: string) => open()[key] ?? null, show, close, load };
}
