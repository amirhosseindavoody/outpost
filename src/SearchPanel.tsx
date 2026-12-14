import { Scroll, Text, View, cleanup, effect, signal } from "nsh";
import { Button, DiffView, Input } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import type { FileLocation } from "./TerminalPane";
import type { BufferRevision, WorkspaceEditBufferUpdate } from "./FileEditor";
import { FileIcon } from "./fileIcons";
import { Icon, IconButton } from "./Icon";
import { rtlLabel, t } from "./i18n";
import { colors, font, fontSize, layout, radius, space, styles } from "./theme";

export type WorkspaceSearchMatch = {
  path: string;
  line: number;
  column: number;
  match_len: number;
  snippet: string;
  open_buffer: boolean;
  dirty: boolean;
};

export type WorkspaceSearchGroup = {
  path: string;
  dirty: boolean;
  matches: WorkspaceSearchMatch[];
};

export type WorkspaceReplaceFilePreview = {
  kind: "edit" | "create" | "rename" | "delete";
  path: string;
  new_path?: string | null;
  old_text: string;
  new_text: string;
  old_exists: boolean;
  new_exists: boolean;
  open_buffer: boolean;
  dirty_before: boolean;
  edit_count: number;
};

export type WorkspaceReplacePreviewState = {
  proposal_id: string;
  query: string;
  replacement: string;
  files: WorkspaceReplaceFilePreview[];
  selectedPaths: Set<string>;
  selectedIndex: number;
  total_matches: number;
  truncated: boolean;
  layout: "split" | "unified";
  applying: boolean;
  error: string | null;
};

export function parseGlobList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function groupSearchMatches(matches: WorkspaceSearchMatch[]): WorkspaceSearchGroup[] {
  const byPath = new Map<string, WorkspaceSearchGroup>();
  for (const match of matches) {
    let group = byPath.get(match.path);
    if (!group) {
      group = { path: match.path, dirty: match.dirty, matches: [] };
      byPath.set(match.path, group);
    }
    if (match.dirty) group.dirty = true;
    group.matches.push(match);
  }
  return [...byPath.values()];
}

