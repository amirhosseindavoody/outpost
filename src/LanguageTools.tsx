import { Overlay, Scroll, Text, View, cleanup, signal } from "nsh";
import { Button, type EditorCompletionItem, type EditorCompletionRequest, type EditorDefinitionRequest,
  type EditorDiagnostic, type EditorEdit, type EditorHoverEvent, type EditorPosition, type EditorRange } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import type { FileEditorState } from "./FileEditor";
import { isDisconnectError } from "./session";
import type { Bounds } from "nsh/types";

type Feature = "diagnostics" | "hover" | "completion" | "definition" | "formatting";
type Server = { name: string; error: string | null; result: unknown };
type Reply = { revision: number; servers: Server[] };
type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Markup = { value: string };
type Diagnostic = { range: Range; message: string; source?: string; severity?: number; code?: string | number };
type TextEdit = { range?: Range; replace?: Range; newText: string };
type Completion = { label: string; detail?: string; documentation?: string | Markup; insertText?: string;
  filterText?: string; sortText?: string; textEdit?: TextEdit; insertTextFormat?: number; additionalTextEdits?: TextEdit[] };
type Definition = { uri?: string; range?: Range; targetUri?: string; targetSelectionRange?: Range };

const aliases: Record<string, string> = { py: "python", pyi: "python", rs: "rust", js: "javascript", jsx: "javascriptreact", ts: "typescript", tsx: "typescriptreact", md: "markdown", yml: "yaml", sh: "shellscript", cs: "csharp", cpp: "cpp", hpp: "cpp" };
const severities = ["error", "warning", "info", "hint"] as const;
const linkStyle = { color: "#8be0c2", fontSize: 12 };

