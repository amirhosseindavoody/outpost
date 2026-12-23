import { Scroll, Storage, Text, View, cleanup, effect, keymap, signal, untracked, type JSX } from "nsh";
import type { Point } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { Button, DiffView, DockArea, Editor, Input, Tooltip, type DockAreaLayout, type EditorCommand, type EditorDecoration, type EditorEdit, type EditorRef, type EditorSearchResult, type EditorSelection } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { t } from "./i18n";
import { isDisconnectError } from "./session";
import { isVirtualBufferPath, virtualBufferPath } from "./clientCommands";
import type { FileLocation } from "./TerminalPane";
import type { SymbolPaletteItem } from "./CommandPalette";
import { createNavigationHistory, type NavLocation } from "./navigation";
import { createLanguageTools, LanguagePanels, WorkspaceEditPreviewPane, language, languageLabel } from "./LanguageTools";
import { editorLanguageHint, type LanguageContext } from "./languages";
import { isMarkdownFile, MarkdownPreview, type MarkdownViewMode } from "./MarkdownPreview";
import { logDecorations } from "./logHighlight";
import { computeLiveGutterDecorations } from "./gitDiff";
import { conflictDecorations, parseMergeConflicts } from "./mergeConflicts";
import { ConflictBar } from "./ConflictBar";
import {
  defaultFindOptions,
  formatEditorSearchStatus,
  isSingleLineSelection,
  previewReplacementText,
  type FindOptions,
  type PersistedSearchOptions,
} from "./editorSearch";
import { remapMovedPath } from "./explorerOps";
import { LargeFileView, openLargeFile, type LargeFile } from "./LargeFile";
import {
  BUILT_IN_OPENERS,
  EDITOR_OPENER,
  HEX_OPENER,
  isViewerPath,
  LARGE_OPENER,
  MARKDOWN_OPENER,
  rankOpeners,
  isExtensionOpener,
  resourceFromOpenError,
  VIEWER_OPENERS,
  viewerPath,
  viewerTarget,
  type Opener,
  type OpenerOverrides,
  type Resource,
} from "./blocks/openers";
import { fsStat, resourceFromStat, type FileStat } from "./blocks/fs";
import { isBlockPath, type BlockInfo } from "./blocks/registry";
import { DropHighlight, paneCard, type PaneStyle } from "./ui";
import { FileViewer } from "./blocks/viewers";
import {
  bookmarkDecorations,
  nextBookmark,
  previousBookmark,
  pushMacro,
  sanitizeEditorExtras,
  toggleBookmark,
  type PersistedEditorExtras,
} from "./editorExtras";
import { FileIcon } from "./fileIcons";
import { Icon, IconButton } from "./Icon";
import { colors, font, fontSize, layout, radius, space, styles } from "./theme";
import {
  occurrenceDecorations,
  sameFolds,
  type EditorViewState,
  type FoldRange,
} from "./editorView";
import {
  applyPinnedOrder,
  bulkCloseTargets,
  diffActivatedPanel,
  findGroupForPanel,
  movePanelInGroup,
  replacePanelInLayout,
  selectPanelInLayout,
  serializeDockLayout,
  splitPanelInLayout,
  syncEditorLayout,
  type BulkCloseKind,
  type EditorSplitSide,
  type PersistedEditorLayout,
} from "./dockLayout";

export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "latin1";
export type LineEnding = "lf" | "crlf" | "cr";
type Snapshot = {
  path: string;
  text: string;
  revision: number;
  dirty: boolean;
  conflict: boolean;
  exists: boolean;
  encoding: TextEncoding;
  bom: boolean;
  eol: LineEnding;
  readOnly: boolean;
  lossy: boolean;
};

/** Tabs with no daemon buffer behind them: virtual buffers and viewers. */
function notBuffer(path: string): boolean {
  return isVirtualBufferPath(path) || isViewerPath(path) || isBlockPath(path);
}

export function encodingLabel(encoding: string, bom: boolean): string {
  if (encoding === "utf-16le") return "UTF-16 LE";
  if (encoding === "utf-16be") return "UTF-16 BE";
  if (encoding === "latin1") return "Latin-1";
  return bom ? "UTF-8 BOM" : "UTF-8";
}

export function eolLabel(eol: string): string {
  if (eol === "crlf") return "CRLF";
  if (eol === "cr") return "CR";
  return "LF";
}

function parseSnapshot(raw: string): Snapshot {
  const value: unknown = JSON.parse(raw);
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const encoding = record.encoding;
  const eol = record.eol;
  return {
    path: typeof record.path === "string" ? record.path : "",
    text: typeof record.text === "string" ? record.text : "",
    revision: typeof record.revision === "number" ? record.revision : 0,
    dirty: record.dirty === true,
    conflict: record.conflict === true,
    exists: record.exists === true,
    encoding: encoding === "utf-16le" || encoding === "utf-16be" || encoding === "latin1" ? encoding : "utf-8",
    bom: record.bom === true,
    eol: eol === "crlf" || eol === "cr" ? eol : "lf",
    readOnly: record.read_only === true,
    lossy: record.lossy === true,
  };
}
export type FileBuffer = Snapshot & { value: string; stale?: boolean };
export type BufferRevision = { path: string; revision: number };
export type WorkspaceEditBufferUpdate = {
  path: string;
  old_path?: string | null;
  text: string;
  revision: number;
  dirty: boolean;
  conflict: boolean;
  exists: boolean;
  deleted: boolean;
  encoding?: TextEncoding;
  bom?: boolean;
  eol?: LineEnding;
  read_only?: boolean;
  lossy?: boolean;
};
type CloseAction = "save" | "discard" | "keep";
type LspPosition = { line: number; character: number };
type FormatEdit = { range?: { start?: LspPosition; end?: LspPosition }; newText: string };
const button = { paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base };
const iconBtn = { paddingHorizontal: space.cozy, paddingVertical: space.snug, borderRadius: radius.base };
const accent = { color: colors.primary, fontSize: fontSize.sm };
const muted = { color: colors.muted, fontSize: fontSize.sm };

export function isUntitledPath(path: string | null | undefined): boolean {
  return Boolean(path && /^untitled:[A-Za-z0-9_-]{1,64}$/.test(path));
}

export function bufferLabel(path: string): string {
  const numeric = /^untitled:(\d+)$/.exec(path);
  if (numeric) return `Untitled-${numeric[1]}`;
  if (isUntitledPath(path)) return `Untitled (${path.slice("untitled:".length)})`;
  return path;
}

export function tabLabel(path: string): string {
  if (isVirtualBufferPath(path)) return path;
  if (isViewerPath(path)) return tabLabel(viewerTarget(path));
  return isUntitledPath(path) ? bufferLabel(path) : path.split("/").pop() ?? path;
}

function dirty(file: FileBuffer) {
  if (notBuffer(file.path)) return false;
  if (isUntitledPath(file.path)) return file.dirty || file.value.length > 0;
  return file.dirty || file.value !== file.text;
}

