// What the daemon's folder watch says changed on disk, and which of the things
// a window shows have to be read again for it. No UI here: App.tsx supplies
// how to list a folder, ask Git and check a file.

/** Paths are relative to the workspace root, which is "" in `folders`. */
export type FileChange = {
  /** Files written, created, moved or deleted. */
  files: string[];
  /** Folders whose entries changed. */
  folders: string[];
  /** The repository's HEAD, index or refs changed. */
  git: boolean;
  /** More changed than the lists say: look at everything again. */
  rescan: boolean;
};

export function mergeFileChanges(left: FileChange | null, right: FileChange): FileChange {
  if (!left) return right;
  const rescan = left.rescan || right.rescan;
  const both = (a: string[], b: string[]) => rescan ? [] : [...new Set([...a, ...b])];
  return {
    files: both(left.files, right.files),
    folders: both(left.folders, right.folders),
    git: left.git || right.git,
    rescan,
  };
}

/** Which of the folders a tree has listed have to be listed again. */
export function foldersToList(change: FileChange, listed: readonly string[]): string[] {
  if (change.rescan) return [...listed];
  const changed = new Set(change.folders);
  return listed.filter((path) => changed.has(path));
}

/** Which of the open files may have other text on disk now. */
export function filesToCheck(change: FileChange, open: readonly string[]): string[] {
  if (change.rescan) return [...open];
  const changed = new Set(change.files);
  // A folder that moved or went away takes its files with it.
  return open.filter((path) => changed.has(path) || change.folders.some((folder) => folder && path.startsWith(`${folder}/`)));
}

/** Whether what Git says about the workspace may differ now. */
export function touchesGit(change: FileChange): boolean {
  return change.git || change.rescan || change.files.length > 0;
}

/**
 * Runs `apply` for changes as they come, never twice at once: what arrives
 * while it runs, or within `restMs` of its end, is one change for its next
 * run. A build that writes for minutes then costs a steady trickle of work.
 */
export function fileChangeQueue(apply: (change: FileChange) => Promise<void>, restMs = 300) {
  let waiting: FileChange | null = null;
  let running = false;
  let disposed = false;

  async function run() {
    if (running) return;
    running = true;
    try {
      while (waiting && !disposed) {
        const change = waiting;
        waiting = null;
        await apply(change);
        await new Promise((resolve) => setTimeout(resolve, restMs));
      }
    } finally {
      running = false;
    }
  }

  return {
    push(change: FileChange) {
      waiting = mergeFileChanges(waiting, change);
      void run();
    },
    dispose() {
      disposed = true;
      waiting = null;
    },
  };
}