function language(path: string) {
  const ext = path.split("/").pop()?.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase();
  return ext ? aliases[ext] ?? ext : null;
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

export function createLanguageTools(editor: FileEditorState, onError: (failure: unknown) => void) {
  const problems = signal(false);
  const errorsOnly = signal(false);
  const diagnostics = signal<{ path: string; revision: number; items: EditorDiagnostic[]; errors: string[] } | null>(null);
  const hoverCard = signal<{ path: string; text: string; bounds: Bounds } | null>(null);
  let tooltipSequence = 0;
  let completionSequence = 0;
  let completionTimer: number | undefined;
  let pollTimer: number | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    clearTimeout(completionTimer);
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

  function items(path: string) {
    const output = diagnostics();
    const file = editor.active();
    return output?.path === path && file?.revision === output.revision && file.value === file.text ? output.items : [];
  }

  async function collect() {
    if (!editor.connected()) return;
    const file = editor.active();
    if (!file || !language(file.path) || file.value !== file.text || file.stale) return;
    const result = await call(file.path, "diagnostics");
    if (!result) return;
    const items: EditorDiagnostic[] = [];
    const errors: string[] = [];
    for (const server of result.servers) {
      if (server.error) errors.push(`${server.name}: ${server.error}`);
      if (!Array.isArray(server.result)) continue;
      for (const diagnostic of (server.result as Diagnostic[]).slice(0, 200)) {
        const location = range(diagnostic.range);
        if (location && typeof diagnostic.message === "string") items.push({
          range: location, message: diagnostic.message, source: diagnostic.source ?? server.name,
          code: diagnostic.code === undefined ? null : String(diagnostic.code), severity: severities[(diagnostic.severity ?? 1) - 1] ?? "error",
        });
      }
    }
    const next = { path: file.path, revision: result.revision, items, errors };
    if (JSON.stringify(diagnostics()) !== JSON.stringify(next)) diagnostics.set(next);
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
        if (file && !String(failure).includes("stale")) diagnostics.set({ path: file.path, revision: file.revision, items: [], errors: [String(failure)] });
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

  function completion(path: string, event: EditorCompletionRequest) {
    const sequence = ++completionSequence;
    clearTimeout(completionTimer);
    completionTimer = setTimeout(async () => {
      try {
        const reply = await call(path, "completion", event.position);
        if (sequence !== completionSequence || !reply) return;
        const choices: EditorCompletionItem[] = [];
        let incomplete = false;
        for (const server of reply.servers) {
          const result = server.result as Completion[] | { items: Completion[]; isIncomplete?: boolean } | null;
          if (!result) continue;
          if (!Array.isArray(result)) incomplete ||= !!result.isIncomplete;
          for (const item of (Array.isArray(result) ? result : result.items ?? []).slice(0, 100)) {
            // Native Shell accepts one primary plain-text edit per suggestion.
            if (typeof item.label !== "string" || item.insertTextFormat === 2 || item.additionalTextEdits?.length) continue;
            choices.push({ label: item.label, detail: item.detail, documentation: docText(item.documentation),
              insertText: item.textEdit?.newText ?? item.insertText, range: range(item.textEdit?.range ?? item.textEdit?.replace),
              filterText: item.filterText, sortText: item.sortText });
          }
        }
        editor.refs.get(path)?.presentCompletions(event.id, choices, incomplete);
      } catch { /* A stale or unavailable completion is left empty. */ }
    }, event.trigger === "invoked" ? 0 : 100);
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

  async function format() {
    const path = editor.selected();
    if (!path) return;
    try {
      const reply = await call(path, "formatting");
      if (!reply) return;
      const formatter = reply.servers.find((server) => Array.isArray(server.result));
      if (!formatter) throw new Error(reply.servers.find((server) => server.error)?.error ?? "No formatter configured for this file");
      const edits: EditorEdit[] = [];
      for (const edit of formatter.result as TextEdit[]) {
        const location = range(edit.range);
        if (location && typeof edit.newText === "string") edits.push({ range: location, text: edit.newText });
      }
      if (edits.length) editor.refs.get(path)?.edit(edits);
    } catch (failure) { onError(failure); }
  }

  return { items, hover, hoverCard, clearHover, completion, definition, problems, errorsOnly, diagnostics, format };
}

export function LanguagePanels(props: { tools: ReturnType<typeof createLanguageTools>; editor: FileEditorState }) {
  const { tools, editor } = props;
  const rows = () => tools.items(editor.selected() ?? "").filter((item) => !tools.errorsOnly() || item.severity === "error");
  const errors = () => tools.diagnostics()?.path === editor.selected() ? tools.diagnostics()?.errors ?? [] : [];
  const hover = () => tools.hoverCard()?.path === editor.selected() ? tools.hoverCard() : null;
  return (
    <>
      <If when={tools.problems()}>
        <View testID="problems-panel" style={{ maxHeight: 160, borderTopWidth: 1, borderColor: "#2e3947", backgroundColor: "#191f28" }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: 6, gap: 10 }}>
            <Text style={{ color: "#eaf0f6", fontWeight: 700, fontSize: 12, flex: 1 }}>Problems</Text>
            <Button testID="filter-problems" onPress={() => tools.errorsOnly.set(!tools.errorsOnly())}><Text style={linkStyle}>{tools.errorsOnly() ? "Errors only" : "All severities"}</Text></Button>
          </View>
          <Scroll style={{ minHeight: 0 }}>
            <If when={!rows().length && !errors().length}><Text style={{ color: "#a4b3c4", fontSize: 12, padding: 7 }}>No problems reported for this file</Text></If>
            <Each of={errors()}>{(error) => <Text style={{ color: "#ffb9a8", fontSize: 12, padding: 5 }}>{error()}</Text>}</Each>
            <Each of={rows()}>
              {(item) => <Button onPress={() => {
                const path = editor.selected();
                if (path) editor.select(path, { path, line: item().range.start.line + 1, column: item().range.start.column + 1 });
              }} style={{ padding: 5 }}>
                <Text style={{ color: item().severity === "error" ? "#ffb9a8" : "#eaf0f6", fontSize: 12 }}>
                  {item().range.start.line + 1}:{item().range.start.column + 1} {item().message} · {item().source}
                </Text>
              </Button>}
            </Each>
          </Scroll>
        </View>
      </If>
      <If when={hover()}>
        <Overlay anchor={hover()?.bounds} offset={4} margin={8} align="start" style={{ width: 360, maxHeight: 185, padding: 9, backgroundColor: "#1e2631", borderRadius: 4, borderWidth: 1, borderColor: "#2e3947" }}>
          <Scroll><Text testID="lsp-hover" style={{ color: "#eaf0f6", fontFamily: "monospace", fontSize: 12 }}>{hover()?.text}</Text></Scroll>
        </Overlay>
      </If>
    </>
  );
}
