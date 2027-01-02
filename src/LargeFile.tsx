// Large files: the editor shows a window of about 1 MiB of the document, which slides as
// the view nears its edges. The daemon keeps the file on disk with the edits beside it
// (crates/outpostd/src/large.rs); the window's edits go to it as byte-range replacements.
import { Text, View, signal } from "nsh";
import { Button, Editor, Input, type EditorPosition, type EditorRef, type EditorSelection } from "nsh/base";
import { useHost } from "./host";
import { IconButton } from "./Icon";
import { t } from "./i18n";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import { px } from "./uiScale";

/** How much one slide reads. */
export const LARGE_CHUNK = 256 * 1024;
/** The most the window holds. */
export const LARGE_WINDOW = 1024 * 1024;
/** How long typing pauses before the window's edits go to the daemon (and its journal). */
const FLUSH_DELAY_MS = 800;

export type LargeOp =
  | { kind: "open"; path: string }
  | { kind: "read"; offset: number; limit: number; backward?: boolean }
  | { kind: "edit"; offset: number; end: number; text: string }
  | { kind: "save" }
  | { kind: "recover" }
  | { kind: "discard" }
  | { kind: "index" }
  | { kind: "line_of"; offset: number }
  | { kind: "line_start"; line: number }
  | { kind: "search"; query: string; from: number; ignore_case?: boolean; back?: boolean }
  | { kind: "close" };

export type LargeText = { offset: number; end: number; text: string; lossy?: boolean };

export type LargeInfo = {
  path: string;
  size: number;
  dirty?: boolean;
  read_only?: boolean;
  recoverable?: number;
  stale_journal?: boolean;
  indexed: number;
  lines?: number;
  text?: LargeText;
  line?: number;
  offset?: number;
  next?: number;
};

/** UTF-8 bytes of `text`. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && index + 1 < text.length) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

/** The smallest replacement that turns `before` into `after`, in UTF-16 units of `before`. */
export function textChange(before: string, after: string): { start: number; end: number; text: string } | null {
  if (before === after) return null;
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  // Never split a surrogate pair.
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start--;
  let suffix = 0;
  while (
    suffix < limit - start &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) suffix++;
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix--;
  return { start, end: before.length - suffix, text: after.slice(start, after.length - suffix) };
}

function isHighSurrogate(code: number) {
  return code >= 0xd800 && code < 0xdc00;
}

function isLowSurrogate(code: number) {
  return code >= 0xdc00 && code < 0xe000;
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function countLines(text: string): number {
  let lines = 0;
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) lines++;
  return lines;
}

/** `selections` moved `lines` lines down (up when negative), kept on the first line. */
export function shiftSelections(selections: EditorSelection[], lines: number): EditorSelection[] {
  const shift = (position: EditorPosition): EditorPosition =>
    position.line + lines < 0 ? { line: 0, column: 0 } : { line: position.line + lines, column: position.column };
  const moved = selections.map((selection) => ({ anchor: shift(selection.anchor), head: shift(selection.head) }));
  return moved.length > 0 ? moved : [{ anchor: { line: 0, column: 0 }, head: { line: 0, column: 0 } }];
}

/** Where UTF-16 offset `offset` of `text` is. */
function positionIn(text: string, offset: number): EditorPosition {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: countLines(before), column: offset - lineStart };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

const formatCount = (count: number) => count.toLocaleString("en-US");

export type LargeFile = ReturnType<typeof createLargeFile>;

/** Opens `path` as a large file and loads its start. */
export async function openLargeFile(path: string, onError: (error: unknown) => void): Promise<LargeFile> {
  const file = createLargeFile(path, onError);
  await file.start();
  return file;
}

