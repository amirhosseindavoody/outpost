import { Overlay, Scroll, Text, View, cleanup, effect, keymap, signal } from "nsh";
import {
  Button,
  DiffView,
  Input,
  type EditorCodeActionRequest,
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
import { isUntitledPath, type BufferRevision, type FileEditorState, type WorkspaceEditBufferUpdate } from "./FileEditor";
import { isVirtualBufferPath } from "./clientCommands";
import { isDisconnectError } from "./session";
import { watchWorkspaceEvents, workspaceEventsAvailable, type LspInstallStatus } from "./workspaceEvents";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import type { Bounds } from "nsh/types";

import type { SymbolPaletteItem } from "./CommandPalette";
import { parseHoverMarkdown, type HoverSpan } from "./hoverMarkdown";
import { editorLanguageHint, languageIdForHint, languageLabelFor, type LanguageContext } from "./languages";

type Feature =
  | "diagnostics"
  | "hover"
  | "completion"
  | "signature_help"
  | "definition"
  | "references"
  | "implementation"
  | "document_symbols"
  | "formatting";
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
  tags?: number[];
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
type Definition = { uri?: string; range?: Range; targetUri?: string; targetSelectionRange?: Range; targetRange?: Range };
type DocumentSymbol = {
  name?: string;
  detail?: string;
  kind?: number;
  range?: Range;
  selectionRange?: Range;
  children?: DocumentSymbol[];
};
type SymbolInformation = {
  name?: string;
  kind?: number;
  containerName?: string;
  location?: { uri?: string; range?: Range };
};

/** Delay that folds bursts of changes into one diagnostics refresh. */
const refreshDebounceMs = 100;

export type LocationEntry = {
  uri: string;
  path: string | null;
  displayPath: string;
  line: number;
  column: number;
  server: string;
};
export type WorkspaceProblemRelated = { uri: string; pathLabel: string; line: number; column: number; message: string };
export type WorkspaceProblem = { path: string; server: string; item: EditorDiagnostic; related: WorkspaceProblemRelated[]; raw: Diagnostic };
export type ProblemsScope = "workspace" | "file";
export type LspServerState = "stopped" | "running" | "restarting" | "error";
export type LspServerAction = "start" | "stop" | "restart";
export type LspServerInfo = {
  name: string;
  command: string;
  languages: string[];
  features: string[];
  state: LspServerState;
  pid: number | null;
  last_error?: string | null;
  progress?: string | null;
  install?: LspInstallStatus;
  log_count: number;
};
export type LspLogEntry = {
  timestamp_secs: number;
  source: string;
  level: string;
  message: string;
};

type LspCommand = { title?: string; command: string; arguments?: unknown[] };
type LspCodeAction = {
  title?: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: { reason?: string };
  edit?: unknown;
  command?: LspCommand | string;
  arguments?: unknown[];
  data?: unknown;
};
type StoredCodeAction = {
  id: number;
  server: string;
  title: string;
  kind?: string;
  isPreferred: boolean;
  disabledReason?: string;
  raw: LspCodeAction;
};
export type WorkspaceEditFilePreview = {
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
type FollowUpCommand = { server: string; command: string; arguments: unknown[] };

const severities = ["error", "warning", "info", "hint"] as const;
const linkStyle = { color: colors.primary, fontSize: fontSize.sm };
const completionKinds: ReadonlyArray<EditorCompletionKind | undefined> = [
  undefined,
  "text", "method", "function", "constructor", "field", "variable", "class",
  "interface", "module", "property", "unit", "value", "enum", "keyword",
  "snippet", "color", "file", "reference", "folder", "enumMember",
  "constant", "struct", "event", "operator", "typeParameter",
];
const symbolKinds: ReadonlyArray<string> = [
  "Symbol",
  "File", "Module", "Namespace", "Package", "Class", "Method", "Property",
  "Field", "Constructor", "Enum", "Interface", "Function", "Variable",
  "Constant", "String", "Number", "Boolean", "Array", "Object", "Key",
  "Null", "EnumMember", "Struct", "Event", "Operator", "TypeParameter",
];

function symbolKindLabel(kind: number | undefined): string {
  return (typeof kind === "number" && symbolKinds[kind]) || "Symbol";
}

function displayUri(uri: string): string {
  if (uri.startsWith("file://")) {
    try {
      return decodeURIComponent(uri.replace(/^file:\/\/(?:localhost)?/, ""));
    } catch {
      return uri;
    }
  }
  return uri;
}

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

function replaceChangedLines(before: string, after: string): EditorEdit {
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let first = 0;
  let start = 0;
  while (first < oldLines.length && oldLines[first] === newLines[first]) {
    start += oldLines[first]!.length;
    first++;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  let end = before.length;
  while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    end -= oldLines[--oldEnd]!.length;
    newEnd--;
  }
  return {
    range: { start: offsetToPos(before, start), end: offsetToPos(before, end) },
    text: newLines.slice(first, newEnd).join(""),
  };
}

function wordAtPosition(text: string, pos: EditorPosition): string {
  const offset = posToOffset(text, { line: pos.line, character: pos.column });
  if (offset === null) return "";
  const isWord = (ch: string) => /[A-Za-z0-9_$]/.test(ch);
  let start = offset;
  let end = offset;
  if (start > 0 && !isWord(text[start] ?? "") && isWord(text[start - 1] ?? "")) {
    start--;
    end--;
  }
  while (start > 0 && isWord(text[start - 1] ?? "")) start--;
  while (end < text.length && isWord(text[end] ?? "")) end++;
  return text.slice(start, end);
}

function sliceLspRange(text: string, span: Range): string {
  const start = posToOffset(text, span.start);
  const end = posToOffset(text, span.end);
  if (start === null || end === null || end < start) return "";
  return text.slice(start, end);
}

function posCompare(aLine: number, aCol: number, bLine: number, bCol: number): number {
  return aLine !== bLine ? aLine - bLine : aCol - bCol;
}

function diagnosticOverlapsRange(diag: Range, selection: EditorRange): boolean {
  return posCompare(diag.end.line, diag.end.character, selection.start.line, selection.start.column) >= 0
    && posCompare(selection.end.line, selection.end.column, diag.start.line, diag.start.character) >= 0;
}

function parseFollowUpCommand(server: string, action: LspCodeAction): FollowUpCommand | undefined {
  if (typeof action.command === "string") {
    return {
      server,
      command: action.command,
      arguments: Array.isArray(action.arguments) ? action.arguments : [],
    };
  }
  if (action.command && typeof action.command === "object" && typeof action.command.command === "string") {
    return {
      server,
      command: action.command.command,
      arguments: Array.isArray(action.command.arguments) ? action.command.arguments : [],
    };
  }
  return undefined;
}

function errorMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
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


export function language(path: string, ctx?: LanguageContext) {
  return languageIdForHint(editorLanguageHint(path, ctx));
}

/** Returns a human-readable language label for the status bar. */
export function languageLabel(path: string | null | undefined, ctx?: LanguageContext): string {
  if (!path) return "Plain Text";
  return languageLabelFor(editorLanguageHint(path, ctx));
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
    if (typeof uri !== "string" || !locRange || typeof rel.message !== "string") continue;
    const pathLabel = uri.startsWith("file://")
      ? displayUri(uri).split("/").slice(-2).join("/")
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

function convertDiagnostic(raw: Diagnostic, fallbackSource: string): { item: EditorDiagnostic; related: WorkspaceProblemRelated[]; raw: Diagnostic } | undefined {
  const location = range(raw?.range);
  if (!location || typeof raw.message !== "string") return;
  const related = parseRelated(raw.relatedInformation);
  const item: EditorDiagnostic = {
    range: location,
    message: raw.message,
    source: raw.source ?? fallbackSource,
    code: raw.code === undefined ? null : String(raw.code),
    severity: severities[(raw.severity ?? 1) - 1] ?? "error",
    tags: Array.isArray(raw.tags)
      ? raw.tags.flatMap((tag) => tag === 1 ? ["unnecessary"] : tag === 2 ? ["deprecated"] : [])
      : undefined,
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
  return { item, related, raw };
}

export function createLanguageTools(
  editor: FileEditorState,
  onError: (failure: unknown) => void,
  options?: { onWorkspaceFilesMutated?: (paths: string[]) => void; trusted?: () => boolean },
) {
  const problems = signal(false);
  const errorsOnly = signal(false);
  const scope = signal<ProblemsScope>("workspace");
  const filterText = signal("");
  const serversOpen = signal(false);
  const serverStatuses = signal<LspServerInfo[]>([]);
  const installStatuses = signal<LspInstallStatus[]>([]);
  const selectedServerName = signal<string | null>(null);
  const serverLogs = signal<Record<string, LspLogEntry[]>>({});
  const serverBusy = signal<string | null>(null);
  const locationsPanel = signal<{ title: string; items: LocationEntry[]; emptyText: string } | null>(null);
  const locationsFilter = signal("");
  const diagnostics = signal<{ path: string; revision: number; problems: WorkspaceProblem[]; errors: string[] } | null>(null);
  const workspaceReports = signal<Array<{ path: string; server: string; revision: number | null; problems: WorkspaceProblem[] }>>([]);
  const hoverCard = signal<{ path: string; text: string; bounds: Bounds } | null>(null);
  const signatureHelp = signal<{
    path: string;
    help: SignatureHelpPayload;
    activeSignature: number;
    bounds: Bounds | null;
    cursor: EditorPosition;
  } | null>(null);
  const renamePrompt = signal<{
    path: string;
    language: string;
    revision: number;
    position: EditorPosition;
    initialName: string;
    value: string;
    submitting: boolean;
    error: string | null;
  } | null>(null);
  const codeActionsMenu = signal<{
    path: string;
    language: string;
    revision: number;
    actions: StoredCodeAction[];
    anchor: Bounds | null;
    snapshotRevisions: BufferRevision[];
    busy: boolean;
  } | null>(null);
  const editPreview = signal<{
    proposalId: string;
    title: string;
    files: WorkspaceEditFilePreview[];
    selectedIndex: number;
    layout: "split" | "unified";
    applying: boolean;
    error: string | null;
    consumed: boolean;
    followUp?: FollowUpCommand;
  } | null>(null);
  const completionSessions = new Map<string, { originalText: string; items: Map<string, StoredCompletion> }>();
  let tooltipSequence = 0;
  let completionSequence = 0;
  let signatureSequence = 0;
  let completionTimer: number | undefined;
  let signatureTimer: number | undefined;
  let pollTimer: number | undefined;
  let refreshTimer: number | undefined;
  let collecting = false;
  let collectAgain = false;
  let disposed = false;
  const fileLanguage = (path: string) => language(path, editor.languageContext());

  cleanup(() => {
    disposed = true;
    clearTimeout(completionTimer);
    clearTimeout(signatureTimer);
    clearTimeout(pollTimer);
    clearTimeout(refreshTimer);
    const activePreview = editPreview();
    if (activePreview && !activePreview.consumed) {
      void WorkspaceHost.lspWorkspaceEditCancel(activePreview.proposalId).catch(() => {});
    }
  });

  effect(() => {
    if (!editPreview()) return;
    return keymap.bind({ escape: () => { void cancelEditPreview(); } }, { when: "always", overFocused: true });
  });

  effect(() => {
    if (!renamePrompt() || editPreview()) return;
    return keymap.bind({ escape: cancelRename }, { when: "always", overFocused: true });
  });

  function toolsAllowed() {
    return options?.trusted ? options.trusted() : true;
  }

  function isCurrent(path: string, revision: number) {
    const file = editor.active();
    return !disposed && editor.connected() && toolsAllowed() && file?.path === path && file.revision === revision
      && !file.stale && file.value === file.text;
  }

  async function call(path: string, feature: Feature, position?: EditorPosition) {
    if (!toolsAllowed()) return;
    if (isVirtualBufferPath(path)) return;
    const id = fileLanguage(path);
    if (!id || editor.selected() !== path) return;
    const file = await editor.synchronize(path);
    if (!file || disposed || editor.selected() !== path) return;
    const response: Reply = JSON.parse(await WorkspaceHost.lspRequest(path, id, file.revision, feature, position?.line ?? null, position?.column ?? null));
    if (response.revision === file.revision && isCurrent(path, file.revision)) return response;
  }

  function items(path: string): EditorDiagnostic[] {
    return allProblems(path).map((entry) => entry.item);
  }

  function allProblems(path?: string): WorkspaceProblem[] {
    if (!editor.connected() || !toolsAllowed()) return [];
    const files = new Map(editor.files().map((file) => [file.path, file]));
    const active = diagnostics();
    const fresh = active && (path === undefined || path === active.path) && isCurrent(active.path, active.revision) ? active : null;
    const activeServers = new Set(fresh?.problems.map((problem) => problem.server));
    const reports = workspaceReports().filter((report) => {
      if (path !== undefined && path !== report.path) return false;
      if (report.revision === null && report.path === fresh?.path && activeServers.has(report.server)) return false;
      const file = files.get(report.path);
      return !file || (!file.stale && file.value === file.text
        && (report.revision === null ? !file.dirty : file.revision === report.revision));
    });
    const merged = reports.flatMap((report) => report.problems);
    if (fresh) {
      const reported = new Set(reports.filter((report) => report.path === fresh.path).map((report) => report.server));
      merged.push(...fresh.problems.filter((problem) => !reported.has(problem.server)));
    }
    return merged;
  }

  async function collect() {
    if (!editor.connected() || !toolsAllowed()) return;
    const file = editor.active();
    if (file && fileLanguage(file.path) && file.value === file.text && !file.stale) {
      const result = await call(file.path, "diagnostics");
      if (result) {
        const list: WorkspaceProblem[] = [];
        const errors: string[] = [];
        for (const server of result.servers) {
          if (server.error) errors.push(`${server.name}: ${server.error}`);
          if (!Array.isArray(server.result)) continue;
          for (const raw of (server.result as Diagnostic[]).slice(0, 200)) {
            const converted = convertDiagnostic(raw, server.name);
            if (converted) list.push({ path: file.path, server: server.name, ...converted });
          }
        }
        const next = { path: file.path, revision: result.revision, problems: list, errors };
        if (JSON.stringify(diagnostics()) !== JSON.stringify(next)) diagnostics.set(next);
      }
    }
    const workspace: { reports: Array<{ path: string; server: string; revision: number | null; items: Diagnostic[] }> } =
      JSON.parse(await WorkspaceHost.lspWorkspaceDiagnostics());
    if (disposed || !editor.connected() || !toolsAllowed()) return;
    const nextReports = workspace.reports.map(({ path, server, revision, items }) => ({
      path, server, revision,
      problems: (Array.isArray(items) ? items : [])
        .slice(0, 200)
        .flatMap((raw) => {
          const converted = convertDiagnostic(raw, server);
          return converted ? [{ path, server, ...converted }] : [];
        }),
    }));
    if (JSON.stringify(workspaceReports()) !== JSON.stringify(nextReports)) {
      workspaceReports.set(nextReports);
    }
    try {
      await refreshServers(serversOpen());
    } catch (failure) {
      if (isDisconnectError(failure)) throw failure;
    }
  }

  async function refreshServers(includeLogs = serversOpen()) {
    if (!editor.connected() || disposed || !toolsAllowed()) return;
    const before = installStatuses();
    const reply: { servers: LspServerInfo[] } = JSON.parse(await WorkspaceHost.lspServerStatus());
    if (disposed || !editor.connected() || !toolsAllowed()) return;
    updateServerStatuses(reply.servers, before);
    const currentSelected = selectedServerName();
    const targetName = currentSelected && reply.servers.some((entry) => entry.name === currentSelected)
      ? currentSelected
      : reply.servers[0]?.name ?? null;
    if (targetName !== currentSelected) selectedServerName.set(targetName);
    if (includeLogs && targetName) {
      await loadServerLogs(targetName);
    }
  }

  function updateServerStatuses(servers: LspServerInfo[], before: LspInstallStatus[]) {
    // A pushed stage may arrive while the status request is in flight.
    const snapshot = new Map(servers.flatMap((server) => server.install ? [[server.name, server.install] as const] : []));
    for (const status of installStatuses()) {
      if (!before.includes(status)) snapshot.set(status.server, status);
    }
    const installs = [...snapshot.values()];
    if (JSON.stringify(installStatuses()) !== JSON.stringify(installs)) installStatuses.set(installs);
    if (JSON.stringify(serverStatuses()) !== JSON.stringify(servers)) serverStatuses.set(servers);
  }

  async function loadServerLogs(serverName: string) {
    if (!editor.connected() || disposed) return;
    const reply: { server: string; entries: LspLogEntry[] } = JSON.parse(
      await WorkspaceHost.lspServerLogs(serverName, 200),
    );
    if (disposed) return;
    const existing = serverLogs()[serverName];
    if (JSON.stringify(existing) !== JSON.stringify(reply.entries)) {
      serverLogs.set({ ...serverLogs(), [serverName]: reply.entries });
    }
  }

  function selectServer(serverName: string) {
    selectedServerName.set(serverName);
    void loadServerLogs(serverName).catch(onError);
  }

  async function toggleServers(openOverride?: boolean) {
    const next = openOverride ?? !serversOpen();
    serversOpen.set(next);
    if (next) {
      try {
        await refreshServers(true);
      } catch (failure) {
        onError(failure);
      }
    }
  }

  async function controlServer(serverName: string, action: LspServerAction) {
    if (serverBusy() === serverName || disposed || !toolsAllowed()) return;
    serverBusy.set(serverName);
    selectedServerName.set(serverName);
    try {
      const before = installStatuses();
      const reply: { servers: LspServerInfo[] } = JSON.parse(
        await WorkspaceHost.lspServerControl(serverName, action),
      );
      if (disposed || !editor.connected() || !toolsAllowed()) return;
      updateServerStatuses(reply.servers, before);
      await loadServerLogs(serverName);
      scheduleRefresh();
    } catch (failure) {
      onError(failure);
      await refreshServers(true).catch(() => {});
    } finally {
      if (!disposed) serverBusy.set(null);
    }
  }

  async function restartLanguageServers() {
    serversOpen.set(true);
    await refreshServers(true).catch(onError);
    const active = editor.active();
    const lang = active ? fileLanguage(active.path) : null;
    const list = serverStatuses();
    const matching = lang
      ? list.filter((entry) => entry.languages.includes(lang))
      : list.filter((entry) => entry.state === "running");
    const target = matching[0] ?? list[0];
    if (target) await controlServer(target.name, "restart");
  }

  /// Runs one collection, reporting failures the way the panel shows them.
  /// Overlapping requests fold into one more run after the current one.
  async function refresh() {
    if (collecting) {
      collectAgain = true;
      return;
    }
    collecting = true;
    try {
      do {
        collectAgain = false;
        try { await collect(); }
        catch (failure) {
          if (isDisconnectError(failure)) {
            onError(failure);
            return;
          }
          const file = editor.active();
          if (file && !String(failure).includes("stale")) diagnostics.set({ path: file.path, revision: file.revision, problems: [], errors: [String(failure)] });
        }
      } while (collectAgain && !disposed);
    } finally {
      collecting = false;
    }
  }

  function scheduleRefresh() {
    if (disposed) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void refresh(); }, refreshDebounceMs);
  }

  /// With pushed events, language server activity triggers a refresh and the
  /// timer only catches what no event announces, such as new log lines.
  function pollDelay(): number {
    if (!workspaceEventsAvailable()) return 900;
    return serversOpen() ? 2000 : 10000;
  }

  let pollEpoch = 0;
  function poll(epoch: number) {
    if (disposed) return;
    pollTimer = setTimeout(async () => {
      await refresh();
      if (epoch === pollEpoch) poll(epoch);
    }, pollDelay());
  }
  // Restart the timer when pushed events start or stop, since that changes the delay.
  effect(() => {
    workspaceEventsAvailable();
    const epoch = ++pollEpoch;
    clearTimeout(pollTimer);
    poll(epoch);
  });

  const stopEvents = watchWorkspaceEvents({
    lsp: scheduleRefresh,
    lspInstalls(statuses) {
      if (!editor.connected() || !toolsAllowed()) return;
      const merged = new Map(installStatuses().map((status) => [status.server, status]));
      for (const status of statuses) merged.set(status.server, status);
      installStatuses.set([...merged.values()]);
    },
  });
  cleanup(stopEvents);

  // The active file's diagnostics need a request once its text is in sync,
  // which no pushed event announces.
  let activeKey = "";
  effect(() => {
    const file = editor.active();
    const enabled = editor.connected() && toolsAllowed();
    if (!enabled) {
      activeKey = "";
      diagnostics.set(null);
      workspaceReports.set([]);
      installStatuses.set([]);
      serverStatuses.set([]);
      clearHover();
      return;
    }
    const key = file ? `${file.path}\n${file.revision}\n${file.value === file.text}\n${file.stale}` : "no file";
    if (key === activeKey) return;
    activeKey = key;
    scheduleRefresh();
  });

  function clearHover() { tooltipSequence++; hoverCard.set(null); }

  async function hover(path: string, event: EditorHoverEvent) {
    const sequence = ++tooltipSequence;
    if (!toolsAllowed() || editor.selected() !== path) return;
    const messages = event.diagnostics.map(({ message, source, code }) =>
      [message, [source, code].filter(Boolean).join(" ")].filter(Boolean).join(" · "),
    );
    const present = (contents: string[]) => {
      const text = [...messages, ...contents].join("\n\n").slice(0, 5000);
      hoverCard.set(text ? { path, text, bounds: event.pageBounds } : null);
    };
    present([]);
    try {
      const reply = await call(path, "hover", event.position);
      if (sequence !== tooltipSequence || !reply) return;
      const contents = reply.servers.map(({ result }) => docText((result as { contents?: unknown } | null)?.contents)).filter(Boolean);
      if (contents.length) present(contents);
    } catch { /* Diagnostic messages are already visible. */ }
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

  async function resolveBatch(uris: string[]): Promise<Map<string, string | null>> {
    const unique = Array.from(new Set(uris.filter(Boolean)));
    const map = new Map<string, string | null>();
    if (!unique.length) return map;
    const reply: { paths: Array<string | null> } = JSON.parse(await WorkspaceHost.lspResolveMany(JSON.stringify(unique)));
    unique.forEach((uri, index) => {
      map.set(uri, reply.paths[index] ?? null);
    });
    return map;
  }

  async function collectLocations(servers: Server[]): Promise<LocationEntry[]> {
    const raw: Array<{ uri: string; range: EditorRange; server: string }> = [];
    const seen = new Set<string>();
    for (const server of servers) {
      const result = server.result as Definition | Definition[] | null;
      for (const target of Array.isArray(result) ? result : result ? [result] : []) {
        const uri = target?.targetUri ?? target?.uri;
        const locRange = range(target?.targetSelectionRange ?? target?.range ?? target?.targetRange);
        if (!uri || !locRange) continue;
        const dedupeKey = `${uri}:${locRange.start.line}:${locRange.start.column}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        raw.push({ uri, range: locRange, server: server.name });
      }
    }
    const resolved = await resolveBatch(raw.map((entry) => entry.uri));
    return raw.map((entry) => {
      const resolvedPath = resolved.get(entry.uri) ?? null;
      return {
        uri: entry.uri,
        path: resolvedPath,
        displayPath: resolvedPath ?? displayUri(entry.uri),
        line: entry.range.start.line + 1,
        column: entry.range.start.column + 1,
        server: entry.server,
      };
    });
  }

  async function resolveActiveCursor(pathOverride?: string, positionOverride?: EditorPosition) {
    const path = pathOverride ?? editor.selected();
    if (!path) return null;
    const position = positionOverride ?? (await editor.refs.get(path)?.selections())?.slice(-1)[0]?.head;
    if (!position) return null;
    return { path, position };
  }

  async function definition(path: string, event: EditorDefinitionRequest) {
    try {
      const reply = await call(path, "definition", event.position);
      if (!reply) return;
      const items = await collectLocations(reply.servers);
      if (!isCurrent(path, reply.revision)) return;
      const workspaceItems = items.filter((item) => item.path !== null);
      if (event.trigger === "hover") {
        if (workspaceItems.length) editor.refs.get(path)?.presentDefinitionLink(event.id, event.range);
        return;
      }
      if (!workspaceItems.length) {
        const serverError = reply.servers.find((server) => server.error)?.error;
        if (items.length) onError(new Error(t("lsp.definitionOutside")));
        else if (serverError) onError(new Error(serverError));
        return;
      }
      if (workspaceItems.length === 1) {
        const target = workspaceItems[0]!;
        await editor.open(target.path!, { path: target.path!, line: target.line, column: target.column });
        return;
      }
      locationsFilter.set("");
      locationsPanel.set({ title: t("lsp.definitions"), items, emptyText: t("lsp.noDefinitions") });
    } catch (failure) {
      if (event.trigger !== "hover") onError(failure);
    }
  }

  async function goToDefinitionAt(pathOverride?: string, positionOverride?: EditorPosition) {
    const target = await resolveActiveCursor(pathOverride, positionOverride);
    if (!target) return;
    await definition(target.path, {
      id: 0,
      offset: 0,
      position: target.position,
      range: { start: target.position, end: target.position },
      trigger: "key",
    });
  }

  async function findLocations(
    mode: "references" | "implementation",
    pathOverride?: string,
    positionOverride?: EditorPosition,
  ) {
    try {
      const target = await resolveActiveCursor(pathOverride, positionOverride);
      if (!target) return;
      const reply = await call(target.path, mode, target.position);
      if (!reply) return;
      const items = await collectLocations(reply.servers);
      const serverErrors = reply.servers.filter((s) => s.error).map((s) => `${s.name}: ${s.error}`);
      if (!items.length && serverErrors.length) {
        onError(new Error(serverErrors.join("; ")));
        return;
      }
      if (mode === "implementation") {
        const workspaceItems = items.filter((item) => item.path !== null);
        if (items.length === 1 && workspaceItems.length === 1) {
          const single = workspaceItems[0]!;
          await editor.open(single.path!, { path: single.path!, line: single.line, column: single.column });
          return;
        }
      }
      locationsFilter.set("");
      locationsPanel.set({
        title: mode === "references" ? "References" : "Implementations",
        items,
        emptyText: mode === "references" ? "No references found" : "No implementations found",
      });
    } catch (failure) {
      onError(failure);
    }
  }

  async function documentSymbols(pathOverride?: string): Promise<SymbolPaletteItem[]> {
    const path = pathOverride ?? editor.selected();
    if (!path) throw new Error("Open a file to inspect its symbols");
    if (!fileLanguage(path)) return [];
    const reply = await call(path, "document_symbols");
    if (!reply) return [];
    const output: SymbolPaletteItem[] = [];
    const visitTree = (nodes: DocumentSymbol[], container: string) => {
      for (const node of nodes) {
        if (typeof node?.name !== "string" || !node.name) continue;
        const sel = range(node.selectionRange ?? node.range);
        if (sel) {
          const kind = symbolKindLabel(node.kind);
          const line = sel.start.line + 1;
          const column = sel.start.column + 1;
          output.push({
            key: `doc-${output.length}-${node.name}-${line}:${column}`,
            name: `${kind}: ${node.name}`,
            detail: `${container ? `${container} · ` : ""}${node.detail ? `${node.detail} · ` : ""}${path}:${line}`,
            location: { path, line, column },
          });
        }
        if (Array.isArray(node.children) && node.children.length) {
          visitTree(node.children, container ? `${container}.${node.name}` : node.name);
        }
      }
    };
    for (const server of reply.servers) {
      if (!Array.isArray(server.result) || !server.result.length) continue;
      const first = server.result[0] as DocumentSymbol & SymbolInformation;
      if (first && "location" in first && first.location) {
        for (const sym of (server.result as SymbolInformation[]).slice(0, 500)) {
          if (typeof sym?.name !== "string" || !sym.name) continue;
          const loc = range(sym.location?.range);
          if (!loc) continue;
          const kind = symbolKindLabel(sym.kind);
          const line = loc.start.line + 1;
          const column = loc.start.column + 1;
          output.push({
            key: `doc-${output.length}-${sym.name}-${line}:${column}`,
            name: `${kind}: ${sym.name}`,
            detail: `${sym.containerName ? `${sym.containerName} · ` : ""}${path}:${line}`,
            location: { path, line, column },
          });
        }
      } else {
        visitTree((server.result as DocumentSymbol[]).slice(0, 500), "");
      }
    }
    return output;
  }

  async function workspaceSymbols(query: string): Promise<SymbolPaletteItem[]> {
    const reply: { servers: Server[] } = JSON.parse(await WorkspaceHost.lspWorkspaceSymbols(query, null));
    const collected: Array<{ name: string; kind: string; container: string; uri: string; line: number; column: number }> = [];
    for (const server of reply.servers) {
      if (!Array.isArray(server.result)) continue;
      for (const raw of (server.result as SymbolInformation[]).slice(0, 200)) {
        const uri = raw?.location?.uri;
        if (typeof raw?.name !== "string" || !raw.name || typeof uri !== "string" || !uri) continue;
        const loc = range(raw.location?.range);
        collected.push({
          name: raw.name,
          kind: symbolKindLabel(raw.kind),
          container: typeof raw.containerName === "string" ? raw.containerName : "",
          uri,
          line: (loc?.start.line ?? 0) + 1,
          column: (loc?.start.column ?? 0) + 1,
        });
      }
    }
    const resolved = await resolveBatch(collected.map((entry) => entry.uri));
    return collected.map((entry, index) => {
      const resolvedPath = resolved.get(entry.uri) ?? null;
      const place = resolvedPath ?? displayUri(entry.uri);
      return {
        key: `ws-${index}-${entry.name}-${entry.line}:${entry.column}`,
        name: `${entry.kind}: ${entry.name}`,
        detail: `${entry.container ? `${entry.container} · ` : ""}${place}:${entry.line}`,
        location: resolvedPath ? { path: resolvedPath, line: entry.line, column: entry.column } : null,
      };
    });
  }

  function refocusEditor(pathOverride?: string) {
    const targetPath = pathOverride ?? editor.selected();
    if (!targetPath) return;
    setTimeout(() => {
      if (!disposed && editor.selected() === targetPath) editor.refs.get(targetPath)?.focus();
    }, 20);
  }

  async function previewWorkspaceEdit(title: string, edit: unknown, knownRevisions: BufferRevision[]) {
    const reply: {
      proposal_id: string;
      title: string;
      files: WorkspaceEditFilePreview[];
    } = JSON.parse(
      await WorkspaceHost.lspWorkspaceEditPreview(title, JSON.stringify(edit), JSON.stringify(knownRevisions)),
    );
    return reply;
  }

  async function openPreview(
    title: string,
    edit: unknown,
    knownRevisions: BufferRevision[],
    followUp?: FollowUpCommand,
  ) {
    const previous = editPreview();
    if (previous && !previous.consumed) {
      void WorkspaceHost.lspWorkspaceEditCancel(previous.proposalId).catch(() => {});
    }
    const reply = await previewWorkspaceEdit(title, edit, knownRevisions);
    if (!reply.files.length) {
      void WorkspaceHost.lspWorkspaceEditCancel(reply.proposal_id).catch(() => {});
      onError(new Error("No file changes were produced for this operation"));
      return;
    }
    editPreview.set({
      proposalId: reply.proposal_id,
      title: reply.title || title,
      files: reply.files,
      selectedIndex: 0,
      layout: "split",
      applying: false,
      error: null,
      consumed: false,
      followUp,
    });
  }

  async function executeServerCommand(
    server: string,
    command: string,
    args: unknown[],
    knownRevisions: BufferRevision[],
  ) {
    const res: {
      result: unknown;
      applied_files: string[];
      buffers: WorkspaceEditBufferUpdate[];
    } = JSON.parse(
      await WorkspaceHost.lspExecuteCommand(
        server,
        command,
        JSON.stringify(args),
        JSON.stringify(knownRevisions),
      ),
    );
    if (res.buffers?.length) editor.applyBufferUpdates(res.buffers);
    if (res.applied_files?.length) options?.onWorkspaceFilesMutated?.(res.applied_files);
    return res;
  }

  async function startRename(pathOverride?: string, positionOverride?: EditorPosition) {
    try {
      const target = await resolveActiveCursor(pathOverride, positionOverride);
      if (!target) return;
      const lang = fileLanguage(target.path);
      if (!lang) {
        onError(new Error("Rename is unavailable for this file type"));
        return;
      }
      const file = await editor.synchronize(target.path);
      if (!file || disposed) return;
      const prep: {
        can_rename: boolean;
        range?: Range | null;
        placeholder?: string | null;
        fallback: boolean;
        error?: string | null;
      } = JSON.parse(
        await WorkspaceHost.lspPrepareRename(
          target.path,
          lang,
          file.revision,
          target.position.line,
          target.position.column,
        ),
      );
      if (disposed || editor.active()?.path !== target.path || editor.active()?.revision !== file.revision) return;
      if (!prep.can_rename) {
        onError(new Error(prep.error ?? "This symbol cannot be renamed"));
        return;
      }
      const initialName =
        (prep.placeholder && prep.placeholder.trim())
        || (prep.range ? sliceLspRange(file.value, prep.range) : "")
        || wordAtPosition(file.value, target.position);
      codeActionsMenu.set(null);
      renamePrompt.set({
        path: target.path,
        language: lang,
        revision: file.revision,
        position: target.position,
        initialName,
        value: initialName,
        submitting: false,
        error: null,
      });
    } catch (failure) {
      onError(failure);
    }
  }

  function cancelRename() {
    renamePrompt.set(null);
    refocusEditor();
  }

  async function submitRename() {
    const state = renamePrompt();
    if (!state || state.submitting) return;
    const newName = state.value.trim();
    if (!newName) {
      renamePrompt.set({ ...state, error: "Enter a new symbol name" });
      return;
    }
    renamePrompt.set({ ...state, submitting: true, error: null });
    try {
      const knownRevs = await editor.knownRevisions();
      const current = editor.active();
      if (!current || current.path !== state.path || current.revision !== state.revision) {
        throw new Error("Document changed before rename; try again");
      }
      const reply: Reply = JSON.parse(
        await WorkspaceHost.lspRename(
          state.path,
          state.language,
          state.revision,
          state.position.line,
          state.position.column,
          newName,
        ),
      );
      const match = reply.servers.find((entry) => entry.result && typeof entry.result === "object");
      if (!match?.result) {
        const err = reply.servers.find((entry) => entry.error)?.error;
        throw new Error(err ?? "Language server returned no rename edits");
      }
      renamePrompt.set(null);
      await openPreview(`Rename "${state.initialName || newName}" to "${newName}"`, match.result, knownRevs);
    } catch (failure) {
      const latest = renamePrompt();
      if (latest) renamePrompt.set({ ...latest, submitting: false, error: errorMessage(failure) });
      onError(failure);
    }
  }

  function diagnosticsForRange(path: string, span: EditorRange): Diagnostic[] {
    return allProblems(path)
      .filter(({ raw }) => diagnosticOverlapsRange(raw.range, span))
      .slice(0, 200)
      .map(({ raw }) => raw);
  }

  async function queryCodeActions(
    path: string, lang: string, revision: number, span: EditorRange, diagnostics: Diagnostic[], only: string[] | null = null,
  ): Promise<Reply> {
    return JSON.parse(await WorkspaceHost.lspCodeActions(
      path, lang, revision, span.start.line, span.start.column, span.end.line, span.end.column,
      JSON.stringify(diagnostics), only,
    ));
  }

  async function resolveCodeAction(server: string, action: LspCodeAction): Promise<LspCodeAction | null> {
    const reply = JSON.parse(await WorkspaceHost.lspCodeActionResolve(server, JSON.stringify(action)));
    return reply.action;
  }

  async function requestCodeActionsAt(
    pathOverride?: string,
    positionOverride?: EditorPosition,
    anchorOverride?: Bounds | null,
    rangeOverride?: EditorRange,
  ) {
    try {
      if (!toolsAllowed()) return;
      const target = await resolveActiveCursor(pathOverride, positionOverride);
      if (!target || isVirtualBufferPath(target.path)) return;
      const lang = fileLanguage(target.path);
      if (!lang) {
        onError(new Error(t("lsp.codeActionsUnavailable")));
        return;
      }
      const span: EditorRange = rangeOverride ?? { start: target.position, end: target.position };
      const file = await editor.synchronize(target.path);
      if (!file || disposed) return;
      const snapshotRevisions = await editor.knownRevisions();
      if (!isCurrent(target.path, file.revision)) return;
      const matching = diagnosticsForRange(target.path, span);
      const reply = await queryCodeActions(target.path, lang, file.revision, span, matching);
      if (reply.revision !== file.revision || !isCurrent(target.path, file.revision)) return;
      const actions: StoredCodeAction[] = [];
      for (const server of reply.servers) {
        if (!Array.isArray(server.result)) continue;
        for (const rawItem of server.result as Array<LspCodeAction & { command?: LspCommand | string }>) {
          if (!rawItem || typeof rawItem.title !== "string" || !rawItem.title) continue;
          const normalized: LspCodeAction =
            typeof rawItem.command === "string" && !rawItem.edit && !rawItem.kind
              ? {
                  title: rawItem.title,
                  command: {
                    title: rawItem.title,
                    command: rawItem.command,
                    arguments: Array.isArray(rawItem.arguments) ? rawItem.arguments : [],
                  },
                }
              : rawItem;
          actions.push({
            id: actions.length,
            server: server.name,
            title: rawItem.title,
            kind: typeof rawItem.kind === "string" ? rawItem.kind : undefined,
            isPreferred: Boolean(rawItem.isPreferred),
            disabledReason: rawItem.disabled?.reason,
            raw: normalized,
          });
        }
      }
      actions.sort((a, b) => {
        if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
        const aFix = a.kind?.startsWith("quickfix") ? 0 : 1;
        const bFix = b.kind?.startsWith("quickfix") ? 0 : 1;
        return aFix - bFix;
      });
      if (!actions.length) {
        const err = reply.servers.find((s) => s.error)?.error;
        if (err) {
          onError(new Error(err));
          return;
        }
      }
      renamePrompt.set(null);
      codeActionsMenu.set({
        path: target.path,
        language: lang,
        revision: file.revision,
        actions,
        anchor: anchorOverride ?? null,
        snapshotRevisions,
        busy: false,
      });
    } catch (failure) {
      onError(failure);
    }
  }

  async function codeActions(path: string, event: EditorCodeActionRequest) {
    await requestCodeActionsAt(path, event.position, event.bounds?.pageBounds ?? null, event.range);
  }

  async function triggerCodeActions() {
    const active = editor.selected();
    if (!active) return;
    const ref = editor.refs.get(active);
    if (ref) {
      try {
        ref.run("showCodeActions");
        return;
      } catch {
        // Fallback below if editor ref is not yet laid out.
      }
    }
    await requestCodeActionsAt(active);
  }

  function cancelCodeActions() {
    codeActionsMenu.set(null);
    refocusEditor();
  }

  async function selectCodeAction(index: number) {
    const menu = codeActionsMenu();
    const item = menu?.actions[index];
    if (!menu || !item || item.disabledReason || menu.busy) return;
    codeActionsMenu.set(null);
    try {
      if (!isCurrent(menu.path, menu.revision)) throw new Error(t("lsp.staleCodeAction"));
      let resolved = item.raw;
      if (!resolved.edit && !resolved.command) {
        resolved = await resolveCodeAction(item.server, resolved) ?? {};
      }
      if (!isCurrent(menu.path, menu.revision)) throw new Error(t("lsp.staleCodeAction"));
      const followUp = parseFollowUpCommand(item.server, resolved);
      if (resolved.edit && typeof resolved.edit === "object") {
        await openPreview(item.title, resolved.edit, menu.snapshotRevisions, followUp);
        return;
      }
      if (followUp) {
        await executeServerCommand(
          followUp.server,
          followUp.command,
          followUp.arguments,
          menu.snapshotRevisions,
        );
        refocusEditor(menu.path);
        return;
      }
      onError(new Error(t("lsp.codeActionNoChange")));
    } catch (failure) {
      onError(failure);
    }
  }

  async function organizeImports() {
    const path = editor.selected();
    const noAction = () => t("lsp.noOrganizeImports");
    if (!path || editor.large() || isUntitledPath(path) || isVirtualBufferPath(path) || !toolsAllowed()) return noAction();
    const lang = fileLanguage(path);
    if (!lang) return noAction();
    const file = await editor.synchronize(path);
    if (!file) return;
    const isCurrentDocument = () => !editor.large() && isCurrent(path, file.revision);
    if (!isCurrentDocument()) return;
    if (file.readOnly || editor.viewReadOnly(path)) throw new Error(t("lsp.formatReadOnly"));

    const kind = "source.organizeImports";
    // Source actions operate on the entire document regardless of the range.
    const start = { line: 0, column: 0 };
    const reply = await queryCodeActions(path, lang, file.revision, { start, end: start }, [], [kind]);
    if (reply.revision !== file.revision || !isCurrentDocument()) return;
    for (const server of reply.servers) {
      if (!Array.isArray(server.result)) continue;
      for (const action of server.result as Array<LspCodeAction | null>) {
        if (action?.disabled || typeof action?.kind !== "string"
          || !(action.kind === kind || action.kind.startsWith(kind + "."))) continue;
        if (!action.edit && action.command && action.data === undefined) continue;
        const resolved = action.edit ? action : await resolveCodeAction(server.name, action);
        if (!isCurrentDocument()) return;
        if (!resolved?.edit || resolved.disabled) continue;
        const preview = await previewWorkspaceEdit(t("command.organizeImports"), resolved.edit, [{ path, revision: file.revision }]);
        void WorkspaceHost.lspWorkspaceEditCancel(preview.proposal_id).catch(() => {});
        if (!isCurrentDocument()) return;
        if (!preview.files.length) continue;
        const [change] = preview.files;
        if (preview.files.length !== 1 || change?.kind !== "edit" || change.path !== path || !change.open_buffer) {
          throw new Error(t("lsp.organizeImportsOtherFiles"));
        }
        if (change.old_text !== file.text) throw new Error(t("lsp.staleCodeAction"));
        const value = change.new_text.replace(/\r\n?/g, "\n");
        if (value === file.text) continue;
        await editor.applyDocumentEdit(file, value, replaceChangedLines(file.text, value));
        refocusEditor(path);
        return;
      }
    }
    if (reply.servers.every((server) => server.error)) {
      const issue = reply.servers[0]?.error;
      if (issue) throw new Error(issue);
    }
    refocusEditor(path);
    return noAction();
  }

  async function applyEditPreview() {
    const preview = editPreview();
    if (!preview || preview.applying || preview.consumed) return;
    editPreview.set({ ...preview, applying: true, error: null });
    try {
      const currentRevs = await editor.knownRevisions();
      const applied: {
        proposal_id: string;
        applied_files: string[];
        buffers: WorkspaceEditBufferUpdate[];
      } = JSON.parse(
        await WorkspaceHost.lspWorkspaceEditApply(preview.proposalId, JSON.stringify(currentRevs)),
      );
      if (applied.buffers?.length) editor.applyBufferUpdates(applied.buffers);
      if (applied.applied_files?.length) options?.onWorkspaceFilesMutated?.(applied.applied_files);
      const followUp = preview.followUp;
      editPreview.set(null);
      if (followUp) {
        await executeServerCommand(
          followUp.server,
          followUp.command,
          followUp.arguments,
          await editor.knownRevisions(),
        );
      }
      refocusEditor();
    } catch (failure) {
      const message = errorMessage(failure);
      const current = editPreview();
      if (current && current.proposalId === preview.proposalId) {
        editPreview.set({ ...current, applying: false, error: message, consumed: true });
      }
      onError(failure);
    }
  }

  async function cancelEditPreview() {
    const preview = editPreview();
    editPreview.set(null);
    if (preview && !preview.consumed) {
      try {
        await WorkspaceHost.lspWorkspaceEditCancel(preview.proposalId);
      } catch {
        // Proposal may already be closed on disconnect.
      }
    }
    refocusEditor();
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
    goToDefinitionAt,
    findLocations,
    documentSymbols,
    workspaceSymbols,
    startRename,
    submitRename,
    cancelRename,
    renamePrompt,
    codeActions,
    requestCodeActionsAt,
    triggerCodeActions,
    organizeImports,
    selectCodeAction,
    cancelCodeActions,
    codeActionsMenu,
    editPreview,
    applyEditPreview,
    cancelEditPreview,
    locationsPanel,
    locationsFilter,
    problems,
    errorsOnly,
    scope,
    filterText,
    diagnostics,
    workspaceReports,
    serversOpen,
    serverStatuses,
    installStatuses,
    selectedServerName,
    serverLogs,
    serverBusy,
    refreshServers,
    loadServerLogs,
    selectServer,
    toggleServers,
    controlServer,
    restartLanguageServers,
    onError,
    languageHint: (path: string) => editor.languageHint(path),
  };
}

function previewKindBadge(kind: WorkspaceEditFilePreview["kind"]): { label: string; color: string } {
  switch (kind) {
    case "create":
      return { label: "A", color: colors.success };
    case "delete":
      return { label: "D", color: colors.destructive };
    case "rename":
      return { label: "R", color: colors.warning };
    default:
      return { label: "M", color: colors.primary };
  }
}

export function WorkspaceEditPreviewPane(props: { tools: ReturnType<typeof createLanguageTools> }) {
  const { tools } = props;
  const preview = () => tools.editPreview();
  const files = () => preview()?.files ?? [];
  const selectedFile = () => {
    const list = files();
    const index = Math.min(preview()?.selectedIndex ?? 0, Math.max(0, list.length - 1));
    return list[index] ?? null;
  };
  const diffLanguage = () => {
    const target = selectedFile();
    const raw = target?.new_path ?? target?.path ?? "";
    return raw ? tools.languageHint(raw) : "plaintext";
  };

  return (
    <If when={preview()}>
      <View testID="lsp-workspace-edit-preview" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, height: 36, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
          <Icon name="pencil" size={layout.iconXs} color={colors.primary} />
          <Text testID="lsp-edit-title" class="truncate" style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm, flex: 1 }}>
            {preview()!.title} ({files().length} {files().length === 1 ? "file" : "files"})
          </Text>
          <Button
            testID="lsp-edit-layout"
            onPress={() => {
              const current = preview();
              if (current) {
                tools.editPreview.set({
                  ...current,
                  layout: current.layout === "split" ? "unified" : "split",
                });
              }
            }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}
          >
            <Icon name={preview()!.layout === "split" ? "columns-2" : "rows-2"} size={layout.iconXs} color={colors.foreground} />
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>
              {preview()!.layout === "split" ? "Split" : "Unified"}
            </Text>
          </Button>
          <Button
            testID="lsp-edit-cancel"
            onPress={() => { void tools.cancelEditPreview(); }}
            style={{ paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base }}
            hoverStyle={{ backgroundColor: colors.accent }}
          >
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
          </Button>
          <Button
            testID="lsp-edit-apply"
            disabled={preview()!.applying || preview()!.consumed}
            onPress={() => { void tools.applyEditPreview(); }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: preview()!.consumed ? colors.elevated : colors.primary }}
          >
            <Icon name="check" size={layout.iconXs} color={colors.background} />
            <Text style={{ color: colors.background, fontWeight: 600, fontSize: fontSize.sm }}>
              {preview()!.applying ? "Applying…" : "Apply"}
            </Text>
          </Button>
        </View>
        <If when={preview()!.error}>
          <View style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
            <Text testID="lsp-edit-error" style={{ color: colors.destructive, fontSize: fontSize.sm }}>
              {preview()!.error}
            </Text>
          </View>
        </If>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <Scroll style={{ width: 220, borderRightWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <Each of={files()} key={(item) => `${item.kind}:${item.path}:${item.new_path ?? ""}`}>
              {(item, index) => {
                const badge = () => previewKindBadge(item().kind);
                const selected = () => index() === (preview()?.selectedIndex ?? 0);
                const title = () => item().kind === "rename" && item().new_path ? `${item().path} -> ${item().new_path}` : item().path;
                const sourceState = () => item().open_buffer ? (item().dirty_before ? "Open (unsaved)" : "Open buffer") : "On disk";
                return (
                  <Button
                    testID={"lsp-edit-file-" + index()}
                    selected={selected()}
                    onPress={() => {
                      const current = preview();
                      if (current) tools.editPreview.set({ ...current, selectedIndex: index() });
                    }}
                    style={{ paddingHorizontal: space.base, paddingVertical: space.cozy, gap: 2, borderBottomWidth: 1, borderColor: colors.border }}
                    selectedStyle={{ backgroundColor: colors.selected }}
                    hoverStyle={{ backgroundColor: colors.accent }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
                      <Text style={{ color: badge().color, fontFamily: font.mono, fontSize: fontSize.label, fontWeight: 700 }}>
                        {badge().label}
                      </Text>
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
                        {title()}
                      </Text>
                    </View>
                    <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                      {sourceState()}{item().edit_count ? ` · ${item().edit_count} ${item().edit_count === 1 ? "edit" : "edits"}` : ""}
                    </Text>
                  </Button>
                );
              }}
            </Each>
          </Scroll>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <If when={selectedFile()}>
              <DiffView
                testID="lsp-edit-diff"
                oldValue={selectedFile()!.old_text}
                newValue={selectedFile()!.new_text}
                language={diffLanguage()}
                layout={preview()!.layout}
                style={{ flex: 1, minHeight: 0 }}
              />
            </If>
          </View>
        </View>
      </View>
    </If>
  );
}

function serverStateColor(state: LspServerState): string {
  switch (state) {
    case "running":
      return colors.success;
    case "restarting":
      return colors.warning;
    case "error":
      return colors.destructive;
    default:
      return colors.muted;
  }
}

function serverStateLabel(state: LspServerState): string {
  return t(`lsp.state.${state}`);
}

const hoverTextStyle = { maxWidth: 404, color: colors.foreground, fontSize: fontSize.sm, lineHeight: 18 };

function HoverParagraph(props: { spans: HoverSpan[] }) {
  return (
    <Text style={hoverTextStyle}>
      {props.spans.map((span) =>
        span.code ? (
          <Text style={{ fontFamily: font.mono, backgroundColor: colors.accent }}>
            {span.text}
          </Text>
        ) : (
          span.text
        ),
      )}
    </Text>
  );
}

export function LanguagePanels(props: { tools: ReturnType<typeof createLanguageTools>; editor: FileEditorState }) {
  const { tools, editor } = props;
  const activeServerName = () => {
    const selected = tools.selectedServerName();
    const list = tools.serverStatuses();
    if (selected && list.some((s) => s.name === selected)) return selected;
    return list[0]?.name ?? null;
  };
  const activeLogs = () => {
    const name = activeServerName();
    return name ? tools.serverLogs()[name] ?? [] : [];
  };
  const rows = () => {
    const q = tools.filterText().trim().toLowerCase();
    const pathFilter = tools.scope() === "file" ? editor.selected() : undefined;
    if (pathFilter === null) return [];
    return tools.allProblems(pathFilter).filter(({ path, item, related }) => {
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
  const locationRows = () => {
    const panel = tools.locationsPanel();
    if (!panel) return [];
    const q = tools.locationsFilter().trim().toLowerCase();
    if (!q) return panel.items;
    return panel.items.filter((entry) =>
      entry.displayPath.toLowerCase().includes(q)
      || entry.server.toLowerCase().includes(q)
      || `${entry.line}:${entry.column}`.includes(q),
    );
  };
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
      <If when={tools.renamePrompt()}>
        <View testID="lsp-rename-modal" style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.base, paddingVertical: space.cozy, backgroundColor: colors.elevated, borderTopWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>
            Rename {tools.renamePrompt()!.initialName || "symbol"}
          </Text>
          <Input
            testID="lsp-rename-input"
            autoFocus
            value={tools.renamePrompt()!.value}
            placeholder="New symbol name"
            autoCorrect={false}
            autoCapitalize="none"
            onChange={({ value }) => {
              const current = tools.renamePrompt();
              if (current) tools.renamePrompt.set({ ...current, value, error: null });
            }}
            onSubmit={() => { void tools.submitRename(); }}
            style={{ flex: 1, minWidth: 120, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.base, paddingVertical: space.tight, backgroundColor: colors.background, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
          />
          <If when={tools.renamePrompt()!.error}>
            <Text testID="lsp-rename-error" style={{ color: colors.destructive, fontSize: fontSize.label }}>
              {tools.renamePrompt()!.error}
            </Text>
          </If>
          <Button
            testID="lsp-rename-submit"
            disabled={tools.renamePrompt()!.submitting}
            onPress={() => { void tools.submitRename(); }}
            style={{ paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.primary }}
          >
            <Text style={{ color: colors.background, fontWeight: 600, fontSize: fontSize.sm }}>
              {tools.renamePrompt()!.submitting ? "Preparing…" : "Rename"}
            </Text>
          </Button>
          <Button testID="lsp-rename-cancel" onPress={tools.cancelRename} style={{ paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base }}>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
          </Button>
        </View>
      </If>
      <If when={tools.codeActionsMenu()}>
        <Overlay
          anchor={tools.codeActionsMenu()?.anchor ?? undefined}
          placement="bottom"
          offset={4}
          margin={8}
          align="start"
          onCancel={tools.cancelCodeActions}
          onPressOutside={tools.cancelCodeActions}
          style={{ width: 340, maxHeight: 240, padding: space.cozy, backgroundColor: colors.elevated, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}
        >
          <View testID="lsp-code-actions-menu" style={{ gap: space.tight }}>
            <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.tight, paddingBottom: space.tight, borderBottomWidth: 1, borderColor: colors.border }}>
              <Icon name="sparkles" size={layout.iconXs} color={colors.primary} />
              <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.label, flex: 1, marginLeft: space.snug }}>
                {t("lsp.codeActions")}
              </Text>
              <IconButton testID="close-code-actions" icon="x" label={t("lsp.closeCodeActions")} size={layout.controlXs} iconSize={layout.iconXs} onPress={tools.cancelCodeActions} />
            </View>
            <If when={!tools.codeActionsMenu()!.actions.length}>
              <Text testID="lsp-code-actions-empty" style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>
                {t("lsp.noCodeActions")}
              </Text>
            </If>
            <Scroll style={{ maxHeight: 185, minHeight: 0 }}>
              <Each of={tools.codeActionsMenu()!.actions} key={(action) => action.id}>
                {(action, index) => (
                  <Button
                    testID={"lsp-code-action-" + index()}
                    disabled={Boolean(action().disabledReason)}
                    onPress={() => { void tools.selectCodeAction(index()); }}
                    style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}
                    hoverStyle={{ backgroundColor: colors.accent }}
                  >
                    <Text class="truncate" style={{ color: action().disabledReason ? colors.muted : colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
                      {action().title}
                    </Text>
                    <If when={action().isPreferred}>
                      <Text style={{ color: colors.primary, fontSize: fontSize.label, fontWeight: 600 }}>{t("lsp.preferredAction")}</Text>
                    </If>
                    <If when={action().kind}>
                      <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{action().kind}</Text>
                    </If>
                  </Button>
                )}
              </Each>
            </Scroll>
          </View>
        </Overlay>
      </If>
      <If when={tools.serversOpen()}>
        <View testID="lsp-servers-panel" style={{ maxHeight: 225, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: space.cozy, gap: space.base, borderBottomWidth: 1, borderColor: colors.border }}>
            <Icon name="server" size={layout.iconXs} color={colors.primary} />
            <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm, flex: 1 }}>
              {t("lsp.servers", { count: tools.serverStatuses().length })}
            </Text>
            <IconButton testID="lsp-servers-refresh" icon="refresh-cw" label={t("lsp.refreshServers")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void tools.refreshServers(true).catch(tools.onError); }} />
            <IconButton testID="close-servers" icon="x" label={t("lsp.closeServers")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => tools.serversOpen.set(false)} />
          </View>
          <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
            <Scroll style={{ width: 320, minHeight: 0, borderRightWidth: 1, borderColor: colors.border }}>
              <If when={!tools.serverStatuses().length}>
                <Text style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>{t("lsp.noServers")}</Text>
              </If>
              <Each of={tools.serverStatuses()} key={(srv) => srv.name}>
                {(srv) => {
                  const busy = () => tools.serverBusy() === srv().name;
                  const isSelected = () => activeServerName() === srv().name;
                  const active = () => srv().state === "running" || srv().state === "restarting";
                  const install = () => tools.installStatuses().find((status) => status.server === srv().name);
                  const progress = () => {
                    const status = install();
                    return !status || status.stage === "ready" || status.stage === "failed" ? srv().progress : null;
                  };
                  const lastError = () => install()?.error ?? srv().last_error;
                  return (
                    <View
                      testID={"lsp-server-" + srv().name}
                      style={{
                        paddingHorizontal: space.base,
                        paddingVertical: space.cozy,
                        gap: space.tight,
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: isSelected() ? colors.selected : "transparent",
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: serverStateColor(srv().state) }} />
                        <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm, flex: 1 }}>
                          {srv().name}
                        </Text>
                        <Text testID={"lsp-server-state-" + srv().name} style={{ color: serverStateColor(srv().state), fontSize: fontSize.label, fontWeight: 600 }}>
                          {serverStateLabel(srv().state)}{srv().pid !== null ? ` · PID ${srv().pid}` : ""}
                        </Text>
                      </View>
                      <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>
                        {srv().command} · {srv().languages.join(", ")}
                      </Text>
                      <If when={install()}>
                        <Text testID={"lsp-install-" + srv().name} style={{ color: install()?.stage === "failed" ? colors.destructive : colors.primary, fontSize: fontSize.label }}>
                          {t(`lsp.install.${install()!.stage}`, { version: install()!.version })}
                        </Text>
                      </If>
                      <If when={progress()}>
                        <Text class="truncate" style={{ color: colors.primary, fontSize: fontSize.label }}>
                          {progress()}
                        </Text>
                      </If>
                      <If when={lastError()}>
                        <Text style={{ color: colors.destructive, fontSize: fontSize.label }}>
                          {lastError()}
                        </Text>
                      </If>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, marginTop: 2 }}>
                        <If when={!active()}>
                          <Button testID={"lsp-server-start-" + srv().name} disabled={busy()} onPress={() => { void tools.controlServer(srv().name, "start"); }} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.elevated }}>
                            <Text style={{ color: colors.primary, fontSize: fontSize.label }}>{t("lsp.startServer")}</Text>
                          </Button>
                        </If>
                        <If when={active()}>
                          <Button testID={"lsp-server-restart-" + srv().name} disabled={busy()} onPress={() => { void tools.controlServer(srv().name, "restart"); }} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.elevated }}>
                            <Text style={{ color: colors.primary, fontSize: fontSize.label }}>{t("lsp.restartServer")}</Text>
                          </Button>
                          <Button testID={"lsp-server-stop-" + srv().name} disabled={busy()} onPress={() => { void tools.controlServer(srv().name, "stop"); }} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.elevated }}>
                            <Text style={{ color: colors.destructive, fontSize: fontSize.label }}>{t("lsp.stopServer")}</Text>
                          </Button>
                        </If>
                        <Button testID={"lsp-server-logs-" + srv().name} onPress={() => tools.selectServer(srv().name)} style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm }}>
                          <Text style={linkStyle}>{t("lsp.logCount", { count: srv().log_count })}</Text>
                        </Button>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
            <View testID="lsp-logs-view" style={{ flex: 1, minWidth: 0, minHeight: 0, padding: space.cozy, gap: space.tight }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
                <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, flex: 1 }}>
                  {activeServerName() ? t("lsp.logsFor", { server: activeServerName()! }) : t("lsp.logs")}
                </Text>
                <If when={activeServerName()}>
                  <Button testID="lsp-logs-refresh" onPress={() => { const name = activeServerName(); if (name) void tools.loadServerLogs(name).catch(tools.onError); }}>
                    <Text style={linkStyle}>{t("lsp.refreshLogs")}</Text>
                  </Button>
                </If>
              </View>
              <Scroll style={{ flex: 1, minHeight: 0, backgroundColor: colors.background, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border, padding: space.cozy }}>
                <If when={!activeLogs().length}>
                  <Text style={{ color: colors.muted, fontFamily: font.mono, fontSize: fontSize.label }}>{t("lsp.noLogs")}</Text>
                </If>
                <Each of={activeLogs()} key={(entry) => `${entry.timestamp_secs}:${entry.source}:${entry.level}:${entry.message}`}>
                  {(entry) => (
                    <Text style={{ color: entry().level === "error" || entry().level === "stderr" ? colors.warning : colors.foreground, fontFamily: font.mono, fontSize: fontSize.label }}>
                      [{entry().source}/{entry().level}] {entry().message}
                    </Text>
                  )}
                </Each>
              </Scroll>
            </View>
          </View>
        </View>
      </If>
      <If when={tools.problems()}>
        <View testID="problems-panel" style={{ maxHeight: 195, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: space.cozy, gap: space.base }}>
            <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>
              {t("lsp.problems", { count: rows().length })}
            </Text>
            <Input
              testID="problems-filter"
              value={tools.filterText()}
              placeholder={t("lsp.filterProblems")}
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => tools.filterText.set(value)}
              style={{ flex: 1, minWidth: 100, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.base, paddingVertical: space.tight, backgroundColor: colors.background, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
            />
            <Button testID="problems-scope" onPress={() => tools.scope.set(tools.scope() === "workspace" ? "file" : "workspace")}>
              <Text style={linkStyle}>{t(tools.scope() === "workspace" ? "lsp.allFiles" : "lsp.currentFile")}</Text>
            </Button>
            <Button testID="filter-problems" onPress={() => tools.errorsOnly.set(!tools.errorsOnly())}>
              <Text style={linkStyle}>{t(tools.errorsOnly() ? "lsp.errorsOnly" : "lsp.allSeverities")}</Text>
            </Button>
            <IconButton testID="close-problems" icon="x" label={t("lsp.closeProblems")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => tools.problems.set(false)} />
          </View>
          <Scroll style={{ minHeight: 0 }}>
            <If when={!rows().length && !errors().length}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>{t("lsp.noProblems")}</Text>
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
      <If when={tools.locationsPanel()}>
        <View testID="lsp-locations-panel" style={{ maxHeight: 195, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: space.cozy, gap: space.base }}>
            <Text style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>
              {tools.locationsPanel()!.title} ({locationRows().length})
            </Text>
            <Input
              testID="locations-filter"
              value={tools.locationsFilter()}
              placeholder={t("lsp.filterLocations")}
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => tools.locationsFilter.set(value)}
              style={{ flex: 1, minWidth: 100, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.base, paddingVertical: space.tight, backgroundColor: colors.background, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
            />
            <IconButton testID="close-locations" icon="x" label={t("lsp.closeLocations")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => tools.locationsPanel.set(null)} />
          </View>
          <Scroll style={{ minHeight: 0 }}>
            <If when={!locationRows().length}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>
                {tools.locationsPanel()!.emptyText}
              </Text>
            </If>
            <Each of={locationRows()} key={(entry) => `${entry.uri}:${entry.line}:${entry.column}:${entry.server}`}>
              {(entry, index) => (
                <Button
                  testID={"lsp-location-" + index()}
                  disabled={entry().path === null}
                  onPress={() => {
                    const item = entry();
                    if (!item.path) return;
                    const targetPath = item.path;
                    void editor.open(targetPath, { path: targetPath, line: item.line, column: item.column })
                      .then(() => setTimeout(() => {
                        if (editor.selected() === targetPath) editor.refs.get(targetPath)?.focus();
                      }, 35))
                      .catch(tools.onError);
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.base, paddingVertical: space.tight }}
                  hoverStyle={{ backgroundColor: colors.accent }}
                >
                  <Text style={{ color: entry().path ? colors.primary : colors.muted, fontSize: fontSize.sm }}>
                    {entry().displayPath}:{entry().line}:{entry().column}
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                    {entry().path ? entry().server : t("lsp.locationOutside", { server: entry().server })}
                  </Text>
                </Button>
              )}
            </Each>
          </Scroll>
        </View>
      </If>
      <If when={hover()}>
        <Overlay
          testID="lsp-hover"
          anchor={hover()?.bounds}
          offset={4}
          margin={8}
          align="start"
          style={{ maxWidth: 420, padding: space.base, backgroundColor: colors.elevated, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}
        >
          <Scroll style={{ maxWidth: 404, maxHeight: 420, minHeight: 0 }}>
            <View style={{ maxWidth: 404, gap: space.cozy }}>
              <Each of={parseHoverMarkdown(hover()!.text)} key="index">
                {(block) => {
                  const item = block();
                  if (item.kind === "rule") {
                    return <View testID="lsp-hover-rule" style={{ height: 1, backgroundColor: colors.border, marginVertical: space.tight }} />;
                  }
                  if (item.kind === "code") {
                    return (
                      <Text testID="lsp-hover-code" style={{ ...hoverTextStyle, fontFamily: font.mono }}>
                        {item.text.length ? item.text : " "}
                      </Text>
                    );
                  }
                  return <HoverParagraph spans={item.spans} />;
                }}
              </Each>
            </View>
          </Scroll>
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
