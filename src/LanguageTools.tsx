import { Overlay, Scroll, Text, View, cleanup, signal } from "nsh";
import {
  Button,
  Input,
  type EditorCompletionAcceptEvent,
  type EditorCompletionItem,
  type EditorCompletionKind,
  type EditorCompletionRequest,
  type EditorDefinitionRequest,
  type EditorDiagnostic,
  type EditorEdit,
  type EditorHoverEvent,
  type EditorPosition,
  type EditorRange,
  type EditorSelection,
} from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import type { FileEditorState } from "./FileEditor";
import { isDisconnectError } from "./session";
import { IconButton } from "./Icon";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import type { Bounds } from "nsh/types";

type Feature = "diagnostics" | "hover" | "completion" | "signature_help" | "definition" | "formatting";
type Server = { name: string; error: string | null; result: unknown };
type Reply = { revision: number; servers: Server[] };
type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Markup = { value: string };
type RelatedInfo = { location?: { uri?: string; range?: Range }; message?: string };
type Diagnostic = {
  range: Range;
  message: string;
  source?: string;
  severity?: number;
  code?: string | number;
  relatedInformation?: RelatedInfo[];
};
type TextEdit = { range?: Range; replace?: Range; insert?: Range; newText: string };
type CompletionDefaults = { editRange?: Range | { insert?: Range; replace?: Range }; insertTextFormat?: number };
type Completion = {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | Markup;
  insertText?: string;
  filterText?: string;
  sortText?: string;
  textEdit?: TextEdit;
  insertTextFormat?: number;
  additionalTextEdits?: TextEdit[];
};
type CompletionList = { items?: Completion[]; isIncomplete?: boolean; itemDefaults?: CompletionDefaults };
type ParameterInfo = { label: string | [number, number]; documentation?: string | Markup };
type SignatureInfo = {
  label: string;
  documentation?: string | Markup;
  parameters?: ParameterInfo[];
  activeParameter?: number;
};
type SignatureHelpPayload = {
  signatures?: SignatureInfo[];
  activeSignature?: number;
  activeParameter?: number;
};
type StoredCompletion = { primaryStart: Position; primaryEnd: Position; additionalTextEdits: TextEdit[] };
type SignatureView = {
  label: string;
  prefix: string;
  active: string;
  suffix: string;
  paramDoc: string;
  sigDoc: string;
  index: number;
  count: number;
};
type Definition = { uri?: string; range?: Range; targetUri?: string; targetSelectionRange?: Range };
export type WorkspaceProblemRelated = { uri: string; pathLabel: string; line: number; column: number; message: string };
export type WorkspaceProblem = { path: string; item: EditorDiagnostic; related: WorkspaceProblemRelated[] };
export type ProblemsScope = "workspace" | "file";

const aliases: Record<string, string> = { py: "python", pyi: "python", rs: "rust", js: "javascript", jsx: "javascriptreact", ts: "typescript", tsx: "typescriptreact", md: "markdown", yml: "yaml", sh: "shellscript", cs: "csharp", cpp: "cpp", hpp: "cpp" };
const languageNames: Record<string, string> = {
  rust: "Rust",
  typescript: "TypeScript",
  typescriptreact: "TypeScript React",
  javascript: "JavaScript",
  javascriptreact: "JavaScript React",
  python: "Python",
  markdown: "Markdown",
  json: "JSON",
  jsonc: "JSON",
  yaml: "YAML",
  toml: "TOML",
  shellscript: "Shell",
  csharp: "C#",
  cpp: "C++",
  c: "C",
  go: "Go",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  svg: "SVG",
  sql: "SQL",
  zig: "Zig",
  ruby: "Ruby",
  swift: "Swift",
  plaintext: "Plain Text",
};
const severities = ["error", "warning", "info", "hint"] as const;
const linkStyle = { color: colors.primary, fontSize: fontSize.sm };
const completionKinds: ReadonlyArray<EditorCompletionKind | undefined> = [
  undefined,
  "text", "method", "function", "constructor", "field", "variable", "class",
  "interface", "module", "property", "unit", "value", "enum", "keyword",
  "snippet", "color", "file", "reference", "folder", "enumMember",
  "constant", "struct", "event", "operator", "typeParameter",
];

