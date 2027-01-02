import { AlertDialog } from "nsh/base";
import { useHost } from "../host";
import type { FileEditorState } from "../FileEditor";
import type { GitEntry } from "../gitTree";
import { t } from "../i18n";
import { git } from "./client";

export type GitActionsHost = {
  editor: FileEditorState;
  /** Runs a Git action with the app's busy state and error reporting. */
  runGit: (action: () => Promise<void>) => Promise<void>;
  /** Reads the Git status again. */
  reload: () => Promise<void>;
  refreshExplorer: () => Promise<unknown>;
  notify: (message: string) => void;
};

/** What Source Control's buttons do to the repository. */
export function createGitActions({ editor, runGit, reload, refreshExplorer, notify }: GitActionsHost) {
  const workspaceHost = useHost();
  async function confirmed(title: string, description: string, action: string) {
    const result = await AlertDialog.show({
      title,
      description,
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "confirm", label: action, role: "destructive" },
      ],
    });
    return result.action === "confirm";
  }

  /** Shows files that Git changed on disk: in their tabs, the explorer and the status. */
  async function showChanged(paths = editor.files().map((file) => file.path)) {
    if (paths.length) await editor.syncExternal(paths);
    await refreshExplorer();
    await reload();
  }

  const stage = (path: string) => runGit(async () => {
    await workspaceHost.gitStage(path);
    await reload();
  });

  const unstage = (path: string) => runGit(async () => {
    await workspaceHost.gitUnstage(path);
    await reload();
  });

  async function revert(entry: GitEntry) {
    const hasStaged = entry.staged !== " " && entry.staged !== "?";
    const description = hasStaged ? t("dialog.revertStaged") : t("dialog.revertWorking");
    if (!await confirmed(t("dialog.revertPath", { path: entry.path }), description, t("dialog.revert"))) return;
    await runGit(async () => {
      await workspaceHost.gitRevert(entry.path);
      await showChanged(entry.original_path ? [entry.path, entry.original_path] : [entry.path]);
    });
  }

  async function removeUntracked(entry: GitEntry) {
    if (!await confirmed(t("dialog.deletePath", { path: entry.path }), t("dialog.deleteUntracked"), t("dialog.delete"))) return;
    await runGit(async () => {
      await workspaceHost.gitRemoveUntracked(entry.path);
      await showChanged([entry.path]);
    });
  }

  /** Commits, and says whether it worked. */
  async function commit(message: string) {
    let committed = false;
    await runGit(async () => {
      await workspaceHost.gitCommit(message);
      committed = true;
      await reload();
    });
    return committed;
  }

  /** Commits these files as they are, whatever is staged, and says whether it worked. */
  async function commitPaths(message: string, paths: string[]) {
    let committed = false;
    await runGit(async () => {
      await git(workspaceHost, "commit_paths", { message, paths });
      committed = true;
      await reload();
    });
    return committed;
  }

  const pull = () => runGit(async () => {
    const summary = await workspaceHost.gitPull();
    notify(summary || "Pulled changes");
    await showChanged();
  });

  const push = () => runGit(async () => {
    const summary = await workspaceHost.gitPush();
    notify(summary || "Pushed changes");
    await reload();
  });

  return { stage, unstage, revert, removeUntracked, commit, commitPaths, pull, push, showChanged };
}