export function SearchPanel(props: {
  connected: () => boolean;
  focusSeq: () => number;
  openWithReplace: () => boolean;
  knownRevisions: () => Promise<BufferRevision[]>;
  onOpenMatch: (location: FileLocation) => void | Promise<void>;
  onPreviewReplace: (preview: WorkspaceReplacePreviewState) => void;
  onError: (failure: unknown) => void;
}) {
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
  const collapsedFiles = signal(new Set<string>());
  let queryInputRef: { focus(): void } | undefined;
  let searchSeq = 0;
  let activeSearchId: string | null = null;
  let searchTimer: number | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    clearTimeout(searchTimer);
    if (activeSearchId) {
      void WorkspaceHost.workspaceSearchCancel(activeSearchId).catch(() => {});
      activeSearchId = null;
    }
  });

  effect(() => {
    if (props.openWithReplace()) replaceOpen.set(true);
  });

  effect(() => {
    const seq = props.focusSeq();
    if (seq > 0) {
      setTimeout(() => queryInputRef?.focus(), 20);
    }
  });

  async function runSearch(immediate = false) {
    clearTimeout(searchTimer);
    const q = query();
    if (!q) {
      if (activeSearchId) {
        const prev = activeSearchId;
        activeSearchId = null;
        void WorkspaceHost.workspaceSearchCancel(prev).catch(() => {});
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
      void WorkspaceHost.workspaceSearchCancel(prev).catch(() => {});
    }
    const seq = ++searchSeq;
    const id = `ws-search-${seq}`;
    activeSearchId = id;
    searching.set(true);
    searchError.set("");
    canceled.set(false);
    const execute = async () => {
      if (disposed || !props.connected() || seq !== searchSeq) return;
      try {
        const raw = await WorkspaceHost.workspaceSearchQuery(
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
        await WorkspaceHost.workspaceSearchCancel(id);
      } catch (failure) {
        props.onError(failure);
      }
    }
  }

  async function previewReplace() {
    const q = query();
    if (!q || previewing()) return;
    previewing.set(true);
    searchError.set("");
    try {
      const known = await props.knownRevisions();
      const raw = await WorkspaceHost.workspaceReplacePreview(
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
      props.onPreviewReplace({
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

  function toggleFile(path: string) {
    const next = new Set(collapsedFiles());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    collapsedFiles.set(next);
  }

  const groups = () => groupSearchMatches(matches());

  const toggleChip = (active: boolean) => ({
    height: layout.controlXs,
    paddingHorizontal: space.cozy,
    borderRadius: radius.base,
    borderWidth: 1,
    borderColor: active ? colors.primary : colors.border,
    backgroundColor: active ? colors.selected : colors.background,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  });

  return (
    <View testID="search-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        height: layout.sidebarHeaderHeight,
        paddingHorizontal: space.section,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, ...rtlLabel }}>{t("panel.search")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
          <If when={searching()}>
            <IconButton testID="ws-search-cancel" icon="x" label="Cancel search" color={colors.destructive} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void cancelSearch(); }} />
          </If>
          <IconButton testID="ws-search-refresh" icon="refresh-cw" label="Search again" disabled={!query()} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void runSearch(true); }} />
          <IconButton testID="ws-search-filters-toggle" icon="filter" label="Toggle file filters" selected={filtersOpen()} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => filtersOpen.set(!filtersOpen())} />
        </View>
      </View>

      <View style={{ padding: space.base, gap: space.cozy, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
          <IconButton
            testID="ws-replace-toggle"
            icon={replaceOpen() ? "chevron-down" : "chevron-right"}
            label={replaceOpen() ? "Hide replace" : "Show replace"}
            size={layout.controlXs}
            iconSize={layout.iconXs}
            onPress={() => replaceOpen.set(!replaceOpen())}
          />
          <Input
            testID="ws-search-query"
            ref={(ref) => { queryInputRef = ref; }}
            value={query()}
            placeholder="Search across workspace"
            autoCorrect={false}
            autoCapitalize="none"
            onChange={({ value }) => query.set(value)}
            onSubmit={() => { void runSearch(true); }}
            style={[styles.compactInput, { flex: 1, minWidth: 0, height: 26 }]}
          />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
          <Button testID="ws-search-case" accessibilityLabel="Match case" accessibilityState={{ selected: caseSensitive() }}
            onPress={() => caseSensitive.set(!caseSensitive())} style={toggleChip(caseSensitive())}>
            <Text style={{ color: caseSensitive() ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>Aa</Text>
          </Button>
          <Button testID="ws-search-word" accessibilityLabel="Match whole word" accessibilityState={{ selected: wholeWord() }}
            onPress={() => wholeWord.set(!wholeWord())} style={toggleChip(wholeWord())}>
            <Text style={{ color: wholeWord() ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>W</Text>
          </Button>
          <Button testID="ws-search-regex" accessibilityLabel="Use regular expression" accessibilityState={{ selected: regex() }}
            onPress={() => regex.set(!regex())} style={toggleChip(regex())}>
            <Text style={{ color: regex() ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>.*</Text>
          </Button>
          <Button testID="ws-search-ignore" accessibilityLabel="Use ignore files" accessibilityState={{ selected: respectIgnore() }}
            onPress={() => respectIgnore.set(!respectIgnore())} style={toggleChip(respectIgnore())}>
            <Text style={{ color: respectIgnore() ? colors.foreground : colors.muted, fontSize: fontSize.label }}>Ignore</Text>
          </Button>
        </View>

        <If when={replaceOpen()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
            <Input
              testID="ws-replace-input"
              value={replacement()}
              placeholder="Replace with"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => replacement.set(value)}
              onSubmit={() => { void previewReplace(); }}
              style={[styles.compactInput, { flex: 1, minWidth: 0, height: 26 }]}
            />
            <Button
              testID="ws-replace-preview-btn"
              disabled={!query() || previewing()}
              onPress={() => { void previewReplace(); }}
              style={{ height: 26, paddingHorizontal: space.base, borderRadius: radius.base, backgroundColor: colors.selected, justifyContent: "center" }}
            >
              <Text style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 500 }}>
                {previewing() ? "…" : "Preview"}
              </Text>
            </Button>
          </View>
        </If>

        <If when={filtersOpen()}>
          <View style={{ gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
            <Input
              testID="ws-search-include"
              value={includeText()}
              placeholder="Files to include (e.g. *.rs, src/**)"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => includeText.set(value)}
              style={[styles.compactInput, { height: 24 }]}
            />
            <Input
              testID="ws-search-exclude"
              value={excludeText()}
              placeholder="Files to exclude (e.g. *.lock, tests/**)"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => excludeText.set(value)}
              style={[styles.compactInput, { height: 24 }]}
            />
          </View>
        </If>
      </View>

      <If when={searchError()}>
        <View style={{ paddingHorizontal: space.base, paddingVertical: space.cozy, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="ws-search-error" style={{ color: colors.destructive, fontSize: fontSize.label }}>{searchError()}</Text>
        </View>
      </If>

      <View style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text testID="ws-search-status" style={{ color: colors.muted, fontSize: fontSize.label }}>
          {searching()
            ? "Searching workspace…"
            : canceled()
              ? `Search canceled (${matches().length} found)`
              : !query()
                ? "Type to search workspace files and open buffers"
                : `${matches().length}${truncated() ? "+" : ""} ${matches().length === 1 ? "result" : "results"} in ${groups().length} ${groups().length === 1 ? "file" : "files"}`}
        </Text>
      </View>

      <Scroll testID="ws-search-results" style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: space.cozy, gap: 2 }}>
          <Each of={groups()} key={(group) => group.path}>
            {(group) => {
              const isCollapsed = () => collapsedFiles().has(group().path);
              return (
                <View style={{ gap: 1 }}>
                  <Button
                    testID={"ws-search-file-" + group().path}
                    onPress={() => toggleFile(group().path)}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingHorizontal: space.snug, borderRadius: radius.base }}
                  >
                    <Icon name={isCollapsed() ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
                    <FileIcon name={group().path} kind="file" size={layout.iconXs + 2} />
                    <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>
                      {group().path}
                    </Text>
                    <If when={group().dirty}>
                      <Text style={{ color: colors.warning, fontSize: fontSize.label }}>●</Text>
                    </If>
                    <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{group().matches.length}</Text>
                  </Button>
                  <If when={!isCollapsed()}>
                    <Each of={group().matches} key={(m) => `${m.path}:${m.line}:${m.column}`}>
                      {(match) => (
                        <Button
                          testID={`ws-search-match-${match().path}:${match().line}:${match().column}`}
                          onPress={() => { void props.onOpenMatch({ path: match().path, line: match().line, column: match().column }); }}
                          hoverStyle={{ backgroundColor: colors.accent }}
                          style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingLeft: space.wide, paddingRight: space.snug, paddingVertical: 3, borderRadius: radius.base }}
                        >
                          <Text style={{ color: colors.subtle, fontFamily: font.mono, fontSize: fontSize.label }}>
                            {match().line}:{match().column}
                          </Text>
                          <Text class="truncate" style={{ flex: 1, color: colors.muted, fontFamily: font.mono, fontSize: fontSize.label }}>
                            {match().snippet.trim()}
                          </Text>
                        </Button>
                      )}
                    </Each>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}

export function WorkspaceReplacePreviewPane(props: {
  preview: () => WorkspaceReplacePreviewState;
  onUpdate: (next: WorkspaceReplacePreviewState | null) => void;
  onApplied: (appliedFiles: string[], buffers: WorkspaceEditBufferUpdate[]) => void;
}) {
  const preview = props.preview;

  function toggleFileSelected(path: string) {
    const current = preview();
    const next = new Set(current.selectedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    props.onUpdate({ ...current, selectedPaths: next, error: null });
  }

  async function applySelected(knownRevisions: () => Promise<BufferRevision[]>) {
    const current = preview();
    if (current.applying || !current.selectedPaths.size) return;
    props.onUpdate({ ...current, applying: true, error: null });
    try {
      const known = await knownRevisions();
      const selectedList = current.files
        .filter((file) => current.selectedPaths.has(file.path))
        .map((file) => file.path);
      const raw = await WorkspaceHost.workspaceReplaceApply(
        current.proposal_id,
        JSON.stringify(known),
        JSON.stringify(selectedList),
      );
      const result: {
        proposal_id: string;
        applied_files: string[];
        buffers: WorkspaceEditBufferUpdate[];
      } = JSON.parse(raw);
      props.onUpdate(null);
      props.onApplied(result.applied_files, result.buffers);
    } catch (failure) {
      props.onUpdate({
        ...current,
        applying: false,
        error: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }

  async function cancelPreview() {
    const current = preview();
    props.onUpdate(null);
    await WorkspaceHost.workspaceReplaceCancel(current.proposal_id).catch(() => {});
  }

  return { toggleFileSelected, applySelected, cancelPreview };
}

export function WorkspaceReplacePreviewView(props: {
  preview: () => WorkspaceReplacePreviewState;
  knownRevisions: () => Promise<BufferRevision[]>;
  onUpdate: (next: WorkspaceReplacePreviewState | null) => void;
  onApplied: (appliedFiles: string[], buffers: WorkspaceEditBufferUpdate[]) => void;
}) {
  const preview = props.preview;
  const controller = WorkspaceReplacePreviewPane(props);
  const files = () => preview().files;
  const selectedFile = () => files()[preview().selectedIndex] ?? files()[0] ?? null;

  return (
    <View testID="ws-replace-preview-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.base, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name="search" size={layout.iconXs} color={colors.primary} />
        <Text class="truncate" style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.base, flex: 1 }}>
          Replace "{preview().query}" → "{preview().replacement}" ({preview().selectedPaths.size}/{files().length} files, {preview().total_matches} matches{preview().truncated ? "+" : ""})
        </Text>
        <Button
          testID="ws-replace-layout"
          onPress={() => props.onUpdate({ ...preview(), layout: preview().layout === "split" ? "unified" : "split" })}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}
        >
          <Icon name={preview().layout === "split" ? "columns-2" : "rows-2"} size={layout.iconXs} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>
            {preview().layout === "split" ? "Split" : "Unified"}
          </Text>
        </Button>
        <Button testID="ws-replace-cancel" onPress={() => { void controller.cancelPreview(); }} style={{ paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
        </Button>
        <Button
          testID="ws-replace-apply"
          disabled={preview().applying || preview().selectedPaths.size === 0}
          onPress={() => { void controller.applySelected(props.knownRevisions); }}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: preview().selectedPaths.size === 0 ? colors.elevated : colors.primary }}
        >
          <Icon name="check" size={layout.iconXs} color={colors.background} />
          <Text style={{ color: colors.background, fontWeight: 600, fontSize: fontSize.sm }}>
            {preview().applying ? "Applying…" : "Apply"}
          </Text>
        </Button>
      </View>

      <If when={preview().error}>
        <View style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="ws-replace-error" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{preview().error}</Text>
        </View>
      </If>

      <If when={files().length > 0} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text testID="ws-replace-empty" style={{ color: colors.muted, fontSize: fontSize.base }}>No matching occurrences to replace</Text>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <Scroll style={{ width: 240, borderRightWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <Each of={files()} key={(item) => item.path}>
              {(item, index) => {
                const isSelected = () => index() === preview().selectedIndex;
                const isChecked = () => preview().selectedPaths.has(item().path);
                return (
                  <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: colors.border, backgroundColor: isSelected() ? colors.selected : "transparent", paddingLeft: space.cozy }}>
                    <Button
                      testID={"ws-replace-select-" + item().path}
                      accessibilityLabel={"Include " + item().path}
                      onPress={() => controller.toggleFileSelected(item().path)}
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: radius.sm,
                        borderWidth: 1,
                        borderColor: isChecked() ? colors.primary : colors.border,
                        backgroundColor: isChecked() ? colors.primary : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <If when={isChecked()}>
                        <Icon name="check" size={10} color={colors.foreground} />
                      </If>
                    </Button>
                    <Button
                      testID={"ws-replace-file-" + index()}
                      onPress={() => props.onUpdate({ ...preview(), selectedIndex: index() })}
                      style={{ flex: 1, minWidth: 0, paddingHorizontal: space.base, paddingVertical: space.cozy, gap: 2 }}
                      hoverStyle={{ backgroundColor: colors.accent }}
                    >
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{item().path}</Text>
                      <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                        {item().open_buffer ? (item().dirty_before ? "Open (unsaved)" : "Open buffer") : "On disk"} · {item().edit_count} {item().edit_count === 1 ? "match" : "matches"}
                      </Text>
                    </Button>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <If when={selectedFile()}>
              <DiffView
                testID="ws-replace-diff"
                oldValue={selectedFile()!.old_text}
                newValue={selectedFile()!.new_text}
                language={selectedFile()!.path.split("/").pop()}
                layout={preview().layout}
                style={{ flex: 1, minHeight: 0 }}
              />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