function lineOffsets(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function posToOffset(text: string, pos: Position): number | null {
  const starts = lineOffsets(text);
  if (pos.line < 0 || pos.line >= starts.length) return null;
  const start = starts[pos.line]!;
  const end = pos.line + 1 < starts.length ? starts[pos.line + 1]! - 1 : text.length;
  if (pos.character < 0 || pos.character > end - start) return null;
  return start + pos.character;
}

function offsetToPos(text: string, offset: number): EditorPosition {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const starts = lineOffsets(text);
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= clamped) low = mid;
    else high = mid - 1;
  }
  return { line: low, column: clamped - starts[low]! };
}

/** Scans backwards to determine whether an unclosed call parenthesis encloses `offset`. */
function hasEnclosingOpenParen(text: string, offset: number): boolean {
  const limit = Math.max(0, offset - 2000);
  let depth = 0;
  for (let index = Math.min(offset, text.length) - 1; index >= limit; index--) {
    const ch = text[index];
    if (ch === ")") depth++;
    else if (ch === "(") {
      if (depth === 0) return true;
      depth--;
    }
  }
  return false;
}

function completionItemKey(item: EditorCompletionItem): string {
  const r = item.range;
  const rangeKey = r ? `${r.start.line}:${r.start.column}-${r.end.line}:${r.end.column}` : "";
  return [
    item.label,
    item.kind ?? "",
    item.detail ?? "",
    item.insertText ?? "",
    item.filterText ?? "",
    item.sortText ?? "",
    rangeKey,
  ].join("\0");
}

function buildSignatureView(help: SignatureHelpPayload, activeIndex: number): SignatureView | null {
  const signatures = Array.isArray(help.signatures)
    ? help.signatures.filter((sig) => typeof sig?.label === "string")
    : [];
  if (!signatures.length) return null;
  const index = Math.max(0, Math.min(activeIndex, signatures.length - 1));
  const signature = signatures[index]!;
  const label = signature.label;
  const params = Array.isArray(signature.parameters) ? signature.parameters : [];
  const rawParam = signature.activeParameter ?? help.activeParameter ?? 0;
  const activeParam = rawParam >= 0 && rawParam < params.length ? params[rawParam] : undefined;
  let span: [number, number] | null = null;
  if (activeParam) {
    if (Array.isArray(activeParam.label) && activeParam.label.length === 2) {
      const start = Math.max(0, Math.min(Number(activeParam.label[0]), label.length));
      const end = Math.max(start, Math.min(Number(activeParam.label[1]), label.length));
      if (Number.isFinite(start) && Number.isFinite(end)) span = [start, end];
    } else if (typeof activeParam.label === "string" && activeParam.label) {
      const paren = label.indexOf("(");
      let start = label.indexOf(activeParam.label, paren >= 0 ? paren + 1 : 0);
      if (start < 0) start = label.indexOf(activeParam.label);
      if (start >= 0) span = [start, start + activeParam.label.length];
    }
  }
  return {
    label,
    prefix: span ? label.slice(0, span[0]) : label,
    active: span ? label.slice(span[0], span[1]) : "",
    suffix: span ? label.slice(span[1]) : "",
    paramDoc: docText(activeParam?.documentation),
    sigDoc: docText(signature.documentation),
    index,
    count: signatures.length,
  };
}


export function language(path: string) {
  const ext = path.split("/").pop()?.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase();
  return ext ? aliases[ext] ?? ext : null;
}

/** Returns a human-readable language label for the status bar. */
export function languageLabel(path: string | null | undefined): string {
  if (!path) return "Plain Text";
  const id = language(path);
  if (!id) return "Plain Text";
  return languageNames[id] ?? id.toUpperCase();
}

function range(value: Range | undefined): EditorRange | undefined {
  if (!value?.start || !value.end) return;
  return { start: { line: value.start.line, column: value.start.character }, end: { line: value.end.line, column: value.end.character } };
}

function docText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(docText).filter(Boolean).join("\n\n");
  if (value && typeof value === "object" && "value" in value && typeof value.value === "string") return value.value;
  return "";
}