export function createLargeFile(path: string, onError: (error: unknown) => void) {
  const workspaceHost = useHost();
  let doc = 0;
  let closed = false;
  const info = signal<LargeInfo>({ path, size: 0, indexed: 0 });
  /** The editor's text: bytes `[windowStart, windowEnd)` of the document once flushed. */
  const text = signal("");
  const lossy = signal(false);
  const position = signal("");
  const searchStatus = signal("");
  /** The numbers beside the lines on screen: the first one, how many, and how far the first is scrolled off. */
  const numbers = signal<{ first: number; count: number; top: number } | null>(null);
  let windowStart = 0;
  let windowEnd = 0;
  /** The window's text as the daemon has it. */
  let synced = "";
  /** The text the last slide replaced: an undo that brings it back undoes the slide. */
  let beforeSlide: string | null = null;
  /** The line the window starts on, once lines are counted that far. */
  let windowStartLine: number | null = null;
  let ref: EditorRef | undefined;
  let lineHeight = 20;
  let queue: Promise<unknown> = Promise.resolve();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let indexing = false;
  let sliding = false;
  let searchGeneration = 0;
  let lastMatch: number | null = null;

  async function call(op: LargeOp): Promise<LargeInfo> {
    const reply = JSON.parse(await workspaceHost.large(doc, JSON.stringify(op))) as { doc: number; info: LargeInfo };
    if (op.kind === "open") doc = reply.doc;
    if (op.kind !== "close") info.set({ ...reply.info, text: undefined });
    return reply.info;
  }

  /** Runs `step` after the steps before it: the window and the daemon stay in order. */
  function serial<T>(step: () => Promise<T>): Promise<T> {
    const run = queue.then(step);
    queue = run.catch(() => undefined);
    return run;
  }

  async function start() {
    await call({ kind: "open", path });
    await load(0, 0);
    indexLines();
  }

  /** Shows the window around byte `target`: `before` bytes above it, a chunk from it. */
  async function load(target: number, before: number, select = 0) {
    const above = before > 0 ? (await call({ kind: "read", offset: target, limit: before, backward: true })).text! : { offset: target, end: target, text: "" };
    const below = (await call({ kind: "read", offset: target, limit: LARGE_CHUNK })).text!;
    beforeSlide = text();
    windowStart = above.offset;
    windowEnd = below.end;
    synced = above.text + below.text;
    lossy.set(Boolean(above.lossy || below.lossy));
    windowStartLine = null;
    text.set(synced);
    await nextTick();
    const at = positionIn(synced, above.text.length);
    const to = positionIn(synced, above.text.length + select);
    if (ref) {
      ref.setSelections([{ anchor: at, head: to }]);
      ref.revealPosition(at, true);
    }
    void updatePosition();
  }

  function setRef(editor: EditorRef) {
    ref = editor;
  }

  function setLineHeight(height: number) {
    lineHeight = height;
  }

  /** The editor's text changed: an edit, or an undo past a slide (taken back at once). */
  function changed(value: string) {
    if (value === text()) return;
    if (beforeSlide !== null && value === beforeSlide) {
      ref?.run("redo");
      return;
    }
    text.set(value);
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => void serial(flush).catch(onError), FLUSH_DELAY_MS);
  }

  /** Sends the window's edits to the daemon as the smallest replacement. */
  async function flush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = undefined;
    const current = text();
    const change = textChange(synced, current);
    if (!change) return;
    const offset = windowStart + utf8Length(synced.slice(0, change.start));
    const end = offset + utf8Length(synced.slice(change.start, change.end));
    await call({ kind: "edit", offset, end, text: change.text });
    synced = current;
    windowEnd = windowStart + utf8Length(current);
    lastMatch = null;
    indexLines();
  }

  /** The view moved: slide the window when it nears an edge. */
  function scrolled(event: { offset: { x: number; y: number }; contentSize: { height: number }; size: { height: number } }) {
    showNumbers(event.offset.y, event.size.height);
    void updatePosition();
    if (sliding || closed) return;
    const margin = event.size.height * 2;
    if (event.offset.y + event.size.height > event.contentSize.height - margin && windowEnd < info().size) {
      sliding = true;
      void serial(slideForward).catch(onError).finally(() => { sliding = false; });
    } else if (event.offset.y < margin && windowStart > 0) {
      sliding = true;
      void serial(slideBackward).catch(onError).finally(() => { sliding = false; });
    }
  }

  let view = { y: 0, height: 0 };
  function showNumbers(y = view.y, height = view.height) {
    view = { y, height };
    if (windowStartLine === null || !height) {
      numbers.set(null);
      return;
    }
    const row = Math.max(0, Math.floor(y / lineHeight));
    const last = windowStartLine + countLines(text());
    const first = windowStartLine + row + 1;
    numbers.set({ first, count: Math.min(Math.ceil(height / lineHeight) + 1, last - first + 2), top: row * lineHeight - y });
  }

  async function slideForward() {
    await flush();
    const chunk = (await call({ kind: "read", offset: windowEnd, limit: LARGE_CHUNK })).text!;
    if (!chunk.text || !ref) return;
    const offset = await ref.scrollOffset();
    const selections = await ref.selections();
    let next = text() + chunk.text;
    let start = windowStart;
    let dropped = 0;
    const excess = windowEnd - windowStart + (chunk.end - chunk.offset) - LARGE_WINDOW;
    if (excess > 0) {
      let cut = 0;
      let cutBytes = 0;
      while (cutBytes < excess) {
        const lineEnd = next.indexOf("\n", cut);
        if (lineEnd < 0) break;
        cutBytes += utf8Length(next.slice(cut, lineEnd + 1));
        cut = lineEnd + 1;
        dropped++;
      }
      next = next.slice(cut);
      start += cutBytes;
    }
    beforeSlide = text();
    windowStart = start;
    windowEnd = chunk.end;
    synced = next;
    if (chunk.lossy) lossy.set(true);
    if (windowStartLine !== null) windowStartLine += dropped;
    text.set(next);
    await nextTick();
    // The editor keeps line numbers, not the text under them: move the carets with the text.
    ref.setSelections(shiftSelections(selections, -dropped));
    ref.setScrollOffset({ x: offset.x, y: Math.max(0, offset.y - dropped * lineHeight) });
  }

  async function slideBackward() {
    await flush();
    const chunk = (await call({ kind: "read", offset: windowStart, limit: LARGE_CHUNK, backward: true })).text!;
    if (!chunk.text || !ref) return;
    const offset = await ref.scrollOffset();
    const selections = await ref.selections();
    const added = countLines(chunk.text);
    let next = chunk.text + text();
    let end = windowEnd;
    if (end - chunk.offset > LARGE_WINDOW) {
      // Keep whole lines from the start, up to the window's size.
      let keep = 0;
      let keptBytes = 0;
      for (;;) {
        const lineEnd = next.indexOf("\n", keep);
        if (lineEnd < 0) break;
        const lineBytes = utf8Length(next.slice(keep, lineEnd + 1));
        if (keptBytes + lineBytes > LARGE_WINDOW) break;
        keptBytes += lineBytes;
        keep = lineEnd + 1;
      }
      if (keep > chunk.text.length) {
        next = next.slice(0, keep);
        end = chunk.offset + keptBytes;
      }
    }
    beforeSlide = text();
    windowStart = chunk.offset;
    windowEnd = end;
    synced = next;
    if (chunk.lossy) lossy.set(true);
    if (windowStartLine !== null) windowStartLine -= added;
    text.set(next);
    await nextTick();
    ref.setSelections(shiftSelections(selections, added));
    ref.setScrollOffset({ x: offset.x, y: offset.y + added * lineHeight });
  }

  /** Counts lines in the background, a stretch per request, until all are counted. */
  function indexLines() {
    if (indexing || closed) return;
    indexing = true;
    void (async () => {
      try {
        while (!closed && info().lines === undefined) {
          await serial(() => call({ kind: "index" }));
          void updatePosition();
        }
      } catch (error) {
        if (!closed) onError(error);
      } finally {
        indexing = false;
      }
    })();
  }

  /** The caret's byte offset in the document. */
  async function caretOffset(): Promise<number> {
    if (!ref) return windowStart;
    const selections = await ref.selections();
    const head = selections[selections.length - 1]?.head ?? { line: 0, column: 0 };
    const offset = await ref.positionToOffset(head);
    return windowStart + utf8Length(text().slice(0, offset));
  }

  async function updatePosition() {
    const current = info();
    const counted = current.lines !== undefined ? ` · ${formatCount(current.lines)} lines` : current.size > 0 ? ` · counting lines ${Math.floor((current.indexed / current.size) * 100)}%` : "";
    if (!ref) return;
    try {
      const range = await ref.visibleRange();
      if (windowStartLine === null && current.indexed >= windowStart && !closed) {
        windowStartLine = (await serial(() => call({ kind: "line_of", offset: windowStart }))).line ?? null;
        showNumbers();
      }
      const where = windowStartLine !== null
        ? `Line ${formatCount(windowStartLine + range.start.line + 1)}`
        : `Byte ${formatCount(windowStart)}`;
      position.set(`${where} of ${formatBytes(current.size)}${counted}`);
    } catch {
      // The editor went away.
    }
  }

  async function goToLine(line: number) {
    await serial(async () => {
      await flush();
      if (info().lines === undefined) throw new Error("Lines are still being counted");
      const target = (await call({ kind: "line_start", line: Math.max(0, line - 1) })).offset;
      if (target === undefined) throw new Error(`The file has ${formatCount(info().lines ?? 0)} lines`);
      await load(target, LARGE_CHUNK / 2);
    });
  }

  /** Finds the next `query` after the caret (or the last match), wrapping at the end; `back` finds the one before. */
  async function find(query: string, back = false, ignoreCase = false) {
    if (!query) return;
    const generation = ++searchGeneration;
    await serial(flush);
    const size = info().size;
    const from = Math.min(lastMatch !== null ? lastMatch + (back ? 0 : 1) : await caretOffset(), size);
    let next = from;
    let wrapped = false;
    let found: number | undefined;
    // After wrapping, what the first pass already ruled out is not looked at again.
    const past = (offset: number) => wrapped && (back ? offset < from : offset >= from);
    for (;;) {
      if (generation !== searchGeneration || closed) return;
      const reply = await serial(() => call({ kind: "search", query, from: next, ignore_case: ignoreCase, back: back || undefined }));
      if (reply.offset !== undefined) {
        if (!past(reply.offset)) found = reply.offset;
        break;
      }
      if (reply.next !== undefined && !past(reply.next)) {
        next = reply.next;
        const gone = back ? from - next : next - from;
        searchStatus.set(`Searching… ${Math.floor(((wrapped ? size + gone : gone) / Math.max(1, size)) * 100)}%`);
        continue;
      }
      if (wrapped || from === (back ? size : 0) || reply.next !== undefined) break;
      wrapped = true;
      next = back ? size : 0;
    }
    if (found === undefined) {
      searchStatus.set("No match");
      lastMatch = null;
      return;
    }
    searchStatus.set(wrapped ? (back ? "Wrapped to the end" : "Wrapped to the start") : "");
    lastMatch = found;
    const at = found;
    await serial(() => load(at, LARGE_CHUNK / 2, query.length));
  }

  function resetSearch() {
    searchGeneration++;
    lastMatch = null;
    searchStatus.set("");
  }

  async function save() {
    await serial(async () => {
      await flush();
      await call({ kind: "save" });
    });
  }

  async function recover() {
    await serial(async () => {
      await call({ kind: "recover" });
      await load(windowStart, 0);
    });
    indexLines();
  }

  async function discard() {
    await serial(() => call({ kind: "discard" }));
  }

  async function close() {
    if (closed) return;
    await serial(flush).catch(onError);
    closed = true;
    searchGeneration++;
    await serial(() => call({ kind: "close" })).catch(() => undefined);
  }

  return {
    path,
    info,
    text,
    lossy,
    position,
    searchStatus,
    start,
    setRef,
    setLineHeight,
    changed,
    scrolled,
    flush: () => serial(flush),
    goToLine,
    find,
    numbers,
    startLine: () => windowStartLine,
    resetSearch,
    save,
    recover,
    discard,
    close,
    window: () => ({ start: windowStart, end: windowEnd }),
  };
}

