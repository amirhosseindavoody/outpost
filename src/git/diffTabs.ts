import { effect, signal, untracked } from "nsh";
import { useHost } from "../host";
import { blockId, parseBlockId } from "../blocks/registry";
import type { DiffTabItem } from "../DiffPane";
import type { FileEditorState } from "../FileEditor";
import { diffTabLabel, encodeDiffTabId, type DiffComparisonMode, type DiffTabSpec } from "../gitDiff";
import {
  diffSpecFromEntry,
  gitRefsForMode,
  normalizeGitDiff,
  specFromPersistedTab,
  type GitCommitFile,
  type PersistedDiffTab,
} from "../gitReview";
import type { GitDiffSnapshot, GitStatusSnapshot } from "../gitTree";

const MAX_TABS = 16;

export type DiffTabsHost = {
  editor: FileEditorState;
  status: () => GitStatusSnapshot | null;
  /** Runs a Git action with the app's busy state and error reporting. */
  runGit: (action: () => Promise<void>) => Promise<void>;
  /** Reads the Git status again, and with it these tabs. */
  reload: () => Promise<void>;
  /** Whether anything on screen shows the Git status. */
  followsStatus: () => boolean;
};

/** The diff tabs: which files are compared, how each is shown, and what its buttons do. */
export function createDiffTabs(host: DiffTabsHost) {
  const workspaceHost = useHost();
  const { editor, runGit } = host;
  const tabs = signal<DiffTabItem[]>([]);
  const activeId = signal<string | null>(null);

  const active = () => tabs().find((tab) => tab.id === activeId()) ?? null;
  const openFile = (path: string) => editor.files().find((file) => file.path === path);

  function update(id: string, patch: Partial<DiffTabItem>) {
    tabs.set(tabs().map((tab) => tab.id === id ? { ...tab, ...patch } : tab));
  }

  async function fetchDiff(spec: DiffTabSpec): Promise<GitDiffSnapshot> {
    if (spec.mode === "head") return normalizeGitDiff(await workspaceHost.gitDiff(spec.path));
    const refs = gitRefsForMode(spec.mode, spec.rev);
    return normalizeGitDiff(await workspaceHost.gitDiffBetween(
      spec.path,
      refs.base,
      refs.target,
      spec.contextPath ?? null,
    ));
  }

  async function show(spec: DiffTabSpec, replaceId?: string) {
    const diff = await fetchDiff(spec);
    const id = encodeDiffTabId(spec);
    const previous = tabs().find((tab) => tab.id === (replaceId ?? id));
    const next: DiffTabItem = {
      id,
      spec,
      diff,
      layout: previous?.layout ?? "split",
      editable: previous?.editable ?? false,
      draft: previous?.editable ? previous.draft : null,
      currentHunk: null,
    };
    const kept = tabs().filter((tab) => tab.id !== id && tab.id !== replaceId);
    tabs.set([...kept, next].slice(-MAX_TABS));
    activeId.set(id);
    editor.openBlock(blockId("diff", id), { title: diffTabLabel(spec), icon: "file-diff", detail: spec.path });
  }

  /** Reads the diffs again after the status changed. A file with no changes left loses its tab. */
  async function refresh(status: GitStatusSnapshot) {
    if (!tabs().length) return;
    const refreshed: DiffTabItem[] = [];
    for (const tab of tabs()) {
      if (tab.spec.mode === "commit") {
        refreshed.push(tab);
        continue;
      }
      if (!status.repo || !status.entries.some((entry) => entry.path === tab.spec.path)) continue;
      try {
        const diff = await fetchDiff(tab.spec);
        refreshed.push({ ...tab, diff, draft: tab.editable ? tab.draft : null });
      } catch {
        refreshed.push(tab);
      }
    }
    tabs.set(refreshed);
    if (activeId() && !active()) activeId.set(null);
  }

  /** Opens the diff of a changed file, comparing what its status says changed. */
  function open(path: string) {
    const entry = host.status()?.entries.find((item) => item.path === path);
    return runGit(() => show(diffSpecFromEntry(path, entry)));
  }

  /** Opens what a commit did to a file. */
  function openCommitFile(sha: string, file: GitCommitFile) {
    return runGit(() => show({
      path: file.path,
      mode: "commit",
      rev: sha,
      contextPath: file.original_path ?? null,
    }));
  }

  async function switchMode(mode: DiffComparisonMode) {
    const item = active();
    if (!item || item.spec.mode === "commit" || item.spec.mode === mode) return;
    await show({ ...item.spec, mode }, item.id);
  }

  /** Opens the working copy as a tab behind the diff, which stays in front. */
  async function openWorkingCopy(item: DiffTabItem) {
    if (openFile(item.spec.path)) return;
    await editor.open(item.spec.path);
    editor.select(blockId("diff", item.id));
  }

  async function toggleEditable() {
    const item = active();
    if (!item) return;
    if (item.editable && item.layout === "split") {
      update(item.id, { editable: false });
      return;
    }
    await openWorkingCopy(item);
    // Editing happens in the side by side layout.
    update(item.id, { layout: "split", editable: true, draft: openFile(item.spec.path)?.value ?? item.diff.new_text });
  }

  function changeText(next: string) {
    const item = active();
    if (!item || item.draft === next) return;
    update(item.id, { draft: next });
    if (openFile(item.spec.path)) editor.edit(item.spec.path, next);
  }

  async function saveWorkingCopy() {
    const item = active();
    if (!item) return;
    const text = item.draft ?? openFile(item.spec.path)?.value ?? item.diff.new_text;
    await openWorkingCopy(item);
    editor.edit(item.spec.path, text);
    await editor.save(item.spec.path);
    const diff = await fetchDiff(item.spec);
    update(item.id, { diff, draft: null });
    if (host.followsStatus()) await host.reload();
  }

  async function applyHunk(action: "stage" | "unstage" | "revert", patch: string) {
    const item = active();
    if (!item) return;
    await workspaceHost.gitApplyHunk(item.spec.path, patch, action);
    if (openFile(item.spec.path)) await editor.syncExternal([item.spec.path]);
    await host.reload();
  }

  function close(id: string) {
    const remaining = tabs().filter((tab) => tab.id !== id);
    if (remaining.length === tabs().length) return;
    tabs.set(remaining);
    if (activeId() === id) activeId.set(remaining[remaining.length - 1]?.id ?? null);
  }

  function clear() {
    tabs.set([]);
    activeId.set(null);
  }

  function workingText() {
    const item = active();
    if (!item) return null;
    return item.draft ?? openFile(item.spec.path)?.value ?? null;
  }

  function workingDirty() {
    const item = active();
    if (!item) return false;
    if (item.draft !== null && item.draft !== item.diff.new_text) return true;
    const file = openFile(item.spec.path);
    return Boolean(file && (file.dirty || file.value !== file.text));
  }

  /** Keeps the dock's tabs in step with these. Call once, where the app sets up its blocks. */
  function followDock() {
    let shown = new Set<string>();
    let lastActive: string | null = null;
    effect(() => {
      const list = tabs();
      const front = activeId();
      untracked(() => {
        const ids = new Set<string>();
        for (const tab of list) {
          const id = blockId("diff", tab.id);
          ids.add(id);
          // A diff comes forward when it becomes the active one (shown, restored or picked).
          const focus = tab.id === front && front !== lastActive;
          editor.openBlock(id, { title: diffTabLabel(tab.spec), icon: "file-diff", detail: tab.spec.path }, focus);
        }
        for (const id of shown) if (!ids.has(id)) editor.closeBlock(id);
        shown = ids;
        lastActive = front;
      });
    });
    effect(() => {
      const selected = editor.selected();
      const parsed = selected ? parseBlockId(selected) : null;
      if (parsed?.kind === "diff" && parsed.key && untracked(activeId) !== parsed.key) activeId.set(parsed.key);
    });
  }

  /** The tabs as the saved workspace state holds them. */
  function persisted(): PersistedDiffTab[] {
    return tabs().map((tab) => {
      const item: PersistedDiffTab = { id: tab.id, layout: tab.layout, editable: tab.editable };
      if (tab.spec.contextPath) item.contextPath = tab.spec.contextPath;
      return item;
    });
  }

  async function restore(saved: PersistedDiffTab[], savedActive: string | null | undefined) {
    const restored: DiffTabItem[] = [];
    for (const { id, layout, editable, contextPath } of saved) {
      const spec = specFromPersistedTab({ id, layout, editable, contextPath });
      if (!spec) continue;
      try {
        restored.push({ id, spec, diff: await fetchDiff(spec), layout, editable, draft: null, currentHunk: null });
      } catch {
        // Skip a diff that the repository can no longer show.
      }
    }
    tabs.set(restored);
    activeId.set(savedActive && restored.some((tab) => tab.id === savedActive) ? savedActive : null);
  }

  return {
    tabs,
    activeId,
    active,
    update,
    refresh,
    open,
    openCommitFile,
    switchMode,
    toggleEditable,
    changeText,
    saveWorkingCopy,
    applyHunk,
    close,
    clear,
    workingText,
    workingDirty,
    followDock,
    persisted,
    restore,
  };
}

export type DiffTabs = ReturnType<typeof createDiffTabs>;