function parseRelated(items: RelatedInfo[] | undefined): WorkspaceProblemRelated[] {
  if (!Array.isArray(items)) return [];
  const parsed: WorkspaceProblemRelated[] = [];
  for (const rel of items.slice(0, 10)) {
    const uri = rel?.location?.uri;
    const locRange = range(rel?.location?.range);
    if (!uri || !locRange || typeof rel.message !== "string") continue;
    const pathLabel = uri.startsWith("file://")
      ? decodeURIComponent(uri.replace(/^file:\/\/(?:localhost)?/, "")).split("/").slice(-2).join("/")
      : uri;
    parsed.push({
      uri,
      pathLabel,
      line: locRange.start.line,
      column: locRange.start.column,
      message: rel.message,
    });
  }
  return parsed;
}

function convertDiagnostic(raw: Diagnostic, fallbackSource: string): { item: EditorDiagnostic; related: WorkspaceProblemRelated[] } | undefined {
  const location = range(raw.range);
  if (!location || typeof raw.message !== "string") return;
  const related = parseRelated(raw.relatedInformation);
  const item: EditorDiagnostic = {
    range: location,
    message: raw.message,
    source: raw.source ?? fallbackSource,
    code: raw.code === undefined ? null : String(raw.code),
    severity: severities[(raw.severity ?? 1) - 1] ?? "error",
    relatedInformation: related.length
      ? related.map((entry) => ({
          location: {
            uri: entry.uri,
            range: { start: { line: entry.line, column: entry.column }, end: { line: entry.line, column: entry.column } },
          },
          message: entry.message,
        }))
      : undefined,
  };
  return { item, related };
}

