import { Overlay, Scroll, Text, View, effect, keymap, signal } from "nsh";
import { Input } from "nsh/base";
import { useHost } from "./host";
import { parseTerminalLocation, type FileLocation } from "./terminal/locations";
import { FileIcon } from "./fileIcons";
import { Icon, IconButton, type IconName } from "./Icon";
import { rtlLabel, t } from "./i18n";
import { colors, fontSize, layout, space } from "./theme";
import { Kbd, PanelFrame, PanelRow, Scrim } from "./ui";
import { px } from "./uiScale";

export type PaletteMode = "commands" | "themes" | "languages" | "displayLanguages" | "branches" | "files" | "search" | "documentSymbols" | "workspaceSymbols";
export type Command = {
  id: string;
  label: string;
  /** English title. Palette search matches this as well as `label`. */
  english?: string;
  detail?: string;
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  run: () => void | Promise<void>;
};
export type SymbolPaletteItem = {
  key: string;
  name: string;
  detail: string;
  location: FileLocation | null;
};
type Match = FileLocation & { line: number; column: number; snippet: string };
type Row = {
  key: string;
  label: string;
  detail?: string;
  icon?: IconName;
  fileIcon?: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void | Promise<void>;
};

const title: Record<PaletteMode, string> = {
  commands: "Commands",
  themes: "Themes",
  languages: "Change Language Mode",
  displayLanguages: t("command.selectDisplayLanguage"),
  branches: t("branches.title"),
  files: "Quick Open",
  search: "Search",
  documentSymbols: "Go to symbol in editor",
  workspaceSymbols: "Go to symbol in workspace",
};
const prompt: Record<PaletteMode, string> = {
  commands: "Type a command…",
  themes: "Select a theme…",
  languages: "Select a language…",
  displayLanguages: t("command.selectDisplayLanguage"),
  branches: t("branches.prompt"),
  files: "Open file by name or path:line:column…",
  search: "Search case-sensitive text in workspace…",
  documentSymbols: "Symbol name…",
  workspaceSymbols: "Workspace symbol name…",
};
const modeIcon: Record<PaletteMode, IconName> = {
  commands: "search",
  themes: "sparkles",
  languages: "code",
  displayLanguages: "map",
  branches: "git-branch",
  files: "search",
  search: "search",
  documentSymbols: "code",
  workspaceSymbols: "search",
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

/** Match the visible title or the English title so translated palettes keep English search. */
export function commandMatchesQuery(command: { label: string; english?: string }, query: string): boolean {
  const needle = query.trim();
  if (!needle) return true;
  if (fuzzy(command.label, needle)) return true;
  return Boolean(command.english && fuzzy(command.english, needle));
}

export function CommandPalette(props: {
  mode: PaletteMode;
  /** The rows of the modes that list commands, for what is typed so far. */
  commands: (query: string) => Command[];
  openPaths: string[];
  close: () => void;
  onOpen: (location: FileLocation) => void | Promise<void>;
  onDocumentSymbols?: () => Promise<SymbolPaletteItem[]>;
  onWorkspaceSymbols?: (query: string) => Promise<SymbolPaletteItem[]>;
  onError: (error: unknown) => void;
}) {
  const workspaceHost = useHost();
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
    const openSet = new Set(props.openPaths);
    const open = props.openPaths.filter((path) => fuzzy(path, query));
    const ranked = [...new Set([...paths.slice(0, 1), ...open, ...paths.slice(1)])];
    return ranked.map((path) => {
      const parts = path.split("/");
      const name = parts.pop() || path;
      const dir = parts.join("/");
      const detail = openSet.has(path)
        ? (dir ? `${dir} · Open` : "Open")
        : (dir || "Workspace root");
      return {
        key: path,
        label: name,
        detail,
        fileIcon: path,
        run: () => props.onOpen({ ...location, path }),
      };
    });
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
    if (mode === "commands" || mode === "themes" || mode === "languages" || mode === "displayLanguages" || mode === "branches") {
      results.set(props.commands(value).filter((command) => commandMatchesQuery(command, value)).map((command) => ({
        key: command.id,
        label: command.label,
        detail: command.detail,
        icon: command.icon ?? "command",
        shortcut: command.shortcut,
        disabled: command.disabled,
        run: command.run,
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
          const response: { paths: string[]; truncated: boolean } = JSON.parse(await workspaceHost.quickOpen(location?.path ?? input, 70));
          if (canceled) return;
          results.set(fileResults(response.paths, location?.path ?? input, location));
          truncated.set(response.truncated);
        } else if (mode === "workspaceSymbols") {
          const items = props.onWorkspaceSymbols ? await props.onWorkspaceSymbols(value.trim()) : [];
          if (canceled) return;
          results.set(items.map(symbolRow));
        } else {
          const response: { matches: Match[]; truncated: boolean } = JSON.parse(await workspaceHost.workspaceSearch(value, 100));
          if (canceled) return;
          results.set(response.matches.map((match) => ({
            key: JSON.stringify([match.path, match.line, match.column]),
            label: `${match.path}:${match.line}:${match.column}`,
            detail: match.snippet,
            fileIcon: match.path,
            run: () => props.onOpen(match),
          })));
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
    if (!row || row.disabled) return;
    props.close();
    try { await row.run(); } catch (error) { props.onError(error); }
  }

  function move(step: number) {
    const last = results().length - 1;
    selected.set(last < 0 ? 0 : Math.max(0, Math.min(last, selected() + step)));
  }

  keymap.bind({ up: () => move(-1), down: () => move(1), escape: props.close }, { when: "always", overFocused: true });

  return (
    <Overlay
      onCancel={props.close}
      style={{
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        alignItems: "center",
        paddingTop: px(68),
        paddingHorizontal: space.group,
      }}
    >
      <Scrim testID="command-palette-backdrop" onPress={props.close} />
      <PanelFrame testID="command-palette" width={layout.paletteWidth} maxWidth="100%" maxHeight={px(440)}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            height: px(44),
            paddingHorizontal: space.section,
            gap: space.base,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Icon testID="palette-search-icon" name={modeIcon[props.mode]} size={layout.icon} color={colors.muted} />
          <Input
            testID="palette-query"
            autoFocus
            value={query()}
            placeholder={prompt[props.mode]}
            autoCorrect={false}
            autoCapitalize="none"
            onChange={({ value }) => query.set(value)}
            onSubmit={() => { void execute(); }}
            style={{
              flex: 1,
              minWidth: 0,
              color: colors.foreground,
              fontSize: fontSize.base,
              backgroundColor: "transparent",
              borderWidth: 0,
              paddingHorizontal: 0,
              paddingVertical: space.snug,
            }}
          />
          <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{title[props.mode]}</Text>
          <IconButton testID="close-palette" icon="x" label="Close" size={layout.controlXs} iconSize={layout.iconXs} onPress={props.close} />
        </View>
        <If when={results().length > 0} else={
          <View style={{ paddingHorizontal: space.group, paddingVertical: space.wide, alignItems: "center" }}>
            <Text style={{ color: failure() ? colors.destructive : colors.muted, fontSize: fontSize.sm }}>
              {failure() || (pending() ? "Searching…" : placeholder())}
            </Text>
          </View>
        }>
          <Scroll style={{ maxHeight: px(332), minHeight: 0 }}>
            <View style={{ padding: space.cozy, gap: px(2) }}>
              <Each of={results()} key={(row) => row.key}>
                {(row, index) => {
                  const isSelected = () => selected() === index();
                  return (
                    <PanelRow
                      testID={"palette-" + row().key.replace(/:/g, "-")}
                      onPress={() => execute(row())}
                      selected={isSelected()}
                      disabled={row().disabled}
                    >
                      <View style={{ width: layout.icon, height: layout.icon, alignItems: "center", justifyContent: "center" }}>
                        <If when={row().fileIcon} else={<Icon name={row().icon ?? "command"} size={layout.iconSm} color={isSelected() ? colors.foreground : colors.muted} />}>
                          <FileIcon name={row().fileIcon!} kind="file" size={layout.iconSm + 1} />
                        </If>
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: isSelected() ? 500 : 400, ...(props.mode === "commands" || props.mode === "displayLanguages" ? rtlLabel : {}) }}>
                          {row().label}
                        </Text>
                        <If when={row().detail}>
                          <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>
                            {row().detail}
                          </Text>
                        </If>
                      </View>
                      <If when={row().shortcut || isSelected()}>
                        <Kbd testID={"palette-kbd-" + row().key} keys={row().shortcut || "↵"} highlighted={isSelected()} />
                      </If>
                    </PanelRow>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </If>
        <View
          style={{
            height: px(28),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: space.section,
            backgroundColor: colors.surface,
            borderTopWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.section }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
              <Kbd keys="↑↓" />
              <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>Move</Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
              <Kbd keys="↵" />
              <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>Select</Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
              <Kbd keys="Esc" />
              <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>Close</Text>
            </View>
          </View>
          <If when={failure() || pending() || truncated() || results().length > 0}>
            <Text style={{ color: failure() ? colors.destructive : colors.subtle, fontSize: fontSize.label }}>
              {failure()
                ? "Error"
                : pending()
                  ? "Searching…"
                  : truncated()
                    ? `${results().length}+ results`
                    : `${results().length} ${results().length === 1 ? "result" : "results"}`}
            </Text>
          </If>
        </View>
      </PanelFrame>
    </Overlay>
  );
}
