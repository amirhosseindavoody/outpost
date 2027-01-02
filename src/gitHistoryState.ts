import { signal } from "nsh";
import { useHost } from "./host";
import {
  parseGitCommit,
  parseGitGraph,
  parseGitLog,
  type GitCommitFile,
  type GitGraphRow,
  type GitLogEntry,
} from "./gitReview";

export type GitHistoryHost = {
  /** Runs a Git action with the app's busy state and error reporting. */
  runGit: (action: () => Promise<void>) => Promise<void> | void;
  /** Clears whatever the history view replaces, such as Settings. */
  beforeOpen: () => void;
  disposed: () => boolean;
};

/**
 * The commit graph in Source Control and the history view: what is loaded,
 * which commit is selected, and the requests that fill them.
 */
export function createGitHistory(host: GitHistoryHost) {
  const workspaceHost = useHost();
  const historyOpen = signal(false);
  const historyPath = signal<string | null>(null);
  const historyEntries = signal<GitLogEntry[]>([]);
  const historyHasMore = signal(false);
  const historyLimit = signal(50);
  const historyLoading = signal(false);
  const historySelected = signal<string | null>(null);
  const historyMessage = signal("");
  const historyFiles = signal<GitCommitFile[]>([]);
  const graphRows = signal<GitGraphRow[]>([]);
  const graphHasMore = signal(false);
  const graphLoading = signal(false);
  const graphLimit = signal(100);
  const graphSelected = signal<string | null>(null);
  /** The branch the graph is of, or null for every branch. */
  const graphBranch = signal<string | null>(null);
  let graphRequest = 0;

  async function loadGraph(limit: number) {
    const request = ++graphRequest;
    graphLoading.set(true);
    try {
      const result = parseGitGraph(await workspaceHost.gitGraph(limit, 0, graphBranch()));
      if (host.disposed() || request !== graphRequest) return;
      graphRows.set(result.rows);
      graphHasMore.set(result.hasMore);
      graphLimit.set(limit);
    } finally {
      if (request === graphRequest) graphLoading.set(false);
    }
  }

  /** Drops the graph and ignores any load still running. */
  function clearGraph() {
    graphRequest += 1;
    graphRows.set([]);
    graphHasMore.set(false);
    graphLoading.set(false);
  }

  /** Forgets the graph and the history view, for a new workspace. */
  function resetForWorkspace() {
    clearGraph();
    graphSelected.set(null);
    graphBranch.set(null);
    graphLimit.set(100);
    historyOpen.set(false);
  }

  async function loadHistory(path: string | null, limit: number) {
    historyLoading.set(true);
    try {
      const result = parseGitLog(await workspaceHost.gitLog(path, limit));
      historyEntries.set(result.entries);
      historyHasMore.set(result.hasMore);
      historyLimit.set(limit);
    } finally {
      historyLoading.set(false);
    }
  }

  function openHistory(path: string | null) {
    return host.runGit(async () => {
      historyPath.set(path);
      historyOpen.set(true);
      historySelected.set(null);
      historyMessage.set("");
      historyFiles.set([]);
      host.beforeOpen();
      await loadHistory(path, 50);
    });
  }

  async function selectHistoryCommit(sha: string) {
    historySelected.set(sha);
    historyLoading.set(true);
    try {
      const details = parseGitCommit(await workspaceHost.gitCommitShow(sha));
      if (historySelected() !== sha) return;
      historyMessage.set(details.message);
      historyFiles.set(details.files);
    } finally {
      historyLoading.set(false);
    }
  }

  async function selectGraphCommit(sha: string) {
    graphSelected.set(sha);
    await openHistory(null);
    await selectHistoryCommit(sha);
  }

  return {
    historyOpen,
    historyPath,
    historyEntries,
    historyHasMore,
    historyLimit,
    historyLoading,
    historySelected,
    historyMessage,
    historyFiles,
    graphRows,
    graphHasMore,
    graphLoading,
    graphLimit,
    graphSelected,
    graphBranch,
    loadGraph,
    clearGraph,
    resetForWorkspace,
    loadHistory,
    openHistory,
    selectHistoryCommit,
    selectGraphCommit,
  };
}