export function createLanguageTools(editor: FileEditorState, onError: (failure: unknown) => void) {
  const problems = signal(false);
  const errorsOnly = signal(false);
  const scope = signal<ProblemsScope>("workspace");
  const filterText = signal("");
  const diagnostics = signal<{ path: string; revision: number; problems: WorkspaceProblem[]; errors: string[] } | null>(null);
  const workspaceReports = signal<Array<{ path: string; revision: number | null; problems: WorkspaceProblem[] }>>([]);
  const hoverCard = signal<{ path: string; text: string; bounds: Bounds } | null>(null);
  const signatureHelp = signal<{
    path: string;
    help: SignatureHelpPayload;
    activeSignature: number;
    bounds: Bounds | null;
    cursor: EditorPosition;
  } | null>(null);
  const completionSessions = new Map<string, { originalText: string; items: Map<string, StoredCompletion> }>();
  let tooltipSequence = 0;
  let completionSequence = 0;
  let signatureSequence = 0;
  let completionTimer: number | undefined;
  let signatureTimer: number | undefined;
  let pollTimer: number | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    clearTimeout(completionTimer);
    clearTimeout(signatureTimer);
    clearTimeout(pollTimer);
  });

  async function call(path: string, feature: Feature, position?: EditorPosition) {
    const id = language(path);
    if (!id || editor.selected() !== path) return;
    const file = await editor.synchronize(path);
    if (!file || disposed || editor.selected() !== path) return;
    const response: Reply = JSON.parse(await WorkspaceHost.lspRequest(path, id, file.revision, feature, position?.line ?? null, position?.column ?? null));
    const current = editor.active();
    if (!disposed && current?.path === path && current.revision === response.revision && current.value === file.value) return response;
  }

  function items(path: string): EditorDiagnostic[] {
    const output = diagnostics();
    const file = editor.active();
    return output?.path === path && file?.revision === output.revision && file.value === file.text
      ? output.problems.map((entry) => entry.item)
      : [];
  }

  function allProblems(): WorkspaceProblem[] {
    const reports = workspaceReports();
    const active = editor.selected();
    if (scope() === "file") {
      if (!active) return [];
      const activeOutput = diagnostics();
      if (activeOutput?.path === active) {
        const file = editor.active();
        if (file && file.revision === activeOutput.revision && file.value === file.text) {
          return activeOutput.problems;
        }
      }
      return reports.filter((report) => report.path === active).flatMap((report) => report.problems);
    }
    const merged = reports.flatMap((report) => report.problems);
    if (active && !reports.some((report) => report.path === active)) {
      const activeOutput = diagnostics();
      const file = editor.active();
      if (activeOutput?.path === active && file && file.revision === activeOutput.revision && file.value === file.text) {
        merged.push(...activeOutput.problems);
      }
    }
    return merged;
  }

  async function collect() {
    if (!editor.connected()) return;
    const file = editor.active();
    if (file && language(file.path) && file.value === file.text && !file.stale) {
      const result = await call(file.path, "diagnostics");
      if (result) {
        const list: WorkspaceProblem[] = [];
        const errors: string[] = [];
        for (const server of result.servers) {
          if (server.error) errors.push(`${server.name}: ${server.error}`);
          if (!Array.isArray(server.result)) continue;
          for (const raw of (server.result as Diagnostic[]).slice(0, 200)) {
            const converted = convertDiagnostic(raw, server.name);
            if (converted) list.push({ path: file.path, ...converted });
          }
        }
        const next = { path: file.path, revision: result.revision, problems: list, errors };
        if (JSON.stringify(diagnostics()) !== JSON.stringify(next)) diagnostics.set(next);
      }
    }
    const workspace: { reports: Array<{ path: string; server: string; revision: number | null; items: Diagnostic[] }> } =
      JSON.parse(await WorkspaceHost.lspWorkspaceDiagnostics());
    if (disposed) return;
    const nextReports = workspace.reports.flatMap((report) => {
      const current = editor.files().find((entry) => entry.path === report.path);
      if (current && (current.stale || current.value !== current.text || (report.revision !== null && current.revision !== report.revision))) {
        return [];
      }
      const list = (Array.isArray(report.items) ? report.items : [])
        .slice(0, 200)
        .flatMap((raw) => {
          const converted = convertDiagnostic(raw, report.server);
          return converted ? [{ path: report.path, ...converted }] : [];
        });
      return [{ path: report.path, revision: report.revision, problems: list }];
    });
    if (JSON.stringify(workspaceReports()) !== JSON.stringify(nextReports)) {
      workspaceReports.set(nextReports);
    }
  }

  function poll() {
    if (disposed) return;
    pollTimer = setTimeout(async () => {
      try { await collect(); }
      catch (failure) {
        if (isDisconnectError(failure)) {
          onError(failure);
          return;
        }
        const file = editor.active();
        if (file && !String(failure).includes("stale")) diagnostics.set({ path: file.path, revision: file.revision, problems: [], errors: [String(failure)] });
      }
      finally { poll(); }
    }, 900);
  }
  poll();

  function clearHover() { tooltipSequence++; hoverCard.set(null); }

  async function hover(path: string, event: EditorHoverEvent) {
    const sequence = ++tooltipSequence;
    try {
      const reply = await call(path, "hover", event.position);
      if (sequence !== tooltipSequence || !reply) return;
      const contents = reply.servers.map(({ result }) => docText((result as { contents?: unknown } | null)?.contents)).filter(Boolean);
      if (contents.length) hoverCard.set({ path, text: contents.join("\n\n").slice(0, 5000), bounds: event.pageBounds });
    } catch { /* A newer edit or hover supersedes this request. */ }
  }

  function clearSignatureHelp() {
    signatureSequence++;
    clearTimeout(signatureTimer);
    signatureHelp.set(null);
  }

  async function requestSignatureHelp(path: string, positionOverride?: EditorPosition) {
    const sequence = ++signatureSequence;
    try {
      const ref = editor.refs.get(path);
      const pos = positionOverride ?? (await ref?.selections())?.slice(-1)[0]?.head;
      if (!pos || sequence !== signatureSequence || disposed || editor.selected() !== path) return;
      const reply = await call(path, "signature_help", pos);
      if (sequence !== signatureSequence || !reply || disposed || editor.selected() !== path) return;
      const match = reply.servers
        .map((server) => server.result as SignatureHelpPayload | null)
        .find((result) => Array.isArray(result?.signatures) && result.signatures.some((sig) => typeof sig?.label === "string"));
      if (!match || !match.signatures?.length) {
        signatureHelp.set(null);
        return;
      }
      const bounds = (await ref?.caretBounds())?.pageBounds ?? null;
      if (sequence !== signatureSequence || disposed || editor.selected() !== path) return;
      const maxIndex = match.signatures.length - 1;
      const activeSignature = Math.max(0, Math.min(match.activeSignature ?? 0, maxIndex));
      signatureHelp.set({ path, help: match, activeSignature, bounds, cursor: pos });
    } catch { /* A newer edit or dismissal supersedes this signature request. */ }
  }

  async function triggerSignatureHelp() {
    const path = editor.selected();
    if (!path) return;
    await requestSignatureHelp(path);
  }

  function cycleSignature(delta: number) {
    const current = signatureHelp();
    const total = current?.help.signatures?.length ?? 0;
    if (!current || total <= 1) return;
    const next = (current.activeSignature + delta + total) % total;
    signatureHelp.set({ ...current, activeSignature: next });
    editor.refs.get(current.path)?.focus();
  }

  function onTextChange(path: string, previous: string, next: string) {
    if (previous === next || editor.selected() !== path) return;
    let prefix = 0;
    const minLen = Math.min(previous.length, next.length);
    while (prefix < minLen && previous[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < previous.length - prefix
      && suffix < next.length - prefix
      && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
    ) {
      suffix++;
    }
    const inserted = next.slice(prefix, next.length - suffix);
    const approxOffset = prefix + inserted.length;
    const triggerChar = inserted.includes("(") || inserted.includes(",");
    if (triggerChar) {
      clearTimeout(signatureTimer);
      signatureTimer = setTimeout(async () => {
        const ref = editor.refs.get(path);
        const caret = (await ref?.selections())?.slice(-1)[0]?.head ?? offsetToPos(next, approxOffset);
        void requestSignatureHelp(path, caret);
      }, 0);
      return;
    }
    if (signatureHelp()?.path === path) {
      clearTimeout(signatureTimer);
      signatureTimer = setTimeout(async () => {
        const currentText = editor.files().find((entry) => entry.path === path)?.value ?? next;
        const ref = editor.refs.get(path);
        const caret = (await ref?.selections())?.slice(-1)[0]?.head ?? offsetToPos(currentText, approxOffset);
        const offset = posToOffset(currentText, { line: caret.line, character: caret.column });
        if (offset === null || !hasEnclosingOpenParen(currentText, offset)) clearSignatureHelp();
        else void requestSignatureHelp(path, caret);
      }, 50);
    }
  }

  function onSelectionChange(path: string, selections: EditorSelection[]) {
    const current = signatureHelp();
    if (!current || current.path !== path) return;
    const head = selections.slice(-1)[0]?.head;
    if (!head) { clearSignatureHelp(); return; }
    if (head.line === current.cursor.line && head.column === current.cursor.column) return;
    const text = editor.files().find((entry) => entry.path === path)?.value;
    const offset = text !== undefined ? posToOffset(text, { line: head.line, character: head.column }) : null;
    if (offset === null || !hasEnclosingOpenParen(text!, offset)) {
      clearSignatureHelp();
      return;
    }
    clearTimeout(signatureTimer);
    signatureTimer = setTimeout(() => { void requestSignatureHelp(path, head); }, 60);
  }

  function completion(path: string, event: EditorCompletionRequest) {
    const sequence = ++completionSequence;
    clearTimeout(completionTimer);
    completionTimer = setTimeout(async () => {
      try {
        const reply = await call(path, "completion", event.position);
        if (sequence !== completionSequence || !reply) return;
        const originalText = editor.active()?.path === path ? editor.active()!.value : "";
        const queryStartPos = offsetToPos(originalText, event.queryStart);
        const choices: EditorCompletionItem[] = [];
        const stored = new Map<string, StoredCompletion>();
        let incomplete = false;
        for (const server of reply.servers) {
          const result = server.result as Completion[] | CompletionList | null;
          if (!result) continue;
          const defaults = !Array.isArray(result) ? result.itemDefaults : undefined;
          if (!Array.isArray(result)) incomplete ||= !!result.isIncomplete;
          for (const item of (Array.isArray(result) ? result : result.items ?? []).slice(0, 100)) {
            if (typeof item.label !== "string") continue;
            const format = item.insertTextFormat ?? defaults?.insertTextFormat;
            const defaultRange = defaults?.editRange && ("start" in defaults.editRange
              ? defaults.editRange
              : defaults.editRange.replace ?? defaults.editRange.insert);
            const primaryRangeRaw = item.textEdit?.replace ?? item.textEdit?.range ?? item.textEdit?.insert ?? defaultRange;
            const mappedRange = range(primaryRangeRaw);
            const baseKind = typeof item.kind === "number" ? completionKinds[item.kind] : undefined;
            const kind: EditorCompletionKind | undefined = format === 2 ? "snippet" : baseKind;
            const insertText = item.textEdit?.newText ?? item.insertText ?? undefined;
            const choice: EditorCompletionItem = {
              label: item.label,
              kind,
              detail: item.detail,
              documentation: docText(item.documentation),
              insertText,
              filterText: item.filterText,
              sortText: item.sortText,
              range: mappedRange,
            };
            choices.push(choice);
            const additionalTextEdits = Array.isArray(item.additionalTextEdits)
              ? item.additionalTextEdits.filter((edit) => edit?.range && typeof edit.newText === "string")
              : [];
            if (additionalTextEdits.length) {
              stored.set(completionItemKey(choice), {
                primaryStart: mappedRange
                  ? { line: mappedRange.start.line, character: mappedRange.start.column }
                  : { line: queryStartPos.line, character: queryStartPos.column },
                primaryEnd: mappedRange
                  ? { line: mappedRange.end.line, character: mappedRange.end.column }
                  : { line: event.position.line, character: event.position.column },
                additionalTextEdits,
              });
            }
          }
        }
        if (stored.size) completionSessions.set(path, { originalText, items: stored });
        else completionSessions.delete(path);
        editor.refs.get(path)?.presentCompletions(event.id, choices, incomplete);
      } catch { /* A stale or unavailable completion is left empty. */ }
    }, event.trigger === "invoked" ? 0 : 100);
  }

  async function acceptCompletion(path: string, event: EditorCompletionAcceptEvent) {
    const session = completionSessions.get(path);
    const key = completionItemKey(event.item);
    const entry = session?.items.get(key);
    if (!session || !entry?.additionalTextEdits.length) return;
    session.items.delete(key);
    try {
      const ref = editor.refs.get(path);
      const currentText = (ref ? await ref.value() : undefined) ?? editor.files().find((file) => file.path === path)?.value;
      if (currentText === undefined) return;
      const origStart = posToOffset(session.originalText, entry.primaryStart);
      const origEnd = posToOffset(session.originalText, entry.primaryEnd);
      if (origStart === null || origEnd === null || origStart > origEnd) {
        throw new Error("Completion primary range was out of bounds");
      }
      const prefix = session.originalText.slice(0, origStart);
      const tail = session.originalText.slice(origEnd);
      if (!currentText.startsWith(prefix) || currentText.length < origStart + tail.length || !currentText.endsWith(tail)) {
        throw new Error("Document changed before additional completion edits could apply");
      }
      const tailShift = (currentText.length - tail.length) - origEnd;
      const mapped = entry.additionalTextEdits.map((edit, order) => {
        const s = posToOffset(session.originalText, edit.range!.start);
        const e = posToOffset(session.originalText, edit.range!.end);
        if (s === null || e === null || s > e) throw new Error("Completion additional edit had an invalid range");
        if (e <= origStart) return { start: s, end: e, text: edit.newText, order };
        if (s >= origEnd) return { start: s + tailShift, end: e + tailShift, text: edit.newText, order };
        throw new Error("Completion additional edit overlapped primary completion");
      });
      mapped.sort((a, b) => (b.start - a.start) || (b.end - a.end) || (a.order - b.order));
      let nextValue = currentText;
      let prevStart = nextValue.length;
      const editorEdits: EditorEdit[] = [];
      for (const edit of mapped) {
        if (edit.end > prevStart) throw new Error("Completion additional edits overlapped each other");
        const cleanText = edit.text.replace(/\r\n|\r/g, "\n");
        editorEdits.push({
          range: { start: offsetToPos(currentText, edit.start), end: offsetToPos(currentText, edit.end) },
          text: cleanText,
        });
        nextValue = nextValue.slice(0, edit.start) + cleanText + nextValue.slice(edit.end);
        prevStart = edit.start;
      }
      if (editorEdits.length && ref) {
        ref.edit(editorEdits);
        editor.edit(path, nextValue);
        await editor.synchronize(path);
        if (signatureHelp()?.path === path) void requestSignatureHelp(path);
      }
    } catch (failure) {
      onError(failure);
    }
  }

  async function definition(path: string, event: EditorDefinitionRequest) {
    try {
      const reply = await call(path, "definition", event.position);
      if (!reply) return;
      for (const server of reply.servers) {
        const result = server.result as Definition | Definition[] | null;
        for (const target of Array.isArray(result) ? result : result ? [result] : []) {
          const uri = target.targetUri ?? target.uri;
          const location = range(target.targetSelectionRange ?? target.range);
          if (!uri || !location) continue;
          try {
            const next = await WorkspaceHost.lspResolve(uri);
            if (editor.active()?.path !== path || editor.active()?.revision !== reply.revision) return;
            if (event.trigger === "hover") editor.refs.get(path)?.presentDefinitionLink(event.id, event.range);
            else await editor.open(next, { path: next, line: location.start.line + 1, column: location.start.column + 1 });
            return;
          } catch (failure) {
            if (event.trigger !== "hover") onError(failure);
          }
        }
      }
    } catch (failure) {
      if (event.trigger !== "hover") onError(failure);
    }
  }

  return {
    items,
    allProblems,
    hover,
    hoverCard,
    clearHover,
    signatureHelp,
    clearSignatureHelp,
    triggerSignatureHelp,
    cycleSignature,
    onTextChange,
    onSelectionChange,
    completion,
    acceptCompletion,
    definition,
    problems,
    errorsOnly,
    scope,
    filterText,
    diagnostics,
    workspaceReports,
    onError,
  };
}