export function createFileEditor(
  onError: (failure: unknown) => void,
  onSaved: (path: string) => void,
  onClosed?: (path: string) => void,
) {
  const files = signal<FileBuffer[]>([]);
  const selected = signal<string | null>(null);
  const pinned = signal<string[]>([]);
  const previewPath = signal<string | null>(null);
  const bookmarks = signal<Record<string, number[]>>({});
  const macro = signal<EditorCommand[]>([]);
  const recording = signal(false);
  const large = signal<LargeFile | null>(null);
  let playingMacro = false;
  const dockLayout = signal<DockAreaLayout | null>(null);
  const closing = signal<string | null>(null);
  const connected = signal(true);
  const languageContext = signal<LanguageContext>({ associations: {}, extensionLanguages: [], overrides: {} });
  const openerOverrides = signal<OpenerOverrides>({});
  /** Openers extensions contribute (contributes.openers), each showing a file in one of their blocks. */
  const extraOpeners = signal<Opener[]>([]);
  /** Opens a file with an extension's opener; set by the app. */
  let extensionOpenHandler: ((openerId: string, path: string) => void) | null = null;
  /** Viewer tabs (`view:<path>`): the opener each shows and its file's stat. */
  const viewers = signal<Record<string, { opener: string; stat: FileStat }>>({});
  /** Block tabs (`block:<kind>`, see src/blocks/registry.ts): their titles. */
  const blocks = signal<Record<string, BlockInfo>>({});
  const blockClosedHandlers: Array<(id: string) => void> = [];
  /** Tabs most recently selected first: closing a block tab goes back to the
   * tab you were on before it. */
  let recentTabs: string[] = [];
  /** The file (or viewer) tab used last: what "the active file" means while a block tab is in front. */
  const lastFile = signal<string | null>(null);
  effect(() => {
    const current = selected();
    if (current) recentTabs = [current, ...recentTabs.filter((item) => item !== current)].slice(0, 32);
    if (current && !isBlockPath(current) && untracked(lastFile) !== current) lastFile.set(current);
  });

  /** Shows the block `id` as a tab, selecting it unless `focus` is false. */
  /** The empty buffer record a block's tab holds. */
  function blockFile(id: string): FileBuffer {
    return {
      path: id,
      text: "",
      value: "",
      revision: 0,
      dirty: false,
      conflict: false,
      exists: true,
      encoding: "utf-8",
      bom: false,
      eol: "lf",
      readOnly: false,
      lossy: false,
    };
  }

  function openBlock(id: string, info: BlockInfo, focus = true) {
    const known = blocks()[id];
    if (!known || known.title !== info.title || known.icon !== info.icon || known.detail !== info.detail) {
      blocks.set({ ...blocks(), [id]: info });
    }
    if (!find(id)) store(blockFile(id));
    if (focus && selected() !== id) select(id);
  }

  /**
   * Shows `newId` in `oldId`'s place in the dock. `oldId` leaves the dock
   * without being closed, so a terminal, agent or package block keeps
   * running out of sight until something shows it again.
   */
  function swapIn(oldId: string, newId: string, info?: BlockInfo): boolean {
    if (oldId === newId || !find(oldId)) return false;
    if (info) blocks.set({ ...blocks(), [newId]: info });
    const replacement = find(newId) ?? blockFile(newId);
    const remaining = files().filter((file) => file.path !== newId);
    const pinnedSet = new Set(pinned());
    let layout = syncEditorLayout(dockLayout(), remaining.map((file) => file.path), oldId, pinnedSet);
    layout = replacePanelInLayout(layout, oldId, newId);
    if (isBlockPath(oldId) && blocks()[oldId]) {
      const next = { ...blocks() };
      delete next[oldId];
      blocks.set(next);
    }
    files.set(remaining.map((file) => (file.path === oldId ? replacement : file)));
    pinned.set(pinned().map((path) => (path === oldId ? newId : path)));
    selected.set(newId);
    dockLayout.set(selectPanelInLayout(layout, newId));
    return true;
  }

  /** Closes the block `id`'s tab, if it is open. */
  function closeBlock(id: string) {
    if (find(id)) remove(id);
  }
  const refs = new Map<string, EditorRef>();
  const timers = new Map<string, number>();
  const nav = createNavigationHistory();
  const cursors = signal<Record<string, { line: number; column: number }>>({});
  const selectionMap = signal<Record<string, EditorSelection[]>>({});
  const views = signal<Record<string, EditorViewState>>({});
  const viewDefaults = signal({ showWhitespaces: false, indentGuides: true, rulers: [] as number[] });

  function recordSelections(path: string, next: EditorSelection[]) {
    const prev = selectionMap()[path] ?? [];
    if (prev.length === next.length && prev.every((item, index) =>
      item.head.line === next[index]?.head.line
      && item.head.column === next[index]?.head.column
      && item.anchor.line === next[index]?.anchor.line
      && item.anchor.column === next[index]?.anchor.column
    )) return;
    selectionMap.set({ ...selectionMap(), [path]: next });
  }

  function selections(path: string) {
    return selectionMap()[path] ?? [];
  }

  function patchView(path: string, patch: Partial<EditorViewState>) {
    const current = views()[path] ?? { folds: [] };
    views.set({ ...views(), [path]: { ...current, ...patch } });
  }

  function showWhitespaces(path = selected()) {
    const defaults = viewDefaults();
    if (!path) return defaults.showWhitespaces;
    const override = views()[path]?.showWhitespaces;
    return typeof override === "boolean" ? override : defaults.showWhitespaces;
  }

  function indentGuides(path = selected()) {
    const defaults = viewDefaults();
    if (!path) return defaults.indentGuides;
    const override = views()[path]?.indentGuides;
    return typeof override === "boolean" ? override : defaults.indentGuides;
  }

  function activeLineHighlight(path = selected()) {
    if (!path) return true;
    const override = views()[path]?.activeLine;
    return typeof override === "boolean" ? override : true;
  }

  function rulersFor(path = selected()) {
    const defaults = viewDefaults();
    if (!path) return defaults.rulers;
    return views()[path]?.rulers ?? defaults.rulers;
  }

  function viewReadOnly(path = selected()) {
    return Boolean(path && views()[path]?.readOnly);
  }

  function foldCount(path = selected()) {
    return path ? views()[path]?.folds.length ?? 0 : 0;
  }

  function savedFolds(path: string): FoldRange[] {
    return views()[path]?.folds ?? [];
  }

  function rememberFolds(path: string, folds: FoldRange[]) {
    const current = views()[path]?.folds ?? [];
    if (sameFolds(current, folds)) return;
    patchView(path, { folds });
  }

  function toggleWhitespace(path = selected()) {
    if (!path) return;
    patchView(path, { showWhitespaces: !showWhitespaces(path) });
  }

  function toggleIndentGuides(path = selected()) {
    if (!path) return;
    patchView(path, { indentGuides: !indentGuides(path) });
  }

  function toggleActiveLine(path = selected()) {
    if (!path) return;
    patchView(path, { activeLine: !activeLineHighlight(path) });
  }

  function toggleRuler(path = selected()) {
    if (!path) return;
    const current = rulersFor(path);
    const next = current.includes(80) ? current.filter((column) => column !== 80) : [...current, 80];
    patchView(path, { rulers: next });
  }

  function toggleViewReadOnly(path = selected()) {
    if (!path) return;
    patchView(path, { readOnly: !viewReadOnly(path) });
  }

  function setViewDefaults(defaults: { showWhitespaces: boolean; indentGuides: boolean; rulers: number[] }) {
    viewDefaults.set(defaults);
  }

  function persistedViews() {
    const saved: Record<string, EditorViewState> = {};
    for (const [path, view] of Object.entries(views())) {
      const empty = view.folds.length === 0
        && view.showWhitespaces === undefined
        && view.indentGuides === undefined
        && view.activeLine === undefined
        && view.readOnly === undefined
        && !view.rulers?.length;
      if (!empty) saved[path] = view;
    }
    return Object.keys(saved).length ? saved : undefined;
  }

  function applyPersistedViews(saved: Record<string, EditorViewState> | undefined) {
    views.set(saved ?? {});
  }

  function recordCursor(path: string, line: number, column: number) {
    const prev = cursors()[path];
    if (!prev || prev.line !== line || prev.column !== column) {
      cursors.set({ ...cursors(), [path]: { line, column } });
    }
  }

  async function currentLocation(): Promise<NavLocation | null> {
    const path = selected();
    if (!path) return null;
    const sels = await refs.get(path)?.selections().catch(() => undefined);
    const head = sels?.slice(-1)[0]?.head;
    if (head) return { path, line: head.line + 1, column: head.column + 1 };
    const saved = cursors()[path] ?? { line: 1, column: 1 };
    return { path, line: saved.line, column: saved.column };
  }
  const operations = new Map<string, Promise<unknown>>();
  const wrapDefault = signal(false);
  const storageWrap = signal<boolean | null>(null);
  const wraps = signal<Record<string, boolean>>({});
  const markdownModes = signal<Record<string, MarkdownViewMode>>({});
  const savePathRequest = signal<{ path: string; closeAfter: boolean } | null>(null);
  const findOpen = signal(false);
  const replaceOpen = signal(false);
  const queryReplaceMode = signal(false);
  const findQuery = signal("");
  const replaceText = signal("");
  const findOptions = signal<FindOptions>(defaultFindOptions());
  const findResult = signal<EditorSearchResult>({ count: 0 });
  const currentMatchText = signal("");
  const replaceNotice = signal("");
  const findFocusSeq = signal(0);
  let searchOptionsCustomized = false;
  let wrapChanged = false;
  let formatOnSave = false;
  let autoSave = false;
  let trimTrailingWhitespace = false;
  let insertFinalNewline = false;
  const autoSaveTimers = new Map<string, number>();
  let closeQueue: string[] = [];
  const find = (path: string | null) => files().find((file) => file.path === path);
  const active = () => find(selected());
  const isPinned = (path: string | null) => Boolean(path && pinned().includes(path));
  let disposed = false;
  let refreshTimer: number | undefined;

  cleanup(() => {
    disposed = true;
    clearTimeout(refreshTimer);
    for (const delay of timers.values()) clearTimeout(delay);
  });

  void Storage.getItem("editor.softWrap").then((value) => {
    if (!disposed) {
      if (value === "true" || value === "false") storageWrap.set(value === "true");
      if (!wrapChanged) wrapDefault.set(value === "true");
    }
  }).catch(onError);

  function syncLayout(nextFiles = files(), nextSelected = selected(), nextPinned = pinned()) {
    const pinnedSet = new Set(nextPinned);
    dockLayout.set(syncEditorLayout(dockLayout(), nextFiles.map((file) => file.path), nextSelected, pinnedSet));
  }

  function applyDockLayout(next: DockAreaLayout) {
    const pinnedSet = new Set(pinned());
    const adjustedCenter = applyPinnedOrder(next.center, pinnedSet);
    const adjusted = adjustedCenter === next.center ? next : { ...next, center: adjustedCenter };
    const activated = diffActivatedPanel(dockLayout(), adjusted);
    dockLayout.set(adjusted);
    if (activated && find(activated) && activated !== selected()) {
      selected.set(activated);
    }
  }

  function wrap(path = selected()) {
    return path ? wraps()[path] ?? wrapDefault() : wrapDefault();
  }

  function markdownMode(path = selected()): MarkdownViewMode {
    return path ? markdownModes()[path] ?? "source" : "source";
  }

  function setMarkdownMode(mode: MarkdownViewMode, path = selected()) {
    if (!path || !isMarkdownFile(path)) return;
    markdownModes.set({ ...markdownModes(), [path]: mode });
  }

  function toggleMarkdownPreview(target: "preview" | "split" = "preview") {
    const path = selected();
    if (!path || !isMarkdownFile(path)) return;
    setMarkdownMode(markdownMode(path) === target ? "source" : target, path);
  }

  function applyDefaultWrap(enabled: boolean, resetTabs = false) {
    wrapChanged = true;
    wrapDefault.set(enabled);
    if (resetTabs) wraps.set({});
  }

  function toggleWrap() {
    const path = selected();
    if (!path) return Promise.resolve();
    wrapChanged = true;
    const enabled = !wrap(path);
    wraps.set({ ...wraps(), [path]: enabled });
    wrapDefault.set(enabled);
    storageWrap.set(enabled);
    return Storage.setItem("editor.softWrap", String(enabled));
  }

  function store(file: FileBuffer) {
    if (disposed) return;
    const current = files();
    const opened = current.some((old) => old.path === file.path);
    if (!opened) wraps.set({ ...wraps(), [file.path]: wrapDefault() });
    const nextFiles = opened
      ? current.map((old) => old.path === file.path ? file : old)
      : [...current, file];
    files.set(nextFiles);
    if (!opened) syncLayout(nextFiles, selected(), pinned());
  }

  function select(path: string, location?: FileLocation) {
    selected.set(path);
    const nextLayout = selectPanelInLayout(dockLayout(), path);
    if (nextLayout !== dockLayout()) dockLayout.set(nextLayout);
    if (location?.line === undefined) return;
    recordCursor(path, location.line, location.column ?? 1);
    const position = { line: location.line - 1, column: (location.column ?? 1) - 1 };
    setTimeout(() => {
      if (selected() !== path) return;
      refs.get(path)?.setSelections([{ anchor: position, head: position }]);
      refs.get(path)?.revealPosition(position, true);
    }, 30);
  }

  /** Opens `path` as a large file in place of the one open now. */
  async function openLarge(path: string) {
    await closeLarge();
    large.set(await openLargeFile(path, onError));
  }

  async function closeLarge() {
    const file = large();
    large.set(null);
    await file?.close();
  }

  function promotePreview(path: string | null) {
    if (path && previewPath() === path) previewPath.set(null);
  }

  /** The openers that can show `path`, the one `open` would use first. */
  function openersFor(path: string, resource?: Resource): Opener[] {
    return rankOpeners(resource ?? { path }, [...BUILT_IN_OPENERS, ...extraOpeners()], openerOverrides());
  }

  /** Opens `path` through the opener registry (src/blocks/openers.ts), or
   * with the opener `openerId` names ("Open With…"). */
  /** Shows `path` in a viewer tab with the opener `opener` names. */
  function openViewer(path: string, opener: string, stat: FileStat) {
    const tab = viewerPath(path);
    viewers.set({ ...viewers(), [tab]: { opener, stat } });
    if (!find(tab)) {
      store({
        path: tab,
        text: "",
        value: "",
        revision: 0,
        dirty: false,
        conflict: false,
        exists: true,
        encoding: "utf-8",
        bom: false,
        eol: "lf",
        readOnly: false,
        lossy: false,
      });
    }
    return tab;
  }

  /** Stats `path` on the daemon; null for a path it cannot stat (an
   * untitled buffer, an older daemon). */
  async function statOf(path: string): Promise<FileStat | null> {
    if (isUntitledPath(path) || notBuffer(path)) return null;
    try {
      return await fsStat(path);
    } catch (failure) {
      if (isDisconnectError(failure)) throw failure;
      const message = failure instanceof Error ? failure.message : String(failure);
      if (/no such file|not found|os error 2/i.test(message)) throw failure;
      return null;
    }
  }

  /** Opens `path` through the opener registry (src/blocks/openers.ts), or
   * with the opener `openerId` names ("Open With…"). */
  async function open(path: string, location?: FileLocation, recordHistory = true, preview = false, openerId?: string) {
    if (isViewerPath(path)) {
      const shown = viewers()[path];
      if (shown && find(path) && !openerId) {
        select(path);
        return;
      }
      return open(viewerTarget(path), location, recordHistory, preview, openerId ?? shown?.opener);
    }
    const origin = recordHistory ? await currentLocation() : null;
    const existing = openerId && openerId !== EDITOR_OPENER && openerId !== MARKDOWN_OPENER ? undefined : find(path);
    let targetPath = existing?.path;
    const pick = (resource: Resource) => {
      const ranked = openersFor(path, resource);
      return (openerId ? ranked.find((opener) => opener.id === openerId) : undefined) ?? ranked[0] ?? null;
    };
    let opener: Opener | null = null;
    if (!existing) {
      const stat = await statOf(path);
      if (stat?.kind === "directory") throw new Error(`${path} is a folder`);
      if (stat?.kind === "broken_link") {
        targetPath = openViewer(path, HEX_OPENER, stat);
      } else {
        opener = pick(stat ? resourceFromStat(path, stat) : { path });
        if (opener && VIEWER_OPENERS.includes(opener.id) && stat) targetPath = openViewer(path, opener.id, stat);
      }
    }
    if (opener?.id === LARGE_OPENER) {
      await openLarge(path);
      return;
    }
    if (opener && isExtensionOpener(opener.id) && extensionOpenHandler) {
      extensionOpenHandler(opener.id, path);
      return;
    }
    if (!targetPath) {
      let openedText: string;
      try {
        openedText = await WorkspaceHost.bufferOpen(path);
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        const learned = resourceFromOpenError(path, message);
        opener = learned ? pick(learned) : null;
        if (opener?.id === LARGE_OPENER) {
          await openLarge(path);
          return;
        }
        throw failure;
      }
      const snapshot = parseSnapshot(openedText);
      if (!find(snapshot.path)) store({ ...snapshot, value: snapshot.text });
      targetPath = snapshot.path;
    }
    if (opener?.id === MARKDOWN_OPENER || (existing && openerId === MARKDOWN_OPENER)) setMarkdownMode("preview", targetPath);
    else if (openerId === EDITOR_OPENER && !isViewerPath(targetPath)) setMarkdownMode("source", targetPath);
    if (recordHistory && origin && (origin.path !== targetPath || location?.line !== undefined)) {
      const destLine = location?.line ?? cursors()[targetPath]?.line ?? 1;
      const destCol = location?.column ?? cursors()[targetPath]?.column ?? 1;
      nav.push(origin, { path: targetPath, line: destLine, column: destCol });
    }
    if (preview) {
      const previous = previewPath();
      if (previous && previous !== targetPath) {
        const previousFile = find(previous);
        if (previousFile && !dirty(previousFile) && !pinned().includes(previous)) remove(previous);
      }
      previewPath.set(targetPath);
    } else {
      promotePreview(targetPath);
    }
    select(targetPath, location);
  }

  async function goHistory(direction: "back" | "forward") {
    const current = await currentLocation();
    const target = direction === "back" ? nav.stepBack(current) : nav.stepForward(current);
    if (!target) return;
    await open(target.path, target, false);
    refs.get(target.path)?.focus();
    setTimeout(() => {
      if (selected() === target.path) refs.get(target.path)?.focus();
    }, 35);
  }

  async function newUntitled() {
    const used = new Set(files().map((file) => file.path));
    if (connected()) {
      try {
        const response: { paths: string[] } = JSON.parse(await WorkspaceHost.bufferDrafts());
        for (const item of response.paths) {
          if (isUntitledPath(item)) used.add(item);
        }
      } catch {
        // Offline or unreachable drafts falls back to currently open untitled tabs.
      }
    }
    let next = 1;
    while (used.has(`untitled:${next}`)) next++;
    await open(`untitled:${next}`);
  }

  function enqueue<T>(path: string, work: () => Promise<T>): Promise<T> {
    const previous = operations.get(path) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(work);
    operations.set(path, operation);
    const remove = () => { if (operations.get(path) === operation) operations.delete(path); };
    void operation.then(remove, remove);
    return operation;
  }

  function merge(snapshot: Snapshot, lastValue: string, preserveLocal: boolean) {
    const file = find(snapshot.path);
    if (!file) return;
    store({ ...snapshot, value: preserveLocal && file.value !== lastValue ? file.value : snapshot.text });
  }

  async function refresh(file: FileBuffer, action: "check" | "reload" | "keep") {
    return parseSnapshot(await WorkspaceHost.bufferRefresh(file.path, action, action === "check" ? null : file.revision));
  }

  async function flush(path: string) {
    let file = find(path);
    while (file && file.text !== file.value) {
      if (file.stale) throw new Error("Resolve the newer daemon version before saving");
      const sent = file.value;
      try {
        const snapshot = parseSnapshot(await WorkspaceHost.bufferEdit(path, file.revision, sent));
        merge(snapshot, sent, true);
      } catch (failure) {
        if (String(failure).includes("buffer revision changed")) {
          const latest = await refresh(file, "check");
          const now = find(path);
          if (now) store({ ...latest, value: now.value, stale: true });
          return;
        }
        throw failure;
      }
      file = find(path);
    }
  }

  function policyText(value: string): string {
    let next = value;
    if (trimTrailingWhitespace) {
      next = next.split("\n").map((line) => line.replace(/[ \t]+$/g, "")).join("\n");
    }
    if (insertFinalNewline && next.length > 0 && !next.endsWith("\n")) next += "\n";
    return next;
  }

  function scheduleAutoSave(path: string) {
    clearTimeout(autoSaveTimers.get(path));
    autoSaveTimers.delete(path);
    if (!autoSave || isUntitledPath(path)) return;
    autoSaveTimers.set(path, setTimeout(() => {
      autoSaveTimers.delete(path);
      if (disposed) return;
      const file = find(path);
      if (!file || !dirty(file) || file.conflict || file.stale || file.readOnly) return;
      void save(path).catch(onError);
    }, 1000));
  }

  function edit(path: string, value: string) {
    const file = find(path);
    if (!file || file.readOnly || file.value === value) return;
    if (previewPath() === path) previewPath.set(null);
    store({ ...file, value });
    clearTimeout(timers.get(path));
    if (!file.stale) timers.set(path, setTimeout(() => {
      timers.delete(path);
      void enqueue(path, () => flush(path)).catch(onError);
    }, 150));
    scheduleAutoSave(path);
  }

  function applyFormattingEdits(source: string, edits: FormatEdit[]) {
    const starts = [0];
    for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) {
      starts.push(index + 1);
    }
    function offset(position?: LspPosition) {
      if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character)) {
        throw new Error(t("lsp.invalidFormatEdit"));
      }
      const { line, character } = position;
      const start = starts[line];
      const end = line + 1 < starts.length ? starts[line + 1]! - 1 : source.length;
      if (start === undefined || character < 0 || character > end - start) {
        throw new Error(t("lsp.invalidFormatEdit"));
      }
      const at = start + character;
      const before = source.charCodeAt(at - 1);
      const after = source.charCodeAt(at);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
        throw new Error(t("lsp.invalidFormatEdit"));
      }
      return at;
    }
    const sorted = edits
      .map((entry) => {
        const start = entry?.range?.start;
        const end = entry?.range?.end;
        if (!start || !end || typeof entry.newText !== "string") throw new Error(t("lsp.invalidFormatEdit"));
        return {
          start: offset(start),
          end: offset(end),
          text: entry.newText.replace(/\r\n?/g, "\n"),
          range: {
            start: { line: start.line, column: start.character },
            end: { line: end.line, column: end.character },
          },
        };
      })
      .sort((a, b) => a.start - b.start);
    const groups: typeof sorted = [];
    for (const entry of sorted) {
      const previous = groups[groups.length - 1];
      if (entry.end < entry.start || (previous && entry.start < previous.end)) {
        throw new Error(t("lsp.invalidFormatEdit"));
      }
      // LSP allows inserts at the same position in array order, with an
      // optional replacement last. nsh expects one edit per start.
      if (previous && previous.start === entry.start) {
        previous.text += entry.text;
        previous.end = entry.end;
        previous.range.end = entry.range.end;
      } else {
        groups.push(entry);
      }
    }
    const chunks: string[] = [];
    const editorEdits: EditorEdit[] = [];
    let cursor = 0;
    for (const { start, end, range, text } of groups) {
      chunks.push(source.slice(cursor, start), text);
      editorEdits.push({ range, text });
      cursor = end;
    }
    chunks.push(source.slice(cursor));
    return { value: chunks.join(""), editorEdits };
  }

  async function requestFormatting(file: Snapshot, optional: boolean) {
    const id = language(file.path, languageContext());
    if (!id) {
      if (optional) return;
      throw new Error(t("lsp.noFormatter"));
    }
    try {
      const response: { revision: number; servers: Array<{ result: unknown; error: string | null }> } = JSON.parse(
        await WorkspaceHost.lspRequest(file.path, id, file.revision, "formatting", null, null),
      );
      if (response.revision !== file.revision) throw new Error(t("lsp.formatChanged"));
      const formatter = response.servers.find((server) => Array.isArray(server.result));
      if (formatter) return applyFormattingEdits(file.text, formatter.result as FormatEdit[]);
      const issue = response.servers.find((server) => server.error)?.error;
      if (issue) throw new Error(issue);
      if (!optional && !response.servers.length) throw new Error(t("lsp.noFormatter"));
    } catch (failure) {
      if (!optional || isDisconnectError(failure)) throw failure;
      onError(failure);
    }
  }

  async function formatNow(path: string, optional: boolean) {
    const file = find(path);
    if (!file || isUntitledPath(path)) return;
    if (file.readOnly || viewReadOnly(path)) {
      if (optional) return;
      throw new Error(t("lsp.formatReadOnly"));
    }
    if (file.stale || file.value !== file.text) {
      if (optional) return;
      throw new Error(t("lsp.formatConflict"));
    }
    const changes = await requestFormatting(file, optional);
    const current = find(path);
    if (!current || current.stale || current.readOnly || viewReadOnly(path)
      || current.revision !== file.revision || current.value !== file.value) {
      throw new Error(t("lsp.formatChanged"));
    }
    if (changes) await commitEditorEdits(path, changes.value, changes.editorEdits);
  }

  async function commitEditorEdits(path: string, value: string, editorEdits: EditorEdit[]) {
    if (value === find(path)?.value) return;
    refs.get(path)?.edit(editorEdits);
    edit(path, value);
    clearTimeout(timers.get(path));
    timers.delete(path);
    await flush(path);
  }

  function applyDocumentEdit(file: Snapshot, value: string, editorEdit: EditorEdit) {
    return enqueue(file.path, async () => {
      const current = active();
      if (!connected() || large() || current?.path !== file.path || current.stale
        || current.revision !== file.revision || current.value !== file.text) {
        throw new Error(t("lsp.staleCodeAction"));
      }
      if (current.readOnly || viewReadOnly(file.path)) throw new Error(t("lsp.formatReadOnly"));
      await commitEditorEdits(file.path, value, [editorEdit]);
    });
  }

  function runCommand(command: EditorCommand, path = selected()) {
    if (!path) return;
    refs.get(path)?.run(command);
    if (recording() && !playingMacro) macro.set(pushMacro(macro(), command));
  }

  function caretLine(path: string): number {
    const cursor = cursors()[path];
    if (cursor) return Math.max(0, cursor.line - 1);
    const head = selections(path).slice(-1)[0]?.head;
    return head?.line ?? 0;
  }

  function toggleBookmarkAtCaret(path = selected()) {
    if (!path) return;
    const current = bookmarks();
    bookmarks.set({ ...current, [path]: toggleBookmark(current[path] ?? [], caretLine(path)) });
  }

  function jumpBookmark(direction: 1 | -1, path = selected()) {
    if (!path) return;
    const target = direction > 0
      ? nextBookmark(bookmarks()[path] ?? [], caretLine(path))
      : previousBookmark(bookmarks()[path] ?? [], caretLine(path));
    if (target === null) return;
    refs.get(path)?.goToLine(target);
  }

  function startMacro() {
    macro.set([]);
    recording.set(true);
  }

  function stopMacro() {
    recording.set(false);
  }

  function playMacro(path = selected()) {
    if (!path || recording()) return;
    const ref = refs.get(path);
    playingMacro = true;
    try {
      for (const command of macro()) ref?.run(command);
    } finally {
      playingMacro = false;
    }
  }

  function persistedExtras(): PersistedEditorExtras | undefined {
    return sanitizeEditorExtras({
      bookmarks: bookmarks(),
      macro: macro(),
    });
  }

  function applyPersistedExtras(saved?: PersistedEditorExtras) {
    const clean = sanitizeEditorExtras(saved);
    bookmarks.set(clean?.bookmarks ?? {});
    macro.set(clean?.macro ?? []);
    recording.set(false);
  }

  function format(path = selected()) {
    if (path && notBuffer(path)) return Promise.resolve();
    return path ? enqueue(path, async () => {
      await flush(path);
      await formatNow(path, false);
    }) : Promise.resolve();
  }

  async function saveNow(path: string) {
    if (notBuffer(path)) return;
    clearTimeout(timers.get(path));
    timers.delete(path);
    clearTimeout(autoSaveTimers.get(path));
    autoSaveTimers.delete(path);
    const currentValue = find(path);
    if (currentValue && !currentValue.readOnly) {
      const next = policyText(currentValue.value);
      if (next !== currentValue.value) store({ ...currentValue, value: next });
    }
    await flush(path);
    const file = find(path);
    if (!file) return;
    if (isUntitledPath(path)) {
      savePathRequest.set({ path, closeAfter: closing() === path });
      return;
    }
    if (file.stale) throw new Error("Resolve the newer daemon version before saving");
    if (file.readOnly) throw new Error("file is read-only");
    if (!dirty(file)) return;
    if (formatOnSave) await formatNow(path, true);
    const current = find(path);
    if (!current || current.stale || !dirty(current)) return;
    try {
      const snapshot = parseSnapshot(await WorkspaceHost.bufferSave(path, current.revision));
      merge(snapshot, current.value, true);
      onSaved(path);
    } catch (failure) {
      const latest = await refresh(current, "check");
      const updated = find(path);
      if (updated) store({ ...latest, value: updated.value, stale: latest.revision !== current.revision });
      throw failure;
    }
  }

  function save(path?: string) {
    const file = large();
    if (file && (path === undefined || path === file.path)) return file.save();
    const target = path ?? selected();
    return target ? enqueue(target, () => saveNow(target)) : Promise.resolve();
  }

  async function synchronize(path: string) {
    await enqueue(path, () => flush(path));
    const file = find(path);
    return file && !file.stale && file.text === file.value ? file : undefined;
  }

  async function saveAll() {
    for (const file of files()) {
      if (!isUntitledPath(file.path) && dirty(file)) await save(file.path);
    }
    const untitled = files().find((file) => isUntitledPath(file.path) && dirty(file));
    if (untitled) savePathRequest.set({ path: untitled.path, closeAfter: false });
  }

  function replaceBufferPath(oldPath: string, nextFile: FileBuffer, selectReplaced = true) {
    clearTimeout(timers.get(oldPath));
    timers.delete(oldPath);
    refs.delete(oldPath);
    const current = files();
    const updated = current.map((entry) => (entry.path === oldPath ? nextFile : entry));
    files.set(updated);
    const nextPinned = pinned().map((item) => (item === oldPath ? nextFile.path : item));
    pinned.set(nextPinned);
    const replaced = replacePanelInLayout(dockLayout(), oldPath, nextFile.path);
    if (replaced) dockLayout.set(replaced);
    else syncLayout(updated, selectReplaced ? nextFile.path : selected(), nextPinned);
    if (selectReplaced) selected.set(nextFile.path);
  }

  async function saveAs(path: string, sourcePath = selected(), closeAfter = false) {
    const source = find(sourcePath);
    if (!source) return;
    if (isUntitledPath(path)) throw new Error("Choose a workspace file path");
    await flush(source.path);
    const syncedSource = find(source.path);
    if (!syncedSource) return;
    const target = parseSnapshot(await WorkspaceHost.bufferOpen(path));
    if (target.exists || target.text.length || find(target.path)) throw new Error("Save As requires a new file path");
    let draft = parseSnapshot(await WorkspaceHost.bufferEdit(target.path, target.revision, syncedSource.value));
    if (formatOnSave) {
      const changes = await requestFormatting(draft, true);
      if (changes && changes.value !== draft.text) {
        draft = parseSnapshot(await WorkspaceHost.bufferEdit(draft.path, draft.revision, changes.value));
      }
    }
    const withEncoding = parseSnapshot(await WorkspaceHost.bufferSetFormat(
      draft.path,
      draft.revision,
      syncedSource.encoding,
      syncedSource.bom,
      syncedSource.eol,
    ));
    const saved = parseSnapshot(await WorkspaceHost.bufferSave(withEncoding.path, withEncoding.revision));
    if (isUntitledPath(syncedSource.path)) {
      if (syncedSource.dirty || syncedSource.text.length > 0) {
        await WorkspaceHost.bufferRefresh(syncedSource.path, "reload", syncedSource.revision);
      }
      if (closeAfter) {
        remove(syncedSource.path);
      } else {
        replaceBufferPath(syncedSource.path, { ...saved, value: saved.text });
      }
    } else {
      store({ ...saved, value: saved.text });
      select(saved.path);
    }
    onSaved(saved.path);
  }

  function nextQueuedClose() {
    closeQueue = closeQueue.filter((queued) => {
      const file = find(queued);
      return Boolean(file && dirty(file));
    });
    closing.set(closeQueue.shift() ?? null);
  }

  function cancelClose() {
    closeQueue = [];
    closing.set(null);
  }

  function close(path: string) {
    const file = find(path);
    if (!file) return;
    if (dirty(file)) {
      closeQueue = [];
      closing.set(path);
    } else {
      remove(path);
    }
  }

  function closeBulk(kind: BulkCloseKind, targetPath = selected()) {
    const candidates = bulkCloseTargets(
      dockLayout(),
      files().map((file) => file.path),
      new Set(pinned()),
      kind,
      targetPath,
      (path) => {
        const file = find(path);
        return Boolean(file && dirty(file));
      },
    );
    const dirtyTargets: string[] = [];
    for (const path of candidates) {
      const file = find(path);
      if (!file) continue;
      if (dirty(file)) dirtyTargets.push(path);
      else remove(path);
    }
    if (dirtyTargets.length) {
      closeQueue = dirtyTargets.slice(1);
      closing.set(dirtyTargets[0]);
    }
  }

  function togglePin(path = selected()) {
    if (!path || !find(path)) return;
    promotePreview(path);
    const current = pinned();
    const next = current.includes(path)
      ? current.filter((item) => item !== path)
      : [...current, path];
    pinned.set(next);
    syncLayout(files(), selected(), next);
  }

  function moveTab(delta: -1 | 1, path = selected()) {
    if (!path) return;
    const next = movePanelInGroup(dockLayout(), path, delta, new Set(pinned()));
    if (next && next !== dockLayout()) dockLayout.set(next);
  }

  function canSplit(path = selected()) {
    const layout = dockLayout();
    if (!path || !layout) return false;
    const group = findGroupForPanel(layout.center, path);
    return Boolean(group && group.panels.length >= 2);
  }

  function split(side: EditorSplitSide, path = selected()) {
    if (!path) return;
    promotePreview(path);
    const next = splitPanelInLayout(dockLayout(), path, side);
    if (next && next !== dockLayout()) {
      dockLayout.set(next);
      selected.set(path);
    }
  }

  function restoreLayout(savedLayout?: PersistedEditorLayout, savedPinned?: string[], activeFile?: string | null) {
    const openSet = new Set(files().map((file) => file.path));
    const nextPinned = (savedPinned ?? []).filter((path) => openSet.has(path));
    pinned.set(nextPinned);
    const base: DockAreaLayout | null = savedLayout ? { center: savedLayout.center } : null;
    const reconciled = syncEditorLayout(base, files().map((file) => file.path), activeFile ?? selected(), new Set(nextPinned));
    dockLayout.set(reconciled);
    if (activeFile && openSet.has(activeFile)) selected.set(activeFile);
  }

  function remove(path: string) {
    if (isBlockPath(path) && blocks()[path]) {
      const next = { ...blocks() };
      delete next[path];
      blocks.set(next);
      void Promise.resolve().then(() => { for (const handler of blockClosedHandlers) handler(path); });
    }
    if (isViewerPath(path) && viewers()[path]) {
      const next = { ...viewers() };
      delete next[path];
      viewers.set(next);
    }
    clearTimeout(timers.get(path));
    timers.delete(path);
    const current = files();
    const index = current.findIndex((file) => file.path === path);
    const remaining = current.filter((file) => file.path !== path);
    const nextPinned = pinned().filter((item) => item !== path);
    const groupBefore = dockLayout() ? findGroupForPanel(dockLayout()!.center, path)?.panels : undefined;
    let nextSelected = selected();
    if (nextSelected === path) {
      const siblingIndex = groupBefore ? groupBefore.indexOf(path) : -1;
      const groupRemaining = groupBefore?.filter((item) => item !== path) ?? [];
      nextSelected = groupRemaining.length
        ? groupRemaining[Math.min(siblingIndex, groupRemaining.length - 1)]
        : remaining[Math.min(index, remaining.length - 1)]?.path ?? null;
      if (isBlockPath(path)) {
        const pool = new Set(groupRemaining.length ? groupRemaining : remaining.map((file) => file.path));
        const back = recentTabs.find((item) => item !== path && pool.has(item));
        if (back) nextSelected = back;
      }
    }
    pinned.set(nextPinned);
    if (previewPath() === path) previewPath.set(null);
    files.set(remaining);
    if (selected() !== nextSelected) selected.set(nextSelected);
    syncLayout(remaining, nextSelected, nextPinned);
    refs.delete(path);
    if (closing() === path) nextQueuedClose();
    onClosed?.(path);
  }

  function closeDraft(action: CloseAction) {
    const path = closing();
    if (!path) return Promise.resolve();
    return enqueue(path, async () => {
      const file = find(path);
      if (!file) return;
      if (action === "save" && isUntitledPath(path)) {
        await flush(path);
        savePathRequest.set({ path, closeAfter: true });
        return;
      }
      if (action === "save") await saveNow(path);
      const current = find(path);
      if (action === "save" && current && dirty(current)) throw new Error("The file changed while saving. Save again to close it.");
      if (action === "discard") await refresh(file, "reload");
      if (action === "keep") await flush(path);
      if (action !== "discard" && find(path)?.stale) throw new Error("Resolve the newer daemon version before closing");
      remove(path);
    });
  }

  function resolve(action: "reload" | "keep") {
    const path = selected();
    if (!path) return Promise.resolve();
    return enqueue(path, async () => {
      const file = find(path);
      if (!file) return;
      if (file.stale) {
        const latest = await refresh(file, "check");
        if (latest.revision !== file.revision) {
          store({ ...latest, value: file.value, stale: true });
          throw new Error("The daemon buffer changed again. Review the new revision before continuing.");
        }
        store({ ...latest, value: action === "keep" ? file.value : latest.text });
        if (action === "keep") await flush(path);
      } else {
        const latest = await refresh(file, action);
        const current = find(path);
        if (current) store({ ...latest, value: action === "keep" ? current.value : latest.text });
        if (action === "keep") await flush(path);
      }
    });
  }

  async function checkActive() {
    if (!connected()) return;
    const file = active();
    if (!file || notBuffer(file.path) || file.stale || operations.has(file.path) || timers.has(file.path)) return;
    await enqueue(file.path, async () => {
      if (!connected()) return;
      const next = await refresh(file, "check");
      const current = find(file.path);
      if (!current || (next.revision === file.revision && next.dirty === file.dirty && next.conflict === file.conflict && next.exists === file.exists)) return;
      if (current.value !== file.text) {
        store({ ...next, value: current.value, stale: next.revision !== file.revision });
      } else {
        merge(next, file.value, false);
      }
    });
  }

  function poll() {
    if (disposed) return;
    refreshTimer = setTimeout(async () => {
      try { await checkActive(); }
      catch (failure) { if (!disposed) onError(failure); }
      finally { poll(); }
    }, 1200);
  }
  poll();

  async function reconnectSync() {
    for (const file of [...files()]) {
      if (notBuffer(file.path)) continue;
      clearTimeout(timers.get(file.path));
      timers.delete(file.path);
      await enqueue(file.path, async () => {
        const latest = find(file.path);
        if (!latest) return;
        const snapshot = parseSnapshot(await WorkspaceHost.bufferOpen(latest.path));
        if (!dirty(latest)) {
          store({ ...snapshot, value: snapshot.text });
        } else if (snapshot.text === latest.value) {
          store({ ...snapshot, value: latest.value, stale: false });
        } else if (!snapshot.dirty && snapshot.text === latest.text) {
          const edited = parseSnapshot(await WorkspaceHost.bufferEdit(latest.path, snapshot.revision, latest.value));
          store({ ...edited, value: latest.value, stale: false });
        } else {
          store({ ...snapshot, value: latest.value, stale: true });
        }
      });
    }
  }

  async function syncExternal(paths: string[]) {
    for (const path of paths) {
      if (notBuffer(path) || !find(path)) continue;
      await enqueue(path, async () => {
        const current = find(path);
        if (!current) return;
        const next = await refresh(current, "check");
        const latest = find(path);
        if (!latest) return;
        if (!dirty(latest)) {
          if (!next.exists) remove(path);
          else merge(next, latest.value, false);
        } else if (next.revision !== latest.revision || next.conflict !== latest.conflict || next.exists !== latest.exists) {
          store({ ...next, value: latest.value, stale: next.revision !== latest.revision });
        }
      });
    }
  }

  async function prepareWorkspaceSwitch() {
    for (const file of [...files()]) {
      if (notBuffer(file.path)) continue;
      const synchronized = await synchronize(file.path);
      if (!synchronized) throw new Error("Resolve conflicting edits before switching workspaces");
    }
  }

  function moveTree(from: string, to: string) {
    const pairs = files()
      .map((file) => ({ path: file.path, next: remapMovedPath(file.path, from, to) }))
      .filter((item): item is { path: string; next: string } => Boolean(item.next));
    if (!pairs.length) return;
    const nextOf = new Map(pairs.map((item) => [item.path, item.next]));
    files.set(files().map((file) => {
      const next = nextOf.get(file.path);
      return next ? { ...file, path: next } : file;
    }));
    pinned.set(pinned().map((item) => nextOf.get(item) ?? item));
    const mappedSelected = selected() ? nextOf.get(selected()!) ?? selected() : null;
    if (mappedSelected !== selected()) selected.set(mappedSelected);
    const mappedPreview = previewPath() ? nextOf.get(previewPath()!) ?? previewPath() : null;
    if (mappedPreview !== previewPath()) previewPath.set(mappedPreview);
    let layout = dockLayout();
    for (const item of pairs) layout = replacePanelInLayout(layout, item.path, item.next);
    if (layout !== dockLayout()) dockLayout.set(layout);
    function moveMap<T>(source: Map<string, T>) {
      for (const item of pairs) {
        const value = source.get(item.path);
        if (value === undefined) continue;
        source.delete(item.path);
        source.set(item.next, value);
      }
    }
    moveMap(refs);
    moveMap(timers);
    moveMap(operations);
    function moveRecord<T>(current: Record<string, T>): Record<string, T> {
      const next: Record<string, T> = {};
      for (const [key, value] of Object.entries(current)) next[nextOf.get(key) ?? key] = value;
      return next;
    }
    cursors.set(moveRecord(cursors()));
    selectionMap.set(moveRecord(selectionMap()));
    views.set(moveRecord(views()));
    bookmarks.set(moveRecord(bookmarks()));
  }

  function clearWorkspace() {
    const closed = files().map((file) => file.path);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    refs.clear();
    closeQueue = [];
    files.set([]);
    selected.set(null);
    pinned.set([]);
    previewPath.set(null);
    dockLayout.set(null);
    closing.set(null);
    savePathRequest.set(null);
    findOpen.set(false);
    replaceOpen.set(false);
    queryReplaceMode.set(false);
    findQuery.set("");
    replaceText.set("");
    findOptions.set(defaultFindOptions());
    findResult.set({ count: 0 });
    currentMatchText.set("");
    replaceNotice.set("");
    searchOptionsCustomized = false;
    wraps.set({});
    markdownModes.set({});
    cursors.set({});
    nav.clear();
    applyPersistedExtras(undefined);
    void closeLarge();
    for (const path of closed) onClosed?.(path);
  }

  function applyPersistedSearchOptions(saved?: PersistedSearchOptions) {
    if (saved) {
      searchOptionsCustomized = true;
      findOptions.set({ ...defaultFindOptions(saved), inSelection: findOptions().inSelection });
    } else {
      searchOptionsCustomized = false;
      findOptions.set({ ...defaultFindOptions(), inSelection: findOptions().inSelection });
    }
  }

  function persistedSearchOptions(): PersistedSearchOptions | undefined {
    const opts = findOptions();
    if (!searchOptionsCustomized && !opts.caseSensitive && !opts.wholeWord && !opts.regex) {
      return undefined;
    }
    return { caseSensitive: opts.caseSensitive, wholeWord: opts.wholeWord, regex: opts.regex };
  }

  async function refreshCurrentMatchText() {
    const path = selected();
    const ref = path ? refs.get(path) : undefined;
    if (!path || !ref || !findOpen()) {
      currentMatchText.set("");
      return;
    }
    try {
      currentMatchText.set(await ref.selectedText());
    } catch {
      currentMatchText.set("");
    }
  }

  async function openFind(mode: "find" | "replace" | "queryReplace" = "find") {
    const path = selected();
    if (!path) return;
    replaceNotice.set("");
    const ref = refs.get(path);
    if (ref) {
      try {
        const picked = await ref.selectedText();
        if (isSingleLineSelection(picked)) {
          findQuery.set(picked);
        }
      } catch {
        // Keep previous findQuery when selection read is unavailable.
      }
    }
    findOpen.set(true);
    if (mode === "replace" || mode === "queryReplace") replaceOpen.set(true);
    else if (mode === "find" && !replaceOpen()) replaceOpen.set(false);
    queryReplaceMode.set(mode === "queryReplace");
    findFocusSeq.set(findFocusSeq() + 1);
    if (mode === "queryReplace" && findQuery()) {
      setTimeout(() => {
        if (selected() === path && findOpen() && queryReplaceMode()) {
          if (findResult().current === null || findResult().current === undefined) {
            refs.get(path)?.run("findNext");
          }
          void refreshCurrentMatchText();
        }
      }, 25);
    } else {
      void refreshCurrentMatchText();
    }
  }

  function closeFind() {
    findOpen.set(false);
    queryReplaceMode.set(false);
    replaceNotice.set("");
    const path = selected();
    if (path) refs.get(path)?.focus();
  }

  function updateFindQuery(next: string) {
    replaceNotice.set("");
    findQuery.set(next);
    if (!next) {
      findResult.set({ count: 0 });
      currentMatchText.set("");
    }
  }

  function toggleFindOption(key: keyof FindOptions) {
    const current = findOptions();
    if (key !== "inSelection") searchOptionsCustomized = true;
    findOptions.set({ ...current, [key]: !current[key] });
    replaceNotice.set("");
  }

  function findNext() {
    const path = selected();
    if (!path || !findQuery()) return;
    replaceNotice.set("");
    refs.get(path)?.run("findNext");
    setTimeout(() => { void refreshCurrentMatchText(); }, 15);
  }

  function findPrevious() {
    const path = selected();
    if (!path || !findQuery()) return;
    replaceNotice.set("");
    refs.get(path)?.run("findPrevious");
    setTimeout(() => { void refreshCurrentMatchText(); }, 15);
  }

  async function replaceCurrent() {
    const path = selected();
    const ref = path ? refs.get(path) : undefined;
    if (!path || !ref || !findQuery() || findResult().error) return;
    replaceNotice.set("");
    if (findResult().current === null || findResult().current === undefined) {
      ref.run("findNext");
      await refreshCurrentMatchText();
      return;
    }
    ref.replace(replaceText());
    const nextValue = await ref.value();
    const currentFile = find(path);
    if (currentFile && nextValue !== currentFile.value) {
      edit(path, nextValue);
    }
    setTimeout(() => { void refreshCurrentMatchText(); }, 15);
  }

  function skipMatch() {
    findNext();
  }

  async function replaceAllMatches() {
    const path = selected();
    const ref = path ? refs.get(path) : undefined;
    if (!path || !ref || !findQuery() || findResult().error) return;
    const outcome = await ref.replaceAll(replaceText());
    const nextValue = await ref.value();
    const currentFile = find(path);
    if (currentFile && nextValue !== currentFile.value) {
      edit(path, nextValue);
    }
    replaceNotice.set(`Replaced ${outcome.count} ${outcome.count === 1 ? "match" : "matches"}`);
    if (queryReplaceMode()) queryReplaceMode.set(false);
    setTimeout(() => { void refreshCurrentMatchText(); }, 15);
  }

  function startQueryReplace() {
    if (!selected()) return;
    replaceOpen.set(true);
    queryReplaceMode.set(!queryReplaceMode());
    replaceNotice.set("");
    if (queryReplaceMode() && findQuery() && (findResult().current === null || findResult().current === undefined)) {
      findNext();
    } else {
      void refreshCurrentMatchText();
    }
  }

  async function knownRevisions(): Promise<BufferRevision[]> {
    const out: BufferRevision[] = [];
    for (const entry of [...files()]) {
      if (isUntitledPath(entry.path) || notBuffer(entry.path)) continue;
      const synced = await synchronize(entry.path);
      if (!synced) {
        throw new Error(`Resolve conflicting or unsynchronized changes in ${entry.path} before editing`);
      }
      out.push({ path: synced.path, revision: synced.revision });
    }
    return out;
  }

  function applyBufferUpdates(updates: WorkspaceEditBufferUpdate[]) {
    for (const update of updates) {
      const targetKey = update.old_path ?? update.path;
      clearTimeout(timers.get(targetKey));
      timers.delete(targetKey);
      if (update.deleted) {
        if (find(update.path)) remove(update.path);
        continue;
      }
      const previous = find(targetKey);
      const nextFile: FileBuffer = {
        path: update.path,
        text: update.text,
        value: update.text,
        revision: update.revision,
        dirty: update.dirty,
        conflict: update.conflict,
        exists: update.exists,
        stale: false,
        encoding: update.encoding === "utf-16le" || update.encoding === "utf-16be" || update.encoding === "latin1" || update.encoding === "utf-8"
          ? update.encoding
          : previous?.encoding ?? "utf-8",
        bom: typeof update.bom === "boolean" ? update.bom : previous?.bom ?? false,
        eol: update.eol === "crlf" || update.eol === "cr" ? update.eol : previous?.eol ?? "lf",
        readOnly: typeof update.read_only === "boolean" ? update.read_only : previous?.readOnly ?? false,
        lossy: typeof update.lossy === "boolean" ? update.lossy : previous?.lossy ?? false,
      };
      if (update.old_path && find(update.old_path)) {
        const keepSelected = selected() === update.old_path;
        replaceBufferPath(update.old_path, nextFile, keepSelected);
        continue;
      }
      if (find(update.path)) {
        store(nextFile);
      }
    }
  }

  async function reloadAs(encoding: TextEncoding, path = selected()) {
    if (!path || isUntitledPath(path) || notBuffer(path)) throw new Error("Open a file before changing its encoding");
    const file = find(path);
    if (!file) return;
    const snapshot = parseSnapshot(await WorkspaceHost.bufferReloadAs(path, file.revision, encoding));
    store({ ...snapshot, value: snapshot.text });
  }

  async function saveWithFormat(encoding: TextEncoding | null, bom: boolean | null, eol: LineEnding | null, path = selected()) {
    if (!path || notBuffer(path)) return;
    await flush(path);
    const file = find(path);
    if (!file) return;
    const snapshot = parseSnapshot(await WorkspaceHost.bufferSetFormat(path, file.revision, encoding, bom, eol));
    store({ ...snapshot, value: file.value });
    await save(path);
  }

  function showVirtual(title: string, text: string, focus = true) {
    const preferred = virtualBufferPath(title, []);
    const path = files().some((file) => file.path === preferred)
      ? preferred
      : virtualBufferPath(title, files().map((file) => file.path));
    store({
      path,
      text,
      value: text,
      revision: 0,
      dirty: false,
      conflict: false,
      exists: false,
      encoding: "utf-8",
      bom: false,
      eol: "lf",
      readOnly: true,
      lossy: false,
    });
    if (focus) select(path);
    return path;
  }

  return {
    active, files, selected, select, open, showVirtual, goBack: () => goHistory("back"), goForward: () => goHistory("forward"),
    nav, cursors, recordCursor, recordSelections, selections, newUntitled, edit, save, saveAll, saveAs, savePathRequest, close, closeBulk, format, runCommand,
    bookmarks, recording, macro, large, openLarge, closeLarge, toggleBookmarkAtCaret, jumpBookmark, startMacro, stopMacro, playMacro, persistedExtras, applyPersistedExtras,
    showWhitespaces, indentGuides, activeLineHighlight, rulersFor, viewReadOnly, foldCount, savedFolds, rememberFolds,
    toggleWhitespace, toggleIndentGuides, toggleActiveLine, toggleRuler, toggleViewReadOnly, setViewDefaults,
    persistedViews, applyPersistedViews,
    reloadAs, saveWithFormat,
    setFormatOnSave: (value: boolean) => { formatOnSave = value; },
    languageContext,
    setLanguageContext: (ctx: LanguageContext) => languageContext.set(ctx),
    setOpenerOverrides: (next: OpenerOverrides) => openerOverrides.set(next),
    setExtraOpeners: (next: Opener[]) => extraOpeners.set(next),
    onExtensionOpen: (handler: (openerId: string, path: string) => void) => { extensionOpenHandler = handler; },
    openersFor,
    viewerOf: (path: string) => viewers()[path] ?? null,
    openBlock,
    closeBlock,
    swapIn,
    blockInfo: (id: string) => blocks()[id] ?? null,
    openBlocks: () => Object.keys(blocks()),
    /** The file tab used last, while it is still open. */
    lastFile: () => {
      const path = lastFile();
      return path && files().some((file) => file.path === path) ? path : null;
    },
    onBlockClosed: (handler: (id: string) => void) => { blockClosedHandlers.push(handler); },
    languageHint: (path: string) => {
      const hint = editorLanguageHint(path, languageContext());
      const name = path.split("/").pop() ?? path;
      if (hint === name && (isUntitledPath(path) || notBuffer(path))) return "plaintext";
      return hint;
    },
    setSavePolicy: (policy: { autoSave: boolean; trimTrailingWhitespace: boolean; insertFinalNewline: boolean }) => {
      autoSave = policy.autoSave;
      trimTrailingWhitespace = policy.trimTrailingWhitespace;
      insertFinalNewline = policy.insertFinalNewline;
    },
    pinned, isPinned, togglePin, moveTab, canSplit, split, previewPath, isPreview: (path: string | null) => Boolean(path && previewPath() === path), moveTree,
    dockLayout, applyDockLayout, persistedLayout: () => serializeDockLayout(dockLayout()), restoreLayout,
    closeDraft, cancelClose, closing, resolve, refs, wrap, storageWrap, applyDefaultWrap, toggleWrap,
    markdownMode, setMarkdownMode, toggleMarkdownPreview,
    findOpen, replaceOpen, queryReplaceMode, findQuery, replaceText, findOptions, findResult, currentMatchText, replaceNotice, findFocusSeq,
    applyPersistedSearchOptions, persistedSearchOptions, openFind, closeFind, updateFindQuery, toggleFindOption,
    findNext, findPrevious, replaceCurrent, skipMatch, replaceAllMatches, startQueryReplace, refreshCurrentMatchText,
    synchronize, syncExternal, knownRevisions, applyDocumentEdit, applyBufferUpdates, prepareWorkspaceSwitch, clearWorkspace, connected, setConnected: (value: boolean) => connected.set(value), reconnectSync,
  };
}

