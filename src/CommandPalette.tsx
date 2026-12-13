import { Scroll, Text, View, effect, keymap, signal } from "nsh";
import { Button, Input } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { parseTerminalLocation, type FileLocation } from "./TerminalPane";
import { IconButton } from "./Icon";
import { colors, fontSize, layout, radius, space } from "./theme";

export type PaletteMode = "commands" | "files" | "search" | "documentSymbols" | "workspaceSymbols";
export type Command = { id: string; label: string; shortcut?: string; run: () => void | Promise<void> };
export type SymbolPaletteItem = {
  key: string;
  name: string;
  detail: string;
  location: FileLocation | null;
};
type Match = FileLocation & { line: number; column: number; snippet: string };
type Row = { key: string; label: string; detail?: string; run: () => void | Promise<void> };

const title: Record<PaletteMode, string> = {
  commands: "Command palette",
  files: "Quick open",
  search: "Search in files",
  documentSymbols: "Go to symbol in editor",
  workspaceSymbols: "Go to symbol in workspace",
};
const prompt: Record<PaletteMode, string> = {
  commands: "Find a command",
  files: "File name or path:line:column",
  search: "Case-sensitive text",
  documentSymbols: "Symbol name",
  workspaceSymbols: "Workspace symbol name",
};

function fuzzy(value: string, query: string) {
  const text = value.toLowerCase();
  let offset = 0;
  for (const character of query.toLowerCase()) {
    const found = text.indexOf(character, offset);
    if (found === -1) return false;
    offset = found + character.length;
  }
  return true;
}