export function LanguagePanels(props: { tools: ReturnType<typeof createLanguageTools>; editor: FileEditorState }) {
  const { tools, editor } = props;
  const rows = () => {
    const q = tools.filterText().trim().toLowerCase();
    return tools.allProblems().filter(({ path, item, related }) => {
      if (tools.errorsOnly() && item.severity !== "error") return false;
      if (!q) return true;
      return (
        path.toLowerCase().includes(q)
        || item.message.toLowerCase().includes(q)
        || (item.source ?? "").toLowerCase().includes(q)
        || (item.code ?? "").toLowerCase().includes(q)
        || related.some((rel) => rel.message.toLowerCase().includes(q) || rel.pathLabel.toLowerCase().includes(q))
      );
    });
  };
  const errors = () => tools.diagnostics()?.path === editor.selected() ? tools.diagnostics()?.errors ?? [] : [];
  const hover = () => tools.hoverCard()?.path === editor.selected() ? tools.hoverCard() : null;
  const sigState = () => tools.signatureHelp()?.path === editor.selected() ? tools.signatureHelp() : null;
  const sigView = () => {
    const current = sigState();
    return current ? buildSignatureView(current.help, current.activeSignature) : null;
  };

  async function jumpRelated(rel: WorkspaceProblemRelated) {
    try {
      const target = rel.uri.startsWith("file://") ? await WorkspaceHost.lspResolve(rel.uri) : rel.uri;
      await editor.open(target, { path: target, line: rel.line + 1, column: rel.column + 1 });
    } catch (failure) {
      tools.onError(failure);
    }
  }

  return (
    <>
      <If when={tools.problems()}>
        <View testID="problems-panel" style={{ maxHeight: 195, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: space.cozy, gap: space.base }}>
            <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>
              Problems{rows().length ? ` (${rows().length})` : ""}
            </Text>
            <Input
              testID="problems-filter"
              value={tools.filterText()}
              placeholder="Filter problems…"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => tools.filterText.set(value)}
              style={{ flex: 1, minWidth: 100, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.base, paddingVertical: space.tight, backgroundColor: colors.background, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
            />
            <Button testID="problems-scope" onPress={() => tools.scope.set(tools.scope() === "workspace" ? "file" : "workspace")}>
              <Text style={linkStyle}>{tools.scope() === "workspace" ? "All files" : "Current file"}</Text>
            </Button>
            <Button testID="filter-problems" onPress={() => tools.errorsOnly.set(!tools.errorsOnly())}>
              <Text style={linkStyle}>{tools.errorsOnly() ? "Errors only" : "All severities"}</Text>
            </Button>
            <IconButton testID="close-problems" icon="x" label="Close problems" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => tools.problems.set(false)} />
          </View>
          <Scroll style={{ minHeight: 0 }}>
            <If when={!rows().length && !errors().length}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>No problems reported</Text>
            </If>
            <Each of={errors()}>{(error) => <Text style={{ color: colors.destructive, fontSize: fontSize.sm, padding: space.snug }}>{error()}</Text>}</Each>
            <Each of={rows()}>
              {(entry) => (
                <View style={{ paddingHorizontal: space.snug, paddingVertical: space.tight }}>
                  <Button onPress={() => {
                    const { path, item } = entry();
                    void editor.open(path, { path, line: item.range.start.line + 1, column: item.range.start.column + 1 }).catch(tools.onError);
                  }} style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, padding: space.tight }}>
                    <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>{entry().path}</Text>
                    <Text style={{ color: entry().item.severity === "error" ? colors.destructive : colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
                      {entry().item.range.start.line + 1}:{entry().item.range.start.column + 1} {entry().item.message} · {entry().item.source}
                    </Text>
                  </Button>
                  <Each of={entry().related}>
                    {(rel) => (
                      <Button onPress={() => { void jumpRelated(rel()); }} style={{ paddingLeft: space.group, paddingVertical: space.tight }}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                          ↳ {rel().pathLabel}:{rel().line + 1}:{rel().column + 1} {rel().message}
                        </Text>
                      </Button>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </If>
      <If when={hover()}>
        <Overlay anchor={hover()?.bounds} offset={4} margin={8} align="start" style={{ width: 360, maxHeight: 185, padding: space.base, backgroundColor: colors.elevated, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
          <Scroll><Text testID="lsp-hover" style={{ color: colors.foreground, fontFamily: font.mono, fontSize: fontSize.sm }}>{hover()?.text}</Text></Scroll>
        </Overlay>
      </If>
      <If when={sigView()}>
        <Overlay
          anchor={sigState()?.bounds ?? undefined}
          placement="top"
          offset={4}
          margin={8}
          align="start"
          onCancel={tools.clearSignatureHelp}
          onPressOutside={tools.clearSignatureHelp}
          style={{ width: 420, maxHeight: 195, padding: space.base, backgroundColor: colors.elevated, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}
        >
          <View testID="lsp-signature-help" style={{ gap: space.cozy }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.cozy }}>
              <Text testID="lsp-signature-label" style={{ flex: 1, color: colors.foreground, fontFamily: font.mono, fontSize: fontSize.sm }}>
                {sigView()!.prefix}
                <If when={sigView()!.active}>
                  <Text testID="lsp-signature-active-param" style={{ color: colors.primary, fontWeight: 700, textDecorationLine: "underline" }}>
                    {sigView()!.active}
                  </Text>
                </If>
                {sigView()!.suffix}
              </Text>
              <If when={sigView()!.count > 1}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
                  <Button testID="lsp-signature-prev" onPress={() => tools.cycleSignature(-1)}>
                    <Text style={linkStyle}>▲</Text>
                  </Button>
                  <Text testID="lsp-signature-counter" style={{ color: colors.muted, fontSize: fontSize.label }}>
                    {sigView()!.index + 1}/{sigView()!.count}
                  </Text>
                  <Button testID="lsp-signature-next" onPress={() => tools.cycleSignature(1)}>
                    <Text style={linkStyle}>▼</Text>
                  </Button>
                </View>
              </If>
            </View>
            <If when={sigView()!.active || sigView()!.paramDoc}>
              <Text testID="lsp-signature-param-doc" style={{ color: colors.primary, fontSize: fontSize.label }}>
                {sigView()!.active}{sigView()!.active && sigView()!.paramDoc ? ": " : ""}{sigView()!.paramDoc}
              </Text>
            </If>
            <If when={sigView()!.sigDoc}>
              <Scroll style={{ maxHeight: 80 }}>
                <Text testID="lsp-signature-doc" style={{ color: colors.muted, fontSize: fontSize.label }}>{sigView()!.sigDoc}</Text>
              </Scroll>
            </If>
          </View>
        </Overlay>
      </If>
    </>
  );
}