const bar = () => ({ flexDirection: "row" as const, alignItems: "center" as const, gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.cozy });
const button = () => ({ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base });
const accent = () => ({ color: colors.primary, fontSize: fontSize.sm });
const field = () => ({ width: px(140), fontSize: fontSize.sm, paddingHorizontal: space.snug, paddingVertical: px(2), borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, backgroundColor: colors.background, color: colors.foreground });

export function LargeFileView(props: {
  file: LargeFile;
  language?: string;
  fontSize: number;
  lineHeight: number;
  onCaret?: (line: number, column: number) => void;
  onError: (error: unknown) => void;
}) {
  const file = props.file;
  const lineQuery = signal("");
  const findQuery = signal("");
  const perform = (action: Promise<unknown>) => void action.catch(props.onError);
  file.setLineHeight(props.lineHeight);
  /** Wide enough for the last line's number, so that it stays put while scrolling. */
  const gutter = () => String(file.info().lines ?? 1_000_000).length * props.fontSize * 0.62 + space.base * 2;
  const blocked = () => Boolean(file.info().recoverable || file.info().stale_journal);
  return (
    <View testID="large-file" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ ...bar(), backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text testID="large-file-position" style={{ color: colors.muted, fontSize: fontSize.sm, flex: 1 }}>
          {`${file.position()}${file.info().dirty ? " · unsaved" : ""}`}
        </Text>
        <Input
          testID="large-file-line"
          placeholder="Go to line"
          autoCorrect={false}
          value={lineQuery()}
          disabled={file.info().lines === undefined}
          onChange={({ value }) => lineQuery.set(value.replace(/[^0-9]/g, ""))}
          onSubmit={() => {
            const line = Number(lineQuery());
            if (line > 0) perform(file.goToLine(line));
          }}
          style={field()}
        />
        <Input
          testID="large-file-find"
          placeholder="Find"
          autoCorrect={false} autoCapitalize="none"
          value={findQuery()}
          onChange={({ value }) => {
            findQuery.set(value);
            file.resetSearch();
          }}
          onSubmit={() => perform(file.find(findQuery()))}
          style={field()}
        />
        <IconButton testID="large-file-find-previous" icon="chevron-up" label={t("ui.previousMatch")} size={layout.controlSm} iconSize={layout.iconSm} disabled={!findQuery()} onPress={() => perform(file.find(findQuery(), true))} />
        <IconButton testID="large-file-find-next" icon="chevron-down" label={t("ui.nextMatch")} size={layout.controlSm} iconSize={layout.iconSm} disabled={!findQuery()} onPress={() => perform(file.find(findQuery()))} />
        <If when={file.searchStatus()}>
          <Text testID="large-file-search-status" style={{ color: colors.muted, fontSize: fontSize.sm }}>{file.searchStatus()}</Text>
        </If>
        <IconButton testID="large-file-save" icon="save" label={t("menu.save")} color={file.info().dirty && !blocked() ? colors.primary : undefined} disabled={!file.info().dirty || blocked()} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => perform(file.save())} />
      </View>
      <If when={file.info().recoverable}>
        <View testID="large-file-recovery" style={{ ...bar(), backgroundColor: colors.warningBg }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
            {`This file has ${file.info().recoverable} unsaved ${file.info().recoverable === 1 ? "edit" : "edits"} from an earlier session.`}
          </Text>
          <Button testID="large-file-recover" accessibilityLabel="Recover edits" onPress={() => perform(file.recover())} style={button()}><Text style={accent()}>Recover</Text></Button>
          <Button testID="large-file-discard" accessibilityLabel="Discard edits" onPress={() => perform(file.discard())} style={button()}><Text style={accent()}>Discard</Text></Button>
        </View>
      </If>
      <If when={file.info().stale_journal}>
        <View testID="large-file-stale" style={{ ...bar(), backgroundColor: colors.warningBg }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>Unsaved edits from an earlier session no longer fit this file, which changed since.</Text>
          <Button testID="large-file-discard" accessibilityLabel="Discard edits" onPress={() => perform(file.discard())} style={button()}><Text style={accent()}>Discard</Text></Button>
        </View>
      </If>
      <If when={file.lossy() || file.info().read_only}>
        <View testID="large-file-readonly" style={{ ...bar(), backgroundColor: colors.warningBg }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>
            {file.lossy() ? "This part of the file is not UTF-8, so it is shown read-only." : "This file is read-only."}
          </Text>
        </View>
      </If>
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        <View testID="large-file-numbers" aria-hidden={true} style={{ width: gutter(), overflow: "hidden" }}>
          <If when={file.numbers()}>
            <View style={{ position: "absolute", top: file.numbers()!.top, right: space.snug, alignItems: "flex-end" }}>
              <Each of={Array.from({ length: file.numbers()!.count }, (_, index) => file.numbers()!.first + index)}>
                {(number) => <Text style={{ height: props.lineHeight, lineHeight: props.lineHeight, color: colors.subtle, fontFamily: font.mono, fontSize: props.fontSize }}>{String(number())}</Text>}
              </Each>
            </View>
          </If>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Editor
            testID="large-file-view"
            ref={(editor) => file.setRef(editor)}
            value={file.text()}
            language={props.language}
            fontFamily={font.mono}
            fontSize={props.fontSize}
            lineHeight={props.lineHeight}
            lineNumbers={false}
            softWrap={false}
            readOnly={blocked() || file.lossy()}
            onChange={({ value }) => file.changed(value)}
            onSelectionChange={({ selections }) => {
              const head = selections[selections.length - 1]?.head;
              const start = file.startLine();
              if (head && start !== null) props.onCaret?.(start + head.line + 1, head.column + 1);
            }}
            onScroll={(event) => file.scrolled(event)}
            style={{ flex: 1, minHeight: 0 }}
          />
        </View>
      </View>
    </View>
  );
}
