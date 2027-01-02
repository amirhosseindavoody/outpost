import { cleanup, effect, signal } from "nsh";
import { useHost } from "../host";
import type { BufferRevision } from "../FileEditor";
import { groupSearchMatches, parseGlobList, type WorkspaceSearchMatch } from "./matches";
import type { WorkspaceReplaceFilePreview, WorkspaceReplacePreviewState } from "./ReplacePreview";

export type SearchState = ReturnType<typeof createSearch>;

/** The workspace search: one, whether the sidebar or the dialog shows it. */
export function createSearch(host: {
  connected: () => boolean;
  knownRevisions: () => Promise<BufferRevision[]>;
  onPreviewReplace: (preview: WorkspaceReplacePreviewState) => void;
  onError: (failure: unknown) => void;
}) {
  const workspaceHost = useHost();
  const focus = signal(0);
  const query = signal("");
  const replacement = signal("");
  const replaceOpen = signal(false);
  const filtersOpen = signal(false);
  const caseSensitive = signal(true);
  const wholeWord = signal(false);
  const regex = signal(false);
  const respectIgnore = signal(true);
  const includeText = signal("");
  const excludeText = signal("");
  const matches = signal<WorkspaceSearchMatch[]>([]);
  const truncated = signal(false);
  const canceled = signal(false);
  const searching = signal(false);
  const previewing = signal(false);
  const searchError = signal("");
  const closed = signal<ReadonlySet<string>>(new Set());
  let searchSeq = 0;
  let activeSearchId: string | null = null;
  let searchTimer: number | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    clearTimeout(searchTimer);
    if (activeSearchId) {
      void workspaceHost.workspaceSearchCancel(activeSearchId).catch(() => {});
      activeSearchId = null;
    }
  });

  async function runSearch(immediate = false) {
    clearTimeout(searchTimer);
    const q = query();
    if (!q) {
      if (activeSearchId) {
        const prev = activeSearchId;
        activeSearchId = null;
        void workspaceHost.workspaceSearchCancel(prev).catch(() => {});
      }
      matches.set([]);
      truncated.set(false);
      canceled.set(false);
      searching.set(false);
      searchError.set("");
      return;
    }
    if (activeSearchId) {
      const prev = activeSearchId;
      activeSearchId = null;
      void workspaceHost.workspaceSearchCancel(prev).catch(() => {});
    }
    const seq = ++searchSeq;
    const id = `ws-search-${seq}`;
    activeSearchId = id;
    searching.set(true);
    searchError.set("");
    canceled.set(false);
    const execute = async () => {
      if (disposed || !host.connected() || seq !== searchSeq) return;
      try {
        const raw = await workspaceHost.workspaceSearchQuery(
          id,
          q,
          200,
          caseSensitive(),
          wholeWord(),
          regex(),
          JSON.stringify(parseGlobList(includeText())),
          JSON.stringify(parseGlobList(excludeText())),
          respectIgnore(),
        );
        if (disposed || seq !== searchSeq) return;
        const parsed: {
          matches: WorkspaceSearchMatch[];
          truncated: boolean;
          canceled: boolean;
        } = JSON.parse(raw);
        matches.set(parsed.matches);
        truncated.set(parsed.truncated);
        canceled.set(parsed.canceled);
      } catch (failure) {
        if (!disposed && seq === searchSeq) {
          matches.set([]);
          searchError.set(failure instanceof Error ? failure.message : String(failure));
        }
      } finally {
        if (activeSearchId === id) activeSearchId = null;
        if (!disposed && seq === searchSeq) searching.set(false);
      }
    };

    if (immediate) {
      await execute();
    } else {
      searchTimer = setTimeout(() => { void execute(); }, 180);
    }
  }

  effect(() => {
    void query();
    void caseSensitive();
    void wholeWord();
    void regex();
    void respectIgnore();
    void includeText();
    void excludeText();
    void runSearch(false);
  });

  async function cancelSearch() {
    clearTimeout(searchTimer);
    searchSeq++;
    const id = activeSearchId;
    activeSearchId = null;
    searching.set(false);
    canceled.set(true);
    if (id) {
      try {
        await workspaceHost.workspaceSearchCancel(id);
      } catch (failure) {
        host.onError(failure);
      }
    }
  }

  async function previewReplace() {
    const q = query();
    if (!q || previewing()) return;
    previewing.set(true);
    searchError.set("");
    try {
      const known = await host.knownRevisions();
      const raw = await workspaceHost.workspaceReplacePreview(
        q,
        replacement(),
        caseSensitive(),
        wholeWord(),
        regex(),
        JSON.stringify(parseGlobList(includeText())),
        JSON.stringify(parseGlobList(excludeText())),
        respectIgnore(),
        null,
        JSON.stringify(known),
      );
      const parsed: {
        proposal_id: string;
        files: WorkspaceReplaceFilePreview[];
        total_matches: number;
        truncated: boolean;
      } = JSON.parse(raw);
      host.onPreviewReplace({
        proposal_id: parsed.proposal_id,
        query: q,
        replacement: replacement(),
        files: parsed.files,
        selectedPaths: new Set(parsed.files.map((item) => item.path)),
        selectedIndex: 0,
        total_matches: parsed.total_matches,
        truncated: parsed.truncated,
        layout: "split",
        applying: false,
        error: null,
      });
    } catch (failure) {
      searchError.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (!disposed) previewing.set(false);
    }
  }

  /** Folds or unfolds a file or a folder of the results. */
  function toggle(id: string) {
    const next = new Set(closed());
    if (!next.delete(id)) next.add(id);
    closed.set(next);
  }

  /** Forgets the search, for another workspace. */
  function reset() {
    query.set("");
    replacement.set("");
    includeText.set("");
    excludeText.set("");
    closed.set(new Set());
    void runSearch(true);
  }

  return {
    query, replacement, replaceOpen, filtersOpen, caseSensitive, wholeWord, regex, respectIgnore, includeText, excludeText,
    matches, truncated, canceled, searching, previewing, searchError, closed, focus,
    groups: () => groupSearchMatches(matches()),
    run: () => runSearch(true),
    cancel: cancelSearch,
    previewReplace,
    toggle,
    reset,
  };
}