export function CommandPalette(props: {
  mode: PaletteMode;
  commands: Command[];
  openPaths: string[];
  close: () => void;
  onOpen: (location: FileLocation) => void | Promise<void>;
  onDocumentSymbols?: () => Promise<SymbolPaletteItem[]>;
  onWorkspaceSymbols?: (query: string) => Promise<SymbolPaletteItem[]>;
  onError: (error: unknown) => void;
}) {
  const query = signal("");
  const results = signal<Row[]>([]);
  const truncated = signal(false);
  const pending = signal(false);
  const failure = signal("");
  const selected = signal(0);
  let docSymbolsPromise: Promise<SymbolPaletteItem[]> | null = null;
  let lastDocMode = false;
  const placeholder = () => props.mode === "search" && !query() ? "Type text to find it in the workspace" : "No matches";

  function symbolRow(item: SymbolPaletteItem): Row {
    return {
      key: item.key,
      label: item.name,
      detail: item.detail,
      run: () => {
        if (!item.location) {
          throw new Error("Symbol is outside the open workspace");
        }
        return props.onOpen(item.location);
      },
    };
  }

  function fileResults(paths: string[], query: string, location: FileLocation | undefined): Row[] {
    const open = props.openPaths.filter((path) => fuzzy(path, query));
    const ranked = [...new Set([...paths.slice(0, 1), ...open, ...paths.slice(1)])];
    return ranked.map((path) => ({ key: path, label: path, run: () => props.onOpen({ ...location, path }) }));
  }

  effect(() => {
    const mode = props.mode;
    const value = query();
    selected.set(0);
    failure.set("");
    truncated.set(false);
    if (mode !== "documentSymbols") {
      docSymbolsPromise = null;
      lastDocMode = false;
    }
    if (mode === "commands") {
      results.set(props.commands.filter((command) => fuzzy(command.label, value.trim())).map((command) => ({
        key: command.id, label: command.label, detail: command.shortcut, run: command.run,
      })));
      pending.set(false);
      return;
    }
    if (mode === "documentSymbols") {
      results.set([]);
      pending.set(true);
      let canceled = false;
      if (!lastDocMode || !docSymbolsPromise) {
        lastDocMode = true;
        docSymbolsPromise = props.onDocumentSymbols ? props.onDocumentSymbols() : Promise.resolve([]);
      }
      void docSymbolsPromise.then((items) => {
        if (canceled) return;
        const needle = value.trim();
        const filtered = needle
          ? items.filter((item) => fuzzy(item.name, needle) || fuzzy(item.detail, needle))
          : items;
        results.set(filtered.map(symbolRow));
      }).catch((error) => {
        if (!canceled) failure.set(error instanceof Error ? error.message : String(error));
      }).finally(() => {
        if (!canceled) pending.set(false);
      });
      return () => { canceled = true; };
    }
    if (mode === "search" && !value) {
      results.set([]);
      pending.set(false);
      return;
    }
    results.set([]);
    pending.set(true);
    let canceled = false;
    const timer = setTimeout(async () => {
      try {
        if (mode === "files") {
          const input = value.trim();
          const location = input.includes(":") ? parseTerminalLocation(input) : undefined;
          const response: { paths: string[]; truncated: boolean } = JSON.parse(await WorkspaceHost.quickOpen(location?.path ?? input, 70));
          if (canceled) return;
          results.set(fileResults(response.paths, location?.path ?? input, location));
          truncated.set(response.truncated);
        } else if (mode === "workspaceSymbols") {
          const items = props.onWorkspaceSymbols ? await props.onWorkspaceSymbols(value.trim()) : [];
          if (canceled) return;
          results.set(items.map(symbolRow));
        } else {
          const response: { matches: Match[]; truncated: boolean } = JSON.parse(await WorkspaceHost.workspaceSearch(value, 100));
          if (canceled) return;
          results.set(response.matches.map((match) => ({ key: JSON.stringify([match.path, match.line, match.column]),
            label: `${match.path}:${match.line}:${match.column}`, detail: match.snippet, run: () => props.onOpen(match) })));
          truncated.set(response.truncated);
        }
      } catch (error) {
        if (!canceled) failure.set(error instanceof Error ? error.message : String(error));
      } finally {
        if (!canceled) pending.set(false);
      }
    }, mode === "files" ? 100 : mode === "workspaceSymbols" ? 120 : 180);
    return () => { canceled = true; clearTimeout(timer); };
  });

  async function execute(row = results()[selected()]) {
    if (!row) return;
    props.close();
    try { await row.run(); } catch (error) { props.onError(error); }
  }

  function move(step: number) {
    const last = results().length - 1;
    selected.set(last < 0 ? 0 : Math.max(0, Math.min(last, selected() + step)));
  }

  keymap.bind({ up: () => move(-1), down: () => move(1), escape: props.close }, { when: "always", overFocused: true });

  return (
    <View testID="command-palette" style={{ padding: space.base, gap: space.cozy, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600, flex: 1 }}>{title[props.mode]}</Text>
        <IconButton testID="close-palette" icon="x" label="Close" size={layout.controlXs} iconSize={layout.iconXs} onPress={props.close} />
      </View>
      <Input testID="palette-query" autoFocus value={query()} placeholder={prompt[props.mode]} autoCorrect={false} autoCapitalize="none"
        onChange={({ value }) => query.set(value)} onSubmit={() => { void execute(); }}
        style={{ color: colors.foreground, minHeight: 32, padding: space.cozy, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
      <Scroll style={{ maxHeight: 236, minHeight: 0 }}>
        <Each of={results()} key={(row) => row.key}>
          {(row, index) => <Button testID={"palette-" + row().key} onPress={() => execute(row())} selected={selected() === index()}
            style={{ padding: space.cozy, gap: space.tight, borderRadius: radius.base }} selectedStyle={{ backgroundColor: colors.selected }} hoverStyle={{ backgroundColor: colors.accent }}>
            <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.base }}>{row().label}</Text>
            <If when={row().detail}><Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>{row().detail}</Text></If>
          </Button>}
        </Each>
      </Scroll>
      <If when={failure() || pending() || !results().length || truncated()}>
        <Text style={{ color: failure() ? colors.destructive : colors.muted, fontSize: fontSize.sm, padding: space.tight }}>
          {failure() || (pending() ? "Searching…" : !results().length ? placeholder() : "Showing a limited set of results")}
        </Text>
      </If>
    </View>
  );
}