export type FileEditorState = ReturnType<typeof createFileEditor>;

type ConflictCompareState = {
  path: string;
  oldLabel: string;
  newLabel: string;
  oldText: string;
  newText: string;
  layout: "split" | "unified";
};

export type EditorStatusInfo = {
  cursor: { line: number; column: number } | null;
  language: string | null;
  errorCount: number;
  warningCount: number;
  lspRunningCount: number;
  lspInstallingCount: number;
  lspInstallErrorCount: number;
  lspRestartingCount: number;
  lspErrorCount: number;
};

export function pathBreadcrumbSegments(path: string): Array<{ label: string; folderPath: string | null }> {
  if (isUntitledPath(path) || isVirtualBufferPath(path)) {
    return [{ label: isVirtualBufferPath(path) ? path : bufferLabel(path), folderPath: null }];
  }
  const parts = path.split("/").filter(Boolean);
  return parts.map((label, index) => ({
    label,
    folderPath: index < parts.length - 1 ? parts.slice(0, index + 1).join("/") : null,
  }));
}

export function FileEditor(props: {
  editor: FileEditorState;
  folder: string;
  fontSize?: () => number;
  onRevealFolder?: (folderPath: string) => void;
  onFocusChange?: (focused: boolean) => void;
  onToolsReady?: (actions: {
    toggleProblems: () => void;
    toggleServers: () => void;
    restartLanguageServers: () => Promise<void>;
    showSignatureHelp: () => Promise<void>;
    goToDefinition: () => Promise<void>;
    findReferences: () => Promise<void>;
    findImplementations: () => Promise<void>;
    documentSymbols: (path?: string) => Promise<SymbolPaletteItem[]>;
    workspaceSymbols: (query: string) => Promise<SymbolPaletteItem[]>;
    renameSymbol: () => Promise<void>;
    showCodeActions: () => Promise<void>;
    organizeImports: () => Promise<string | undefined>;
  }) => void;
  onWorkspaceFilesMutated?: (paths: string[]) => void;
  onOpenPalette?: (mode: "documentSymbols" | "workspaceSymbols") => void;
  onStatusChange?: (status: EditorStatusInfo) => void;
  clientWaitPaths?: () => readonly string[];
  extensionDecorations?: (path: string, value: string) => EditorDecoration[];
  liveBaseText?: (path: string) => string | null | undefined;
  mergeStages?: (path: string) => { base: string | null; current: string | null; incoming: string | null } | null;
  onError: (failure: unknown) => void;
  /** An archive member was copied into the workspace. */
  onExtracted?: (path: string) => void;
  languageToolsEnabled?: () => boolean;
  dashboardOpen?: () => boolean;
  /** Draws a block tab's content (settings, a diff, history...). */
  renderBlock?: (id: string) => JSX.Element;
  /** Pane cards (Comfortable) or edge to edge (Compact). */
  paneStyle?: () => PaneStyle;
  dashboard?: JSX.Element;
}) {
  const { editor } = props;
  const tools = createLanguageTools(editor, props.onError, {
    onWorkspaceFilesMutated: props.onWorkspaceFilesMutated,
    trusted: props.languageToolsEnabled,
  });
  props.onToolsReady?.({
    toggleProblems: () => tools.problems.set(!tools.problems()),
    toggleServers: () => { void tools.toggleServers(); },
    restartLanguageServers: () => tools.restartLanguageServers(),
    showSignatureHelp: () => tools.triggerSignatureHelp(),
    goToDefinition: () => tools.goToDefinitionAt(),
    findReferences: () => tools.findLocations("references"),
    findImplementations: () => tools.findLocations("implementation"),
    documentSymbols: (path?: string) => tools.documentSymbols(path),
    workspaceSymbols: (query: string) => tools.workspaceSymbols(query),
    renameSymbol: () => tools.startRename(),
    showCodeActions: () => tools.triggerCodeActions(),
    organizeImports: () => tools.organizeImports(),
  });
  const form = signal<"new" | "save-as" | null>(null);
  const formSource = signal<{ path: string | null; closeAfter: boolean }>({ path: null, closeAfter: false });
  const pathText = signal("");
  const drafts = signal<string[] | null>(null);
  const comparing = signal<ConflictCompareState | null>(null);
  const conflictIndex = signal(0);
  const findBarFocused = signal(false);
  let findInputRef: { focus(): void } | undefined;
  const editorFontSize = () => props.fontSize ? props.fontSize() : 13;
  const editorLineHeight = () => Math.round(editorFontSize() * 1.54);

  effect(() => {
    editor.selected();
    conflictIndex.set(0);
  });

  effect(() => {
    const seq = editor.findFocusSeq();
    if (seq > 0 && editor.findOpen()) {
      setTimeout(() => findInputRef?.focus(), 20);
    }
  });

  effect(() => {
    if (!editor.findOpen() || !findBarFocused()) return;
    return keymap.bind({
      escape: () => editor.closeFind(),
      f3: () => editor.findNext(),
      "shift+f3": () => editor.findPrevious(),
    }, { when: "always", overFocused: true });
  });

  effect(() => {
    const active = editor.active();
    const all = tools.allProblems();
    const servers = tools.serverStatuses();
    const installs = tools.installStatuses();
    let errorCount = 0;
    let warningCount = 0;
    for (const entry of all) {
      if (entry.item.severity === "error") errorCount++;
      else if (entry.item.severity === "warning") warningCount++;
    }
    const installFailures = new Set(installs.filter((status) => status.stage === "failed").map((status) => status.server));
    props.onStatusChange?.({
      cursor: active ? editor.cursors()[active.path] ?? { line: 1, column: 1 } : null,
      language: active ? languageLabel(active.path, editor.languageContext()) : null,
      errorCount,
      warningCount,
      lspRunningCount: servers.filter((srv) => srv.state === "running").length,
      lspInstallingCount: installs.filter((status) => status.stage !== "ready" && status.stage !== "failed").length,
      lspInstallErrorCount: installFailures.size,
      lspRestartingCount: servers.filter((srv) => srv.state === "restarting").length,
      lspErrorCount: servers.filter((srv) => srv.state === "error" && !installFailures.has(srv.name)).length,
    });
  });

  function perform(action: Promise<void>) { void action.catch(props.onError); }

  const activeMerge = () => {
    const file = editor.active();
    if (!file) return null;
    return props.mergeStages?.(file.path) ?? null;
  };

  function editorDecorations(path: string, value: string) {
    const items = [...logDecorations(path, value), ...(props.extensionDecorations?.(path, value) ?? [])];
    const stages = props.mergeStages?.(path);
    if (stages) {
      items.push(...conflictDecorations(parseMergeConflicts(value), conflictIndex(), {
        currentBg: "rgba(65, 111, 210, 0.12)",
        currentBar: colors.primary,
        incomingBg: colors.warningBg,
        incomingBar: colors.warning,
        baseBg: colors.accent,
        baseBar: colors.muted,
      }));
      return items;
    }
    const base = props.liveBaseText?.(path);
    if (typeof base === "string") {
      items.push(...computeLiveGutterDecorations(base, value, {
        added: colors.git.added,
        modified: colors.git.modified,
        deleted: colors.git.deleted,
      }));
    }
    items.push(...occurrenceDecorations(value, editor.selections(path)));
    items.push(...bookmarkDecorations(editor.bookmarks()[path] ?? [], colors.primary));
    return items;
  }

  function showForm(kind: "new" | "save-as", sourcePath = editor.selected(), closeAfter = false) {
    const file = sourcePath ? editor.files().find((entry) => entry.path === sourcePath) : editor.active();
    const initialPath = kind === "save-as" && file && !isUntitledPath(file.path)
      ? file.path
      : props.folder ? props.folder + "/" : "";
    pathText.set(initialPath);
    formSource.set({ path: file?.path ?? null, closeAfter });
    form.set(kind);
  }

  effect(() => {
    const request = editor.savePathRequest();
    if (!request) return;
    editor.savePathRequest.set(null);
    showForm("save-as", request.path, request.closeAfter);
  });

  effect(() => {
    const cmp = comparing();
    const current = editor.active();
    if (cmp && (!current || (current.path === cmp.path && !current.conflict && !current.stale))) {
      comparing.set(null);
    }
  });

  async function submitPath() {
    const path = pathText().trim();
    if (!path) return;
    if (form() === "new") {
      await editor.open(path);
    } else {
      const source = formSource();
      await editor.saveAs(path, source.path, source.closeAfter);
    }
    form.set(null);
  }

  async function toggleCompare() {
    const file = editor.active();
    if (!file || (!file.conflict && !file.stale)) return;
    if (comparing()?.path === file.path) {
      comparing.set(null);
      return;
    }
    if (file.stale) {
      comparing.set({
        path: file.path,
        oldLabel: "Daemon buffer",
        newLabel: "Local draft",
        oldText: file.text,
        newText: file.value,
        layout: "split",
      });
      return;
    }
    let diskText = "";
    try {
      diskText = await WorkspaceHost.read(file.path);
    } catch (failure) {
      const msg = String(failure);
      if (!msg.includes("No such file") && !msg.includes("not found")) throw failure;
    }
    comparing.set({
      path: file.path,
      oldLabel: "Disk",
      newLabel: "Draft",
      oldText: diskText,
      newText: file.value,
      layout: "split",
    });
  }

  async function showDrafts() {
    if (drafts() !== null) { drafts.set(null); return; }
    const response: { paths: string[] } = JSON.parse(await WorkspaceHost.bufferDrafts());
    drafts.set(response.paths);
  }

  const activeCompare = () => {
    const cmp = comparing();
    const active = editor.active();
    return cmp && active?.path === cmp.path && (active.conflict || active.stale) ? cmp : null;
  };

  function tabMenuItems(path: string): MenuItem[] {
    const canSplitTab = editor.canSplit(path);
    return [
      { label: editor.isPinned(path) ? "Unpin tab" : "Pin tab", onSelect: () => editor.togglePin(path) },
      { label: "Move tab left", onSelect: () => editor.moveTab(-1, path) },
      { label: "Move tab right", onSelect: () => editor.moveTab(1, path) },
      { type: "separator" },
      { label: "Split right", disabled: !canSplitTab, onSelect: () => editor.split("right", path) },
      { label: "Split down", disabled: !canSplitTab, onSelect: () => editor.split("bottom", path) },
      { type: "separator" },
      { label: "Close", onSelect: () => editor.close(path) },
      { label: "Close Others", onSelect: () => editor.closeBulk("others", path) },
      { label: "Close to the Right", onSelect: () => editor.closeBulk("right", path) },
      { label: "Close Saved", onSelect: () => editor.closeBulk("saved", path) },
      { label: "Close All", onSelect: () => editor.closeBulk("all", path) },
    ];
  }

  function openTabMenu(path: string, at?: Point) {
    void Menu.popup(tabMenuItems(path), at).catch(props.onError);
  }

  /** The tab row's More menu: the editor actions that have no button of their own. */
  /** "Open With…" from a viewer's bar: every opener for the file. */
  function openWithMenu(path: string, stat?: FileStat) {
    void Menu.popup(editor.openersFor(path, stat ? resourceFromStat(path, stat) : undefined).map((opener, index) => ({
      label: index === 0 ? t("menu.openWithDefault", { name: opener.label }) : opener.label,
      onSelect: () => perform(editor.open(path, undefined, true, false, opener.id)),
    }))).catch(props.onError);
  }

  function openMoreMenu(path: string) {
    if (editor.selected() !== path) editor.select(path);
    void Menu.popup([
      { label: t("menu.save"), onSelect: () => perform(editor.save()) },
      { label: t("menu.saveAs"), onSelect: () => showForm("save-as") },
      { type: "separator" },
      { label: t("menu.wordWrap"), checked: editor.wrap(), onSelect: () => perform(editor.toggleWrap()) },
      { label: t("menu.showWhitespace"), checked: editor.showWhitespaces(), onSelect: () => editor.toggleWhitespace() },
      { type: "separator" },
      { label: t("command.newUntitledFile"), onSelect: () => perform(editor.newUntitled()) },
      { label: t("menu.openByPath"), onSelect: () => showForm("new") },
      { label: t("menu.recoveredDrafts"), onSelect: () => perform(showDrafts()) },
      { type: "separator" },
      ...tabMenuItems(path),
    ]).catch(props.onError);
  }

  function openEditorMenu(path: string, position: { line: number; column: number }, at: Point) {
    void Menu.popup([
      { label: "Fold", onSelect: () => editor.runCommand("fold", path) },
      { label: "Unfold", onSelect: () => editor.runCommand("unfold", path) },
      { label: "Toggle Line Comment", onSelect: () => editor.runCommand("toggleComment", path) },
      { label: "Add Cursor Above", onSelect: () => editor.runCommand("addCaretAbove", path) },
      { label: "Add Cursor Below", onSelect: () => editor.runCommand("addCaretBelow", path) },
      { label: "Select Next Occurrence", onSelect: () => editor.runCommand("selectNextOccurrence", path) },
      { type: "separator" },
      { label: "Find in File...", onSelect: () => { void editor.openFind("find"); } },
      { label: "Replace in File...", onSelect: () => { void editor.openFind("replace"); } },
      { label: "Query Replace...", onSelect: () => { void editor.openFind("queryReplace"); } },
      { type: "separator" },
      { label: t("command.goToDefinition"), onSelect: () => { void tools.goToDefinitionAt(path, position); } },
      { label: "Find References", onSelect: () => { void tools.findLocations("references", path, position); } },
      { label: "Go to Implementation", onSelect: () => { void tools.findLocations("implementation", path, position); } },
      { type: "separator" },
      { label: "Rename Symbol...", onSelect: () => { void tools.startRename(path, position); } },
      { label: t("lsp.codeActionsMenu"), onSelect: () => { void tools.requestCodeActionsAt(path, position, { origin: at, size: { width: 1, height: 1 } }); } },
      { type: "separator" },
      { label: "Go to Symbol in Editor...", onSelect: () => props.onOpenPalette?.("documentSymbols") },
      { label: "Go to Symbol in Workspace...", onSelect: () => props.onOpenPalette?.("workspaceSymbols") },
      { type: "separator" },
      { label: "Back", disabled: !editor.nav.canGoBack(), onSelect: () => perform(editor.goBack()) },
      { label: "Forward", disabled: !editor.nav.canGoForward(), onSelect: () => perform(editor.goForward()) },
    ], at).catch(props.onError);
  }

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <If when={!editor.files().length}>
        <View style={{ flexDirection: "row", paddingHorizontal: space.base, height: layout.tabBarHeight, gap: space.snug, alignItems: "center", backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
          <View style={{ flex: 1 }} />
          <IconButton testID="new-untitled" icon="file-plus" label="New untitled" size={layout.controlSm} iconSize={layout.iconSm} onPress={() => perform(editor.newUntitled())} />
          <IconButton testID="new-file" icon="file-pen" label="New file" size={layout.controlSm} iconSize={layout.iconSm} onPress={() => showForm("new")} />
          <IconButton testID="recovered-drafts" icon="history" label="Drafts" tooltip="Recovered drafts" size={layout.controlSm} iconSize={layout.iconSm} onPress={() => perform(showDrafts())} />
        </View>
      </If>
      <If when={form()}>
        <View style={{ flexDirection: "row", padding: space.base, gap: space.base, alignItems: "center", backgroundColor: colors.elevated, borderBottomWidth: 1, borderColor: colors.border }}>
          <Input testID="new-file-path" autoFocus value={pathText()} onChange={({ value }) => pathText.set(value)} placeholder="Workspace-relative file path"
            onSubmit={() => perform(submitPath())} style={{ flex: 1, color: colors.foreground, padding: space.cozy, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
          <Button testID="submit-file-path" onPress={() => perform(submitPath())} style={button}><Text style={accent}>{form() === "new" ? "Open" : "Save copy"}</Text></Button>
          <Button onPress={() => form.set(null)} style={button}><Text style={muted}>Cancel</Text></Button>
        </View>
      </If>
      <If when={drafts() !== null}>
        <Scroll style={{ maxHeight: 120, backgroundColor: colors.elevated, borderBottomWidth: 1, borderColor: colors.border }}>
          <If when={!drafts()?.length}><Text style={{ ...muted, padding: space.base }}>No recoverable drafts</Text></If>
          <Each of={drafts() ?? []} key={(path) => path}>
            {(path) => <Button onPress={() => perform(editor.open(path()).then(() => drafts.set(null)))} style={button}><Text style={accent}>{bufferLabel(path())}</Text></Button>}
          </Each>
        </Scroll>
      </If>
      <If when={editor.closing()}>
        <View style={{ flexDirection: "row", alignItems: "center", padding: space.base, backgroundColor: colors.elevated, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text style={{ ...muted, flex: 1 }}>Close {editor.closing() ? bufferLabel(editor.closing()!) : ""}?</Text>
          <Button testID="close-save" onPress={() => perform(editor.closeDraft("save"))} style={button}><Text style={accent}>Save</Text></Button>
          <Button testID="close-keep" onPress={() => perform(editor.closeDraft("keep"))} style={button}><Text style={accent}>Keep draft</Text></Button>
          <Button testID="close-discard" onPress={() => perform(editor.closeDraft("discard"))} style={button}><Text style={accent}>Discard draft</Text></Button>
          <Button testID="close-cancel" onPress={editor.cancelClose} style={button}><Text style={muted}>Cancel</Text></Button>
        </View>
      </If>
      <If when={editor.findOpen() && editor.active()}>
        {(() => {
          const status = () => formatEditorSearchStatus(editor.findQuery(), editor.findResult());
          const opts = () => editor.findOptions();
          const hasMatch = () => {
            const res = editor.findResult();
            return !res.error && res.count > 0 && res.current !== null && res.current !== undefined;
          };
          const replacementPreview = () => previewReplacementText(
            editor.currentMatchText(),
            editor.findQuery(),
            editor.replaceText(),
            opts(),
          );
          const chipStyle = (active: boolean) => ({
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
            <View testID="editor-find-bar" style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, gap: space.snug, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
                <IconButton
                  testID="find-toggle-replace"
                  icon={editor.replaceOpen() ? "chevron-down" : "chevron-right"}
                  label={editor.replaceOpen() ? "Hide replace" : "Show replace"}
                  size={layout.controlXs}
                  iconSize={layout.iconXs}
                  onPress={() => editor.replaceOpen.set(!editor.replaceOpen())}
                />
                <Input
                  testID="find-query"
                  ref={(ref) => { findInputRef = ref; }}
                  autoFocus
                  value={editor.findQuery()}
                  placeholder="Find in file"
                  autoCorrect={false}
                  autoCapitalize="none"
                  onFocus={() => findBarFocused.set(true)}
                  onBlur={() => findBarFocused.set(false)}
                  onChange={({ value }) => editor.updateFindQuery(value)}
                  onSubmit={() => editor.findNext()}
                  style={[styles.compactInput, { flex: 1, minWidth: 120, height: layout.controlSm }]}
                />
                <Button testID="find-case" accessibilityLabel="Match case" accessibilityState={{ selected: opts().caseSensitive }}
                  onPress={() => editor.toggleFindOption("caseSensitive")} style={chipStyle(opts().caseSensitive)}>
                  <Text style={{ color: opts().caseSensitive ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>Aa</Text>
                </Button>
                <Button testID="find-word" accessibilityLabel="Match whole word" accessibilityState={{ selected: opts().wholeWord }}
                  onPress={() => editor.toggleFindOption("wholeWord")} style={chipStyle(opts().wholeWord)}>
                  <Text style={{ color: opts().wholeWord ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>W</Text>
                </Button>
                <Button testID="find-regex" accessibilityLabel="Use regular expression" accessibilityState={{ selected: opts().regex }}
                  onPress={() => editor.toggleFindOption("regex")} style={chipStyle(opts().regex)}>
                  <Text style={{ color: opts().regex ? colors.foreground : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>.*</Text>
                </Button>
                <Button testID="find-in-selection" accessibilityLabel="Find in selection" accessibilityState={{ selected: opts().inSelection }}
                  onPress={() => editor.toggleFindOption("inSelection")} style={chipStyle(opts().inSelection)}>
                  <Text style={{ color: opts().inSelection ? colors.foreground : colors.muted, fontSize: fontSize.label }}>Sel</Text>
                </Button>
                <If when={status().text}>
                  <Text testID={status().isError ? "find-error" : "find-status"} style={{ color: status().isError ? colors.destructive : colors.muted, fontSize: fontSize.label, minWidth: 64 }}>
                    {status().text}
                  </Text>
                </If>
                <IconButton testID="find-prev" icon="chevron-up" label="Previous match" disabled={!editor.findQuery() || Boolean(editor.findResult().error)} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.findPrevious()} />
                <IconButton testID="find-next" icon="chevron-down" label="Next match" disabled={!editor.findQuery() || Boolean(editor.findResult().error)} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.findNext()} />
                <IconButton testID="find-close" icon="x" label="Close find" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.closeFind()} />
              </View>
              <If when={editor.replaceOpen()}>
                <View testID="find-replace-row" style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
                  <Input
                    testID="find-replace-input"
                    value={editor.replaceText()}
                    placeholder="Replace with ($1 for regex groups)"
                    autoCorrect={false}
                    autoCapitalize="none"
                    onFocus={() => findBarFocused.set(true)}
                    onBlur={() => findBarFocused.set(false)}
                    onChange={({ value }) => {
                      editor.replaceNotice.set("");
                      editor.replaceText.set(value);
                    }}
                    onSubmit={() => perform(editor.replaceCurrent())}
                    style={[styles.compactInput, { flex: 1, minWidth: 120, height: layout.controlSm }]}
                  />
                  <Button
                    testID="find-query-replace-toggle"
                    accessibilityLabel="Query replace review"
                    accessibilityState={{ selected: editor.queryReplaceMode() }}
                    onPress={() => editor.startQueryReplace()}
                    style={chipStyle(editor.queryReplaceMode())}
                  >
                    <Text style={{ color: editor.queryReplaceMode() ? colors.foreground : colors.muted, fontSize: fontSize.label }}>Review</Text>
                  </Button>
                  <Button
                    testID="find-replace-one"
                    disabled={!editor.findQuery() || Boolean(editor.findResult().error)}
                    onPress={() => perform(editor.replaceCurrent())}
                    style={{ ...button, backgroundColor: colors.selected }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>Replace</Text>
                  </Button>
                  <Button
                    testID="find-replace-all"
                    disabled={!editor.findQuery() || Boolean(editor.findResult().error)}
                    onPress={() => perform(editor.replaceAllMatches())}
                    style={{ ...button, backgroundColor: colors.selected }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>All</Text>
                  </Button>
                </View>
              </If>
              <If when={editor.replaceOpen() && editor.queryReplaceMode()}>
                <View testID="query-replace-review" style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingLeft: layout.controlXs + space.snug, paddingVertical: space.tight, backgroundColor: colors.elevated, borderRadius: radius.base, paddingHorizontal: space.base }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label, flex: 1 }} class="truncate">
                    {hasMatch()
                      ? `Match ${editor.findResult().current! + 1}/${editor.findResult().count}: "${editor.currentMatchText()}" → "${replacementPreview()}"`
                      : editor.findResult().count > 0
                        ? `${editor.findResult().count} matches — press Accept or Next to review`
                        : "No matches to review"}
                  </Text>
                  <Button testID="query-replace-accept" disabled={!editor.findQuery() || Boolean(editor.findResult().error) || editor.findResult().count === 0} onPress={() => perform(editor.replaceCurrent())} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.primary }}>
                    <Text style={{ color: colors.background, fontSize: fontSize.label, fontWeight: 600 }}>Accept</Text>
                  </Button>
                  <Button testID="query-replace-skip" disabled={!editor.findQuery() || Boolean(editor.findResult().error) || editor.findResult().count === 0} onPress={() => editor.skipMatch()} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.selected }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>Skip</Text>
                  </Button>
                  <Button testID="query-replace-all" disabled={!editor.findQuery() || Boolean(editor.findResult().error) || editor.findResult().count === 0} onPress={() => perform(editor.replaceAllMatches())} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.selected }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>Replace All</Text>
                  </Button>
                  <Button testID="query-replace-cancel" onPress={() => editor.closeFind()} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm }}>
                    <Text style={{ color: colors.muted, fontSize: fontSize.label }}>Cancel</Text>
                  </Button>
                </View>
              </If>
              <If when={editor.replaceNotice()}>
                <Text testID="find-replace-notice" style={{ color: colors.success, fontSize: fontSize.label, paddingLeft: layout.controlXs + space.snug }}>
                  {editor.replaceNotice()}
                </Text>
              </If>
            </View>
          );
        })()}
      </If>
      {() => {
        const file = editor.large();
        return file
          ? <LargeFileView file={file} language={editor.languageHint(file.path)} fontSize={editorFontSize()} lineHeight={editorLineHeight()} onClose={() => perform(editor.closeLarge())} onError={props.onError} />
          : null;
      }}
      <If when={!editor.large() && !props.dashboardOpen?.() && editor.files().length > 0 && editor.dockLayout()} else={
        <If when={!editor.large() && (editor.files().length === 0 || props.dashboardOpen?.()) && props.dashboard}>
          <View style={{ flex: 1, minHeight: 0 }}>{props.dashboard}</View>
        </If>
      }>
        <If when={editor.active()?.stale || editor.active()?.conflict}>
          <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.comfy, paddingVertical: space.cozy, gap: space.snug, backgroundColor: colors.destructiveBg }}>
            <Text testID="file-conflict" style={{ color: colors.destructive, fontSize: fontSize.sm, flex: 1 }}>{editor.active()?.stale ? "The daemon has a newer version" : "The file changed on disk"}</Text>
            <IconButton testID="compare-conflict" icon="arrow-left-right" label={activeCompare() ? "Hide compare" : "Compare"} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => perform(toggleCompare())} />
            <Button testID="reload-file" onPress={() => perform(editor.resolve("reload").then(() => comparing.set(null)))} style={button}><Text style={accent}>{editor.active()?.stale ? "Use daemon version" : "Reload disk"}</Text></Button>
            <Button testID="keep-file" onPress={() => perform(editor.resolve("keep").then(() => comparing.set(null)))} style={button}><Text style={accent}>Keep my edits</Text></Button>
          </View>
        </If>
        <If when={editor.active()?.lossy}>
          <View testID="file-lossy" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.warningBg }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>This file opened with a lossy conversion. A save can change bytes.</Text>
          </View>
        </If>
        <If when={editor.active()?.readOnly}>
          <View testID="file-readonly" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.warningBg }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>This file is read-only.</Text>
          </View>
        </If>
        <If when={props.clientWaitPaths && editor.selected() && props.clientWaitPaths().includes(editor.selected()!)}>
          <View testID="client-open-wait" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.warningBg }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Close this tab to continue (outpost open --wait)</Text>
          </View>
        </If>
        <If when={activeMerge()}>
          <ConflictBar
            text={() => editor.active()?.value ?? ""}
            stages={() => {
              const path = editor.active()?.path;
              return path ? props.mergeStages?.(path) ?? null : null;
            }}
            index={conflictIndex}
            onIndex={(next) => {
              conflictIndex.set(next);
              const file = editor.active();
              const conflict = file ? parseMergeConflicts(file.value)[next] : undefined;
              if (file && conflict) editor.refs.get(file.path)?.goToLine(conflict.startLine);
            }}
            onResolved={(next, line) => {
              const path = editor.active()?.path;
              if (!path) return;
              editor.edit(path, next);
              editor.refs.get(path)?.goToLine(line);
            }}
          />
        </If>
        <If when={activeCompare()}>
          <View testID="conflict-compare-pane" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, flex: 1 }}>
                Comparing {activeCompare()!.oldLabel} vs {activeCompare()!.newLabel}
              </Text>
              <Button testID="conflict-compare-layout" accessibilityLabel="Toggle compare layout" onPress={() => {
                const cmp = activeCompare();
                if (cmp) comparing.set({ ...cmp, layout: cmp.layout === "split" ? "unified" : "split" });
              }} style={{ ...button, flexDirection: "row", alignItems: "center", gap: space.snug, backgroundColor: colors.selected }}>
                <Icon name={activeCompare()!.layout === "split" ? "columns-2" : "rows-2"} size={layout.iconXs} color={colors.foreground} />
                <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{activeCompare()!.layout === "split" ? "Split" : "Unified"}</Text>
              </Button>
              <IconButton testID="close-conflict-compare" icon="x" label="Close compare" size={layout.controlSm} iconSize={layout.iconSm} onPress={() => comparing.set(null)} />
            </View>
            <DiffView
              testID="conflict-diff-view"
              oldValue={activeCompare()!.oldText}
              newValue={activeCompare()!.newText}
              language={editor.languageHint(activeCompare()!.path)}
              layout={activeCompare()!.layout}
              softWrap={editor.wrap(activeCompare()!.path)}
              style={{ flex: 1, minHeight: 0 }}
            />
          </View>
        </If>
        <If when={tools.editPreview()}>
          <WorkspaceEditPreviewPane tools={tools} />
        </If>
        <View style={{ flex: 1, minHeight: 0, display: activeCompare() || tools.editPreview() ? "none" : "flex" }}>
        <DockArea
          testID="editor-dock"
          compact={false}
          layout={editor.dockLayout()}
          panels={editor.files().map((file) => ({ id: file.path, closable: true, zoomable: false }))}
          onLayoutChange={(event) => editor.applyDockLayout(event.layout)}
          style={{ flex: 1, minHeight: 0, padding: (props.paneStyle?.() ?? "comfortable") === "compact" ? 0 : 4, backgroundColor: (props.paneStyle?.() ?? "comfortable") === "compact" ? colors.background : colors.surface }}
          groupStyle={paneCard(props.paneStyle?.() ?? "comfortable")}
          renderDropIndicator={(drop) => <DropHighlight side={drop.side ?? null} />}
          tabBarStyle={{ flexDirection: "row", alignItems: "center", height: 32, flexShrink: 0, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: space.snug, gap: 2 }}
          handleStyle={{ backgroundColor: colors.border }}
          handleAccessibilityLabel="Resize editor group"
          renderTab={(tab) => {
            const tabFile = () => editor.files().find((entry) => entry.path === tab.panel);
            const pinActive = () => editor.isPinned(tab.panel);
            const isGlobalSelected = () => editor.selected() === tab.panel;
            const isActiveTab = () => isGlobalSelected() || tab.active;
            return (
              <View
                testID={"editor-tab-" + tab.panel}
                onContextMenu={(event) => openTabMenu(tab.panel, event.pagePosition)}
                onPressDown={() => {
                  if (editor.selected() !== tab.panel) editor.select(tab.panel);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  height: 28,
                  maxWidth: 200,
                  gap: space.cozy,
                  backgroundColor: isActiveTab() ? colors.background : "transparent",
                  borderRadius: radius.base,
                  paddingLeft: space.base,
                  paddingRight: space.tight,
                }}>
                <If when={editor.blockInfo(tab.panel)} else={<FileIcon name={tabLabel(tab.panel)} kind="file" size={layout.iconXs + 2} />}>
                  <Icon name={editor.blockInfo(tab.panel)?.icon ?? "files"} size={layout.iconXs} color={isActiveTab() ? colors.foreground : colors.muted} />
                </If>
                <If when={pinActive()}>
                  <Icon testID={"editor-tab-pin-" + tab.panel} name="pin" size={layout.iconXs} color={colors.primary} />
                </If>
                <Text class="truncate" testID={editor.isPreview(tab.panel) ? "editor-preview-" + tab.panel : undefined} style={{ color: isActiveTab() ? colors.foreground : colors.muted, fontSize: fontSize.sm, maxWidth: 132, fontStyle: editor.isPreview(tab.panel) ? "italic" : "normal" }}>
                  {editor.blockInfo(tab.panel)?.title ?? tabLabel(tab.panel)}
                </Text>
                <If when={tabFile() && dirty(tabFile()!)}>
                  <View testID={"editor-tab-dirty-" + tab.panel} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.primary }} />
                </If>
                <IconButton testID={"close-file-" + tab.panel} icon="x" label="Close file" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.close(tab.panel)} />
              </View>
            );
          }}
          renderToolbar={(tab) => {
            const isSelected = () => editor.selected() === tab.panel;
            if (isBlockPath(tab.panel)) {
              return (
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 }}>
                  <IconButton testID={"editor-split-right-" + tab.panel} icon="columns-2" label="Split right" tooltip="Split right" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.split("right", tab.panel)} />
                </View>
              );
            }
            return (
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 }}>
                <IconButton testID={isSelected() ? "editor-find" : "editor-find-" + tab.panel} icon="search" label="Find in file" tooltip="Find in file (Ctrl+F)" selected={isSelected() && editor.findOpen()} size={layout.controlXs} iconSize={layout.iconXs}
                  onPress={() => { if (!isSelected()) editor.select(tab.panel); void editor.openFind("find"); }} />
                <If when={editor.canSplit(tab.panel)}>
                  <IconButton testID={"editor-split-right-" + tab.panel} icon="columns-2" label="Split editor right" tooltip="Split editor right" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.split("right", tab.panel)} />
                </If>
                <IconButton testID={isSelected() ? "tab-actions" : "tab-actions-" + tab.panel} icon="ellipsis" label="More actions" tooltip="More actions" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => openMoreMenu(tab.panel)} />
              </View>
            );
          }}
          renderPanel={(panel) => {
            const file = () => editor.files().find((entry) => entry.path === panel.id);
            const mode = () => isMarkdownFile(panel.id) ? editor.markdownMode(panel.id) : "source";
            const isSelected = () => editor.selected() === panel.id;
            const segments = () => pathBreadcrumbSegments(panel.id);
            const viewer = () => editor.viewerOf(panel.id);
            if (isBlockPath(panel.id)) {
              return (
                <View testID={"editor-pane-" + panel.id} style={{ flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0 }}>
                  {props.renderBlock?.(panel.id) ?? null}
                </View>
              );
            }
            if (isViewerPath(panel.id)) {
              return (
                <If when={viewer()}>
                  <View testID={"editor-pane-" + panel.id} style={{ flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0 }}>
                    <FileViewer
                      opener={viewer()!.opener}
                      path={viewerTarget(panel.id)}
                      stat={viewer()!.stat}
                      onOpenWith={() => openWithMenu(viewerTarget(panel.id), viewer()!.stat)}
                      archive={{
                        showText: (title, text) => editor.showVirtual(title, text),
                        extracted: (path) => {
                          props.onExtracted?.(path);
                          perform(editor.open(path));
                        },
                        onError: props.onError,
                      }}
                    />
                  </View>
                </If>
              );
            }
            return (
              <If when={file()}>
                <View testID={"editor-pane-" + panel.id} style={{ flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0 }}>
                  <View
                    testID={isSelected() ? "file-breadcrumbs" : "file-breadcrumbs-" + panel.id}
                    style={{
                      height: 26,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: space.base,
                      paddingHorizontal: space.comfy,
                      backgroundColor: colors.background,
                      borderBottomWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", marginLeft: -space.snug }}>
                      <IconButton testID={isSelected() ? "nav-back" : "nav-back-" + panel.id} icon="chevron-left" label="Back" disabled={!editor.nav.canGoBack()} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => perform(editor.goBack())} />
                      <IconButton testID={isSelected() ? "nav-forward" : "nav-forward-" + panel.id} icon="chevron-right" label="Forward" disabled={!editor.nav.canGoForward()} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => perform(editor.goForward())} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.tight }}>
                      <Each of={segments()} key={(seg) => seg.folderPath ?? seg.label}>
                        {(seg, idx) => (
                          <>
                            <If when={idx() > 0}>
                              <Icon name="chevron-right" size={layout.iconXs} color={colors.subtle} />
                            </If>
                            <If when={seg().folderPath !== null} else={
                              <View
                                testID={isSelected() ? "breadcrumb-current" : "breadcrumb-current-" + panel.id}
                                style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.tight, minWidth: 0 }}
                              >
                                <If when={!isUntitledPath(panel.id)}>
                                  <FileIcon name={seg().label} kind="file" size={layout.iconXs} />
                                </If>
                                <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{seg().label}</Text>
                              </View>
                            }>
                              <Button
                                testID={(isSelected() ? "breadcrumb-" : "breadcrumb-" + panel.id + "-") + seg().folderPath!}
                                accessibilityLabel={"Reveal folder " + seg().folderPath!}
                                onPress={() => props.onRevealFolder?.(seg().folderPath!)}
                                hoverStyle={{ backgroundColor: colors.accent }}
                                style={{ height: 20, paddingHorizontal: space.snug, borderRadius: radius.sm, justifyContent: "center" }}
                              >
                                <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>{seg().label}</Text>
                              </Button>
                            </If>
                          </>
                        )}
                      </Each>
                    </View>
                    <Text testID={isSelected() ? "file-state" : "file-state-" + panel.id} style={{ color: file() && dirty(file()!) ? colors.warning : colors.subtle, fontSize: fontSize.label }}>
                      {file() && dirty(file()!) ? "Unsaved" : "Saved"}
                    </Text>
                    <If when={isMarkdownFile(panel.id)}>
                      <View style={{ flexDirection: "row", gap: space.tight, backgroundColor: colors.surface, padding: space.hair, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}>
                        <IconButton testID={isSelected() ? "markdown-mode-source" : "markdown-mode-source-" + panel.id} icon="code" label="Source" tooltip="Markdown source" selected={mode() === "source"}
                          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.setMarkdownMode("source", panel.id)} />
                        <IconButton testID={isSelected() ? "markdown-mode-preview" : "markdown-mode-preview-" + panel.id} icon="eye" label="Preview" tooltip="Markdown preview" selected={mode() === "preview"}
                          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.setMarkdownMode("preview", panel.id)} />
                        <IconButton testID={isSelected() ? "markdown-mode-split" : "markdown-mode-split-" + panel.id} icon="columns-2" label="Split preview" tooltip="Split source and preview" selected={mode() === "split"}
                          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => editor.setMarkdownMode("split", panel.id)} />
                      </View>
                    </If>
                    <If when={!isUntitledPath(panel.id) && !notBuffer(panel.id)}>
                      <IconButton testID={isSelected() ? "lsp-format" : "lsp-format-" + panel.id} icon="sparkles" label={t("command.formatDocument")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => perform(editor.format(panel.id))} />
                    </If>
                  </View>
                  <View style={{ flex: 1, flexDirection: "row", minHeight: 0, minWidth: 0 }}>
                    <View style={{ flex: 1, minWidth: 0, minHeight: 0, display: mode() === "preview" ? "none" : "flex" }}>
                      <Editor
                        testID={isSelected() ? "file-view" : "file-view-" + panel.id}
                        ref={(ref) => {
                          const previous = editor.refs.get(panel.id);
                          editor.refs.set(panel.id, ref);
                          if (previous !== ref) {
                            const folds = editor.savedFolds(panel.id);
                            if (folds.length) ref.setFolds(folds);
                          }
                        }}
                        value={file()!.value}
                        readOnly={Boolean(file()?.readOnly) || editor.viewReadOnly(panel.id)}
                        language={editor.languageHint(panel.id)}
                        softWrap={editor.wrap(panel.id)}
                        folding
                        showWhitespaces={editor.showWhitespaces(panel.id)}
                        indentGuides={editor.indentGuides(panel.id)}
                        activeLine={editor.activeLineHighlight(panel.id)}
                        rulers={editor.rulersFor(panel.id)}
                        onFoldChange={({ folds }) => editor.rememberFolds(panel.id, folds)}
                        fontFamily={font.mono}
                        fontSize={editorFontSize()}
                        lineHeight={editorLineHeight()}
                        onFocus={() => {
                          if (editor.selected() !== panel.id) editor.select(panel.id);
                          props.onFocusChange?.(true);
                        }}
                        onBlur={() => props.onFocusChange?.(false)}
                        diagnostics={tools.items(panel.id)}
                        decorations={editorDecorations(panel.id, file()!.value)}
                        search={isSelected() && editor.findOpen() && editor.findQuery() ? { query: editor.findQuery(), ...editor.findOptions() } : undefined}
                        onSearchChange={({ result }) => {
                          if (isSelected()) {
                            editor.findResult.set(result);
                            void editor.refreshCurrentMatchText();
                          }
                        }}
                        onFindWithSelection={({ query }) => {
                          if (query) editor.updateFindQuery(query);
                          void editor.openFind("find");
                        }}
                        completion
                        completionTriggerCharacters={[".", ":"]}
                        onHover={(event) => { void tools.hover(panel.id, event); }}
                        onHoverEnd={tools.clearHover}
                        onCompletionRequest={(event) => tools.completion(panel.id, event)}
                        onCompletionAccept={(event) => { void tools.acceptCompletion(panel.id, event); }}
                        onDefinitionRequest={(event) => { void tools.definition(panel.id, event); }}
                        onCodeActionRequest={(event) => { void tools.codeActions(panel.id, event); }}
                        onSelectionChange={({ selections }) => {
                          editor.recordSelections(panel.id, selections);
                          const head = selections[selections.length - 1]?.head;
                          if (head) editor.recordCursor(panel.id, head.line + 1, head.column + 1);
                          tools.onSelectionChange(panel.id, selections);
                          if (isSelected() && editor.findOpen()) void editor.refreshCurrentMatchText();
                        }}
                        onContextMenu={(event) => openEditorMenu(panel.id, event.position, { x: event.x, y: event.y })}
                        onChange={({ value }) => {
                          const previous = editor.files().find((entry) => entry.path === panel.id)?.value ?? "";
                          editor.edit(panel.id, value);
                          tools.onTextChange(panel.id, previous, value);
                        }}
                        style={{ flex: 1, minHeight: 0 }}
                      />
                    </View>
                    <If when={isMarkdownFile(panel.id) && mode() !== "source"}>
                      <View style={{ flex: 1, minWidth: 0, minHeight: 0, borderLeftWidth: mode() === "split" ? 1 : 0, borderColor: colors.border }}>
                        <MarkdownPreview
                          path={panel.id}
                          markdown={file()!.value}
                          fontSize={editorFontSize()}
                          onEdit={(next) => editor.edit(panel.id, next)}
                          onOpenFile={(targetPath, location) => editor.open(targetPath, location)}
                          onError={props.onError}
                        />
                      </View>
                    </If>
                  </View>
                </View>
              </If>
            );
          }}
        />
        </View>
      </If>
      <LanguagePanels tools={tools} editor={editor} />
    </View>
  );
}
