import { Scroll, Storage, Text, View, cleanup, signal } from "nsh";
import { Button, Editor, Input, type EditorRef } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import type { FileLocation } from "./TerminalPane";
import { createLanguageTools, LanguagePanels, language } from "./LanguageTools";
import { isMarkdownFile, MarkdownPreview, type MarkdownViewMode } from "./MarkdownPreview";
import { logDecorations } from "./logHighlight";

type Snapshot = { path: string; text: string; revision: number; dirty: boolean; conflict: boolean; exists: boolean };
export type FileBuffer = Snapshot & { value: string; stale?: boolean };
type CloseAction = "save" | "discard" | "keep";
const button = { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 };
const accent = { color: "#8be0c2", fontSize: 12 };
const muted = { color: "#a4b3c4", fontSize: 12 };

function dirty(file: FileBuffer) {
  return file.dirty || file.value !== file.text;
}

export function createFileEditor(onError: (failure: unknown) => void, onSaved: (path: string) => void) {
  const files = signal<FileBuffer[]>([]);
  const selected = signal<string | null>(null);
  const closing = signal<string | null>(null);
  const connected = signal(true);
  const refs = new Map<string, EditorRef>();
  const timers = new Map<string, number>();
  const operations = new Map<string, Promise<unknown>>();
  const wrapDefault = signal(false);
  const storageWrap = signal<boolean | null>(null);
  const wraps = signal<Record<string, boolean>>({});
  const markdownModes = signal<Record<string, MarkdownViewMode>>({});
  let wrapChanged = false;
  const find = (path: string | null) => files().find((file) => file.path === path);
  const active = () => find(selected());
  let disposed = false;
  let formatOnSave = false;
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
    files.set(opened
      ? current.map((old) => old.path === file.path ? file : old)
      : [...current, file]);
  }

  function select(path: string, location?: FileLocation) {
    selected.set(path);
    if (location?.line === undefined) return;
    const position = { line: location.line - 1, column: (location.column ?? 1) - 1 };
    setTimeout(() => {
      if (selected() !== path) return;
      refs.get(path)?.setSelections([{ anchor: position, head: position }]);
      refs.get(path)?.revealPosition(position, true);
    }, 30);
  }

  async function open(path: string, location?: FileLocation) {
    const existing = find(path);
    if (existing) { select(path, location); return; }
    const snapshot: Snapshot = JSON.parse(await WorkspaceHost.bufferOpen(path));
    if (!find(snapshot.path)) store({ ...snapshot, value: snapshot.text });
    select(snapshot.path, location);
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
    return JSON.parse(await WorkspaceHost.bufferRefresh(file.path, action, action === "check" ? null : file.revision)) as Snapshot;
  }

  async function flush(path: string) {
    let file = find(path);
    while (file && file.text !== file.value) {
      if (file.stale) throw new Error("Resolve the newer daemon version before saving");
      const sent = file.value;
      try {
        const snapshot: Snapshot = JSON.parse(await WorkspaceHost.bufferEdit(path, file.revision, sent));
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

  function edit(path: string, value: string) {
    const file = find(path);
    if (!file || file.value === value) return;
    store({ ...file, value });
    clearTimeout(timers.get(path));
    if (!file.stale) timers.set(path, setTimeout(() => {
      timers.delete(path);
      void enqueue(path, () => flush(path)).catch(onError);
    }, 150));
  }

  function applyFormattingEdits(
    source: string,
    edits: Array<{ range?: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>,
  ) {
    const lines = source.split("\n");
    function offset(position: { line: number; character: number }) {
      if (position.line < 0 || position.line >= lines.length || position.character < 0 || position.character > lines[position.line].length) {
        throw new Error("Formatter returned an invalid range");
      }
      let result = position.character;
      for (let index = 0; index < position.line; index++) result += lines[index].length + 1;
      return result;
    }
    const ordered = edits
      .map((entry) => {
        if (!entry.range) throw new Error("Formatter returned an edit without a range");
        return {
          start: offset(entry.range.start),
          end: offset(entry.range.end),
          text: entry.newText,
          range: {
            start: { line: entry.range.start.line, column: entry.range.start.character },
            end: { line: entry.range.end.line, column: entry.range.end.character },
          },
        };
      })
      .sort((a, b) => b.start - a.start);
    let value = source;
    let previous = value.length;
    for (const entry of ordered) {
      if (entry.start > entry.end || entry.end > previous || typeof entry.text !== "string") {
        throw new Error("Formatter returned overlapping or invalid edits");
      }
      value = value.slice(0, entry.start) + entry.text + value.slice(entry.end);
      previous = entry.start;
    }
    return { value, ordered };
  }

  async function formatNow(path: string, optional: boolean) {
    const file = find(path);
    const id = language(path);
    if (!file || !id) return;
    if (file.stale || file.value !== file.text) {
      if (optional) return;
      throw new Error("Resolve the newer daemon version before formatting");
    }
    const response: { revision: number; servers: Array<{ result: unknown; error: string | null }> } = JSON.parse(
      await WorkspaceHost.lspRequest(path, id, file.revision, "formatting", null, null),
    );
    const formatter = response.servers.find((server) => Array.isArray(server.result));
    if (!formatter) {
      if (optional && !response.servers.some((server) => server.error)) return;
      throw new Error(response.servers.find((server) => server.error)?.error ?? "No formatter configured for this file");
    }
    const current = find(path);
    if (!current || current.revision !== response.revision || current.value !== file.value) {
      throw new Error("File changed during formatting");
    }
    const { value, ordered } = applyFormattingEdits(
      file.value,
      formatter.result as Array<{ range?: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>,
    );
    if (value !== file.value) {
      refs.get(path)?.edit(ordered.map(({ range, text }) => ({ range, text })));
      edit(path, value);
      clearTimeout(timers.get(path));
      timers.delete(path);
      await flush(path);
    }
  }

  function format(path = selected()) {
    return path ? enqueue(path, async () => {
      await flush(path);
      await formatNow(path, false);
    }) : Promise.resolve();
  }

  async function saveNow(path: string) {
    clearTimeout(timers.get(path));
    timers.delete(path);
    await flush(path);
    const file = find(path);
    if (!file) return;
    if (file.stale) throw new Error("Resolve the newer daemon version before saving");
    if (!dirty(file)) return;
    if (formatOnSave) await formatNow(path, true);
    const current = find(path);
    if (!current || current.stale || !dirty(current)) return;
    try {
      const snapshot: Snapshot = JSON.parse(await WorkspaceHost.bufferSave(path, current.revision));
      merge(snapshot, current.value, true);
      onSaved(path);
    } catch (failure) {
      const latest = await refresh(current, "check");
      const updated = find(path);
      if (updated) store({ ...latest, value: updated.value, stale: latest.revision !== current.revision });
      throw failure;
    }
  }

  function save(path = selected()) {
    return path ? enqueue(path, () => saveNow(path)) : Promise.resolve();
  }

  async function synchronize(path: string) {
    await enqueue(path, () => flush(path));
    const file = find(path);
    return file && !file.stale && file.text === file.value ? file : undefined;
  }

  async function saveAll() {
    for (const file of files()) if (dirty(file)) await save(file.path);
  }

  async function saveAs(path: string) {
    const source = active();
    if (!source) return;
    const target: Snapshot = JSON.parse(await WorkspaceHost.bufferOpen(path));
    if (target.exists || target.text.length || find(target.path)) throw new Error("Save As requires a new file path");
    const edit: Snapshot = JSON.parse(await WorkspaceHost.bufferEdit(target.path, target.revision, source.value));
    const saved: Snapshot = JSON.parse(await WorkspaceHost.bufferSave(edit.path, edit.revision));
    store({ ...saved, value: saved.text });
    select(saved.path);
    onSaved(saved.path);
  }

  function close(path: string) {
    const file = find(path);
    if (!file) return;
    if (dirty(file)) closing.set(path);
    else remove(path);
  }

  function remove(path: string) {
    clearTimeout(timers.get(path));
    timers.delete(path);
    const current = files();
    const index = current.findIndex((file) => file.path === path);
    const remaining = current.filter((file) => file.path !== path);
    if (selected() === path) selected.set(remaining[Math.min(index, remaining.length - 1)]?.path ?? null);
    files.set(remaining);
    refs.delete(path);
    closing.set(null);
  }

  function closeDraft(action: CloseAction) {
    const path = closing();
    if (!path) return Promise.resolve();
    return enqueue(path, async () => {
      const file = find(path);
      if (!file) return;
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
    if (!file || file.stale || operations.has(file.path) || timers.has(file.path)) return;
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
      clearTimeout(timers.get(file.path));
      timers.delete(file.path);
      await enqueue(file.path, async () => {
        const latest = find(file.path);
        if (!latest) return;
        const snapshot: Snapshot = JSON.parse(await WorkspaceHost.bufferOpen(latest.path));
        if (!dirty(latest)) {
          store({ ...snapshot, value: snapshot.text });
        } else if (snapshot.text === latest.value) {
          store({ ...snapshot, value: latest.value, stale: false });
        } else if (!snapshot.dirty && snapshot.text === latest.text) {
          const edited: Snapshot = JSON.parse(await WorkspaceHost.bufferEdit(latest.path, snapshot.revision, latest.value));
          store({ ...edited, value: latest.value, stale: false });
        } else {
          store({ ...snapshot, value: latest.value, stale: true });
        }
      });
    }
  }

  async function syncExternal(paths: string[]) {
    for (const path of paths) {
      if (!find(path)) continue;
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

  return {
    active, files, selected, select, open, edit, save, saveAll, saveAs, close, format,
    setFormatOnSave: (value: boolean) => { formatOnSave = value; },
    closeDraft, closing, resolve, refs, wrap, storageWrap, applyDefaultWrap, toggleWrap,
    markdownMode, setMarkdownMode, toggleMarkdownPreview,
    synchronize, syncExternal, connected, setConnected: (value: boolean) => connected.set(value), reconnectSync,
  };
}

export type FileEditorState = ReturnType<typeof createFileEditor>;

export function FileEditor(props: {
  editor: FileEditorState;
  folder: string;
  fontSize?: () => number;
  onFocusChange?: (focused: boolean) => void;
  onToolsReady?: (actions: { toggleProblems: () => void }) => void;
  onError: (failure: unknown) => void;
}) {
  const { editor } = props;
  const tools = createLanguageTools(editor, props.onError);
  props.onToolsReady?.({ toggleProblems: () => tools.problems.set(!tools.problems()) });
  const form = signal<"new" | "save-as" | null>(null);
  const pathText = signal("");
  const drafts = signal<string[] | null>(null);
  const editorFontSize = () => props.fontSize ? props.fontSize() : 13;
  const editorLineHeight = () => Math.round(editorFontSize() * 1.54);

  function perform(action: Promise<void>) { void action.catch(props.onError); }

  function showForm(kind: "new" | "save-as") {
    const file = editor.active();
    pathText.set(kind === "save-as" && file ? file.path : props.folder ? props.folder + "/" : "");
    form.set(kind);
  }

  async function submitPath() {
    const path = pathText().trim();
    if (!path) return;
    if (form() === "new") await editor.open(path);
    else await editor.saveAs(path);
    form.set(null);
  }

  async function showDrafts() {
    if (drafts() !== null) { drafts.set(null); return; }
    const response: { paths: string[] } = JSON.parse(await WorkspaceHost.bufferDrafts());
    drafts.set(response.paths);
  }

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", paddingHorizontal: 6, minHeight: 35, gap: 4, alignItems: "center", backgroundColor: "#191f28", borderBottomWidth: 1, borderColor: "#2e3947" }}>
        <Scroll horizontal style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Each of={editor.files()} key={(file) => file.path}>
              {(file) => (
                <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: editor.selected() === file().path ? "#263d3c" : "transparent", borderRadius: 4 }}>
                  <Button onPress={() => editor.select(file().path)} testID={"editor-tab-" + file().path} style={button}>
                    <Text style={{ color: "#eaf0f6", fontSize: 12 }}>{file().path.split("/").pop()}{dirty(file()) ? " ●" : ""}</Text>
                  </Button>
                  <Button onPress={() => editor.close(file().path)} testID={"close-file-" + file().path} accessibilityLabel="Close file" style={button}>
                    <Text style={muted}>×</Text>
                  </Button>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
        <Button testID="new-file" onPress={() => showForm("new")} style={button}><Text style={accent}>New file</Text></Button>
        <Button testID="recovered-drafts" onPress={() => perform(showDrafts())} style={button}><Text style={accent}>Drafts</Text></Button>
        <Button testID="lsp-problems" onPress={() => tools.problems.set(!tools.problems())} style={button}>
          <Text style={accent}>Problems{tools.allProblems().length ? ` (${tools.allProblems().length})` : ""}</Text>
        </Button>
        <If when={editor.active()}>
          <Button testID="save-file" onPress={() => perform(editor.save())} style={button}><Text style={accent}>Save</Text></Button>
          <Button testID="save-file-as" onPress={() => showForm("save-as")} style={button}><Text style={accent}>Save As</Text></Button>
          <Button testID="editor-wrap" selected={editor.wrap()} onPress={() => perform(editor.toggleWrap())} style={button} selectedStyle={{ backgroundColor: "#263d3c" }}><Text style={accent}>Wrap</Text></Button>
        </If>
      </View>
      <If when={form()}>
        <View style={{ flexDirection: "row", padding: 7, gap: 8, alignItems: "center", backgroundColor: "#1e2631" }}>
          <Input testID="new-file-path" autoFocus value={pathText()} onChange={({ value }) => pathText.set(value)} placeholder="Workspace-relative file path"
            onSubmit={() => perform(submitPath())} style={{ flex: 1, color: "#eaf0f6", padding: 7 }} />
          <Button testID="submit-file-path" onPress={() => perform(submitPath())} style={button}><Text style={accent}>{form() === "new" ? "Open" : "Save copy"}</Text></Button>
          <Button onPress={() => form.set(null)} style={button}><Text style={muted}>Cancel</Text></Button>
        </View>
      </If>
      <If when={drafts() !== null}>
        <Scroll style={{ maxHeight: 120, backgroundColor: "#1e2631" }}>
          <If when={!drafts()?.length}><Text style={{ ...muted, padding: 7 }}>No recoverable drafts</Text></If>
          <Each of={drafts() ?? []} key={(path) => path}>
            {(path) => <Button onPress={() => perform(editor.open(path()).then(() => drafts.set(null)))} style={button}><Text style={accent}>{path()}</Text></Button>}
          </Each>
        </Scroll>
      </If>
      <If when={editor.closing()}>
        <View style={{ flexDirection: "row", alignItems: "center", padding: 7, backgroundColor: "#1e2631" }}>
          <Text style={{ ...muted, flex: 1 }}>Close {editor.closing()}?</Text>
          <Button testID="close-save" onPress={() => perform(editor.closeDraft("save"))} style={button}><Text style={accent}>Save</Text></Button>
          <Button testID="close-keep" onPress={() => perform(editor.closeDraft("keep"))} style={button}><Text style={accent}>Keep draft</Text></Button>
          <Button testID="close-discard" onPress={() => perform(editor.closeDraft("discard"))} style={button}><Text style={accent}>Discard draft</Text></Button>
          <Button testID="close-cancel" onPress={() => editor.closing.set(null)} style={button}><Text style={muted}>Cancel</Text></Button>
        </View>
      </If>
      <If when={editor.active()} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={muted}>Select a file or create one</Text>
        </View>
      }>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 8, borderBottomWidth: 1, borderColor: "#2e3947" }}>
          <Text testID="file-path" class="truncate" style={{ color: "#eaf0f6", flex: 1, fontSize: 13 }}>{editor.active()?.path}</Text>
          <Text testID="file-state" style={muted}>{editor.active() && dirty(editor.active()!) ? "Unsaved" : "Saved"}</Text>
          <If when={isMarkdownFile(editor.active()?.path)}>
            <View style={{ flexDirection: "row", gap: 2, backgroundColor: "#191f28", padding: 2, borderRadius: 4, borderWidth: 1, borderColor: "#2e3947" }}>
              <Button testID="markdown-mode-source" selected={editor.markdownMode() === "source"}
                onPress={() => editor.setMarkdownMode("source")} style={button} selectedStyle={{ backgroundColor: "#263d3c" }}>
                <Text style={editor.markdownMode() === "source" ? accent : muted}>Source</Text>
              </Button>
              <Button testID="markdown-mode-preview" selected={editor.markdownMode() === "preview"}
                onPress={() => editor.setMarkdownMode("preview")} style={button} selectedStyle={{ backgroundColor: "#263d3c" }}>
                <Text style={editor.markdownMode() === "preview" ? accent : muted}>Preview</Text>
              </Button>
              <Button testID="markdown-mode-split" selected={editor.markdownMode() === "split"}
                onPress={() => editor.setMarkdownMode("split")} style={button} selectedStyle={{ backgroundColor: "#263d3c" }}>
                <Text style={editor.markdownMode() === "split" ? accent : muted}>Split</Text>
              </Button>
            </View>
          </If>
          <Button testID="lsp-format" onPress={() => perform(editor.format())} style={button}><Text style={accent}>Format</Text></Button>
        </View>
        <If when={editor.active()?.stale || editor.active()?.conflict}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: 6, backgroundColor: "#3b2a2a" }}>
            <Text testID="file-conflict" style={{ color: "#ffb9a8", fontSize: 12, flex: 1 }}>{editor.active()?.stale ? "The daemon has a newer version" : "The file changed on disk"}</Text>
            <Button testID="reload-file" onPress={() => perform(editor.resolve("reload"))} style={button}><Text style={accent}>{editor.active()?.stale ? "Use daemon version" : "Reload disk"}</Text></Button>
            <Button testID="keep-file" onPress={() => perform(editor.resolve("keep"))} style={button}><Text style={accent}>Keep my edits</Text></Button>
          </View>
        </If>
        <View style={{ flex: 1, minHeight: 0 }}>
          <Each of={editor.files()} key={(file) => file.path}>
            {(file) => {
              const mode = () => isMarkdownFile(file().path) ? editor.markdownMode(file().path) : "source";
              const isSelected = () => editor.selected() === file().path;
              return (
                <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, display: isSelected() ? "flex" : "none", flexDirection: "row", minHeight: 0 }}>
                  <View style={{ flex: 1, minWidth: 0, minHeight: 0, display: mode() === "preview" ? "none" : "flex" }}>
                    <Editor testID={isSelected() ? "file-view" : "file-view-" + file().path}
                      ref={(ref) => { editor.refs.set(file().path, ref); }} value={file().value}
                      language={file().path.split("/").pop()} softWrap={editor.wrap(file().path)}
                      fontSize={editorFontSize()} lineHeight={editorLineHeight()}
                      onFocus={() => props.onFocusChange?.(true)} onBlur={() => props.onFocusChange?.(false)}
                      diagnostics={tools.items(file().path)} decorations={logDecorations(file().path, file().value)} completion completionTriggerCharacters={[".", ":"]}
                      onHover={(event) => { void tools.hover(file().path, event); }} onHoverEnd={tools.clearHover}
                      onCompletionRequest={(event) => tools.completion(file().path, event)}
                      onDefinitionRequest={(event) => { void tools.definition(file().path, event); }}
                      onChange={({ value }) => editor.edit(file().path, value)} style={{ flex: 1, minHeight: 0 }} />
                  </View>
                  <If when={isSelected() && isMarkdownFile(file().path) && mode() !== "source"}>
                    <View style={{ flex: 1, minWidth: 0, minHeight: 0, borderLeftWidth: mode() === "split" ? 1 : 0, borderColor: "#2e3947" }}>
                      <MarkdownPreview
                        path={file().path}
                        markdown={file().value}
                        fontSize={editorFontSize()}
                        onEdit={(next) => editor.edit(file().path, next)}
                        onOpenFile={(targetPath, location) => editor.open(targetPath, location)}
                        onError={props.onError}
                      />
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
      <LanguagePanels tools={tools} editor={editor} />
    </View>
  );
}
