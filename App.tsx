import { batch, keymap, mount, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { WorkspaceHost } from "outpost-native";
import { TerminalPane, type FileLocation } from "./src/TerminalPane";
import { createFileEditor, FileEditor } from "./src/FileEditor";
import { CommandPalette, type Command, type PaletteMode } from "./src/CommandPalette";
import { entryGlyph } from "./src/fileGlyphs";

type Entry = { name: string; kind: "directory" | "file" | "other" };
type Workspace = { root: string; host: string | null; entries: Entry[] };
type RemoteUpgrade = { host: string; pid: number; version: string };

const color = {
  canvas: "#11151b",
  sidebar: "#191f28",
  bar: "#1e2631",
  border: "#2e3947",
  text: "#eaf0f6",
  muted: "#a4b3c4",
  accent: "#8be0c2",
  selected: "#263d3c",
  error: "#ffb9a8",
};

function App() {
  const workspace = signal<Workspace | null>(null);
  const folder = signal("");
  const entries = signal<Entry[]>([]);
  const explorerFilter = signal("");
  const error = signal("");
  const busy = signal(false);
  const upgrade = signal<RemoteUpgrade | null>(null);
  const palette = signal<PaletteMode | null>(null);
  let startTerminal: (() => Promise<void>) | undefined;
  let explorerFilterInput: { focus(): void } | undefined;
  let navigation = 0;
  const editor = createFileEditor(reportError, (path) => {
    const parent = path.split("/").slice(0, -1).join("/");
    if (folder() === parent) void listFolder(parent).catch(reportError);
  });

  function reportError(failure: unknown) {
    error.set(failure instanceof Error ? failure.message : String(failure));
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (failure) {
      reportError(failure);
    } finally {
      busy.set(false);
    }
  }

  function connect(approveUpgrade = false) {
    return run(async () => {
      upgrade.set(null);
      const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.open(approveUpgrade));
      if ("upgrade" in opened) {
        upgrade.set(opened.upgrade);
        return;
      }
      workspace.set(opened);
      entries.set(opened.entries);
      folder.set("");
      explorerFilter.set("");
    });
  }

  function navigate(path: string) {
    return run(() => listFolder(path));
  }

  async function listFolder(path: string) {
    const request = ++navigation;
    const changedFolder = path !== folder();
    const listed: Entry[] = JSON.parse(await WorkspaceHost.list(path || "."));
    if (request === navigation) batch(() => {
      entries.set(listed);
      folder.set(path);
      if (changedFolder) explorerFilter.set("");
    });
  }

  const nonGitEntries = () => entries().filter((entry) => entry.name !== ".git");
  const visibleEntries = () => {
    const query = explorerFilter().trim().toLowerCase();
    return nonGitEntries().filter((entry) => !query || entry.name.toLowerCase().includes(query));
  };

  function followDirectory(cwd: string) {
    const root = workspace()?.root;
    if (!root) return;
    const prefix = root.endsWith("/") ? root : root + "/";
    const relative = cwd === root ? "" : cwd.startsWith(prefix) ? cwd.slice(prefix.length) : undefined;
    if (relative === undefined || relative === folder()) {
      navigation++;
      return;
    }
    void listFolder(relative).catch(reportError);
  }

  function openFile(path: string, location?: FileLocation) {
    return run(() => editor.open(path, location));
  }

  function showPalette(mode: PaletteMode) {
    if (workspace()) palette.set(palette() === mode ? null : mode);
  }

  const commands: Command[] = [
    { id: "quick-open", label: "Quick open", shortcut: keymap.label("mod+p"), run: () => showPalette("files") },
    { id: "search", label: "Search in files", shortcut: keymap.label("mod+shift+f"), run: () => showPalette("search") },
    { id: "save", label: "Save file", shortcut: keymap.label("mod+s"), run: () => editor.save() },
    { id: "save-all", label: "Save all files", shortcut: keymap.label("mod+shift+s"), run: editor.saveAll },
    { id: "wrap", label: "Toggle word wrap", run: editor.toggleWrap },
    { id: "terminal", label: "New terminal", run: () => startTerminal?.() },
    { id: "refresh", label: "Refresh explorer", run: () => navigate(folder()) },
    { id: "filter-explorer", label: "Filter explorer", run: () => { setTimeout(() => explorerFilterInput?.focus(), 0); } },
  ];
  keymap.bind("mod+p", () => showPalette("files"));
  keymap.bind("mod+shift+p", () => showPalette("commands"), { when: "always" });
  keymap.bind("mod+shift+f", () => showPalette("search"), { when: "always" });

  void connect();

  return (
    <View style={{ flex: 1, backgroundColor: color.canvas }}>
      <View style={{
        height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 17, gap: 17,
        backgroundColor: color.bar, borderBottomWidth: 1, borderColor: color.border,
      }}>
        <Text style={{ color: color.accent, fontSize: 18, fontWeight: 750 }}>outpost</Text>
        <If when={workspace()}>
          <Text class="truncate" style={{ color: color.text, fontSize: 13, flex: 1 }}>
            {workspace()?.root}
          </Text>
          <Text style={{ color: color.muted, fontSize: 12 }}>{workspace()?.host || "Local"}</Text>
          <Button testID="open-quick-open" onPress={() => showPalette("files")} style={{ padding: 5 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Quick open</Text>
          </Button>
          <Button testID="open-command-palette" onPress={() => showPalette("commands")} style={{ padding: 5 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Commands</Text>
          </Button>
        </If>
      </View>
      <Each of={palette() ? [palette()!] : []} key={(mode) => mode}>
        {(mode) => <CommandPalette mode={mode()} commands={commands} openPaths={editor.files().map((file) => file.path)}
          close={() => palette.set(null)} onError={reportError} onOpen={(location) => openFile(location.path, location)} />}
      </Each>
      <If when={error()}>
        <View style={{ paddingHorizontal: 16, paddingVertical: 9, backgroundColor: "#3b2a2a" }}>
          <Text testID="workspace-error" style={{ color: color.error, fontSize: 13 }}>{error()}</Text>
        </View>
      </If>
      <If when={workspace()} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 13 }}>
          <If when={upgrade()} else={
            <Text style={{ color: color.text, fontSize: 15 }}>{busy() ? "Opening workspace…" : "Workspace unavailable"}</Text>
          }>
            <Text testID="remote-upgrade" style={{ color: color.text, fontSize: 15 }}>Replace the running daemon on {upgrade()?.host}?</Text>
            <Text style={{ color: color.muted, fontSize: 13 }}>
              {upgrade()?.version || "Unknown version"} (PID {upgrade()?.pid}). This will disconnect its clients and close running terminals.
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button testID="confirm-remote-upgrade" onPress={() => connect(true)} style={{ padding: 9, backgroundColor: color.selected, borderRadius: 5 }}>
                <Text style={{ color: color.accent }}>Replace and connect</Text>
              </Button>
              <Button testID="cancel-remote-upgrade" onPress={() => upgrade.set(null)} style={{ padding: 9, backgroundColor: color.bar, borderRadius: 5 }}>
                <Text style={{ color: color.text }}>Cancel</Text>
              </Button>
            </View>
          </If>
          <If when={!busy() && !upgrade()}>
            <Button testID="retry-connection" onPress={() => connect()} style={{ padding: 9, backgroundColor: color.bar, borderRadius: 5 }}>
              <Text style={{ color: color.accent }}>Retry connection</Text>
            </Button>
          </If>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <View style={{ width: 248, minHeight: 0, backgroundColor: color.sidebar, borderRightWidth: 1, borderColor: color.border }}>
            <View style={{ padding: 13, gap: 7, borderBottomWidth: 1, borderColor: color.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Explorer</Text>
                <Button testID="refresh-explorer" onPress={() => navigate(folder())} disabled={busy()} style={{ padding: 4 }}>
                  <Text style={{ color: color.accent, fontSize: 12 }}>Refresh</Text>
                </Button>
              </View>
              <Text testID="folder-path" class="truncate" style={{ color: color.muted, fontSize: 12 }}>
                {folder() || "Workspace root"}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Input testID="explorer-filter" ref={(ref) => { explorerFilterInput = ref; }}
                  value={explorerFilter()} placeholder="Filter files" autoCorrect={false} autoCapitalize="none"
                  onChange={({ value }) => explorerFilter.set(value)}
                  style={{ flex: 1, color: color.text, fontSize: 12, paddingHorizontal: 7, paddingVertical: 5, backgroundColor: color.canvas, borderRadius: 4 }} />
                <If when={explorerFilter()}>
                  <Button testID="clear-explorer-filter" onPress={() => explorerFilter.set("")} style={{ padding: 4 }}>
                    <Text style={{ color: color.muted, fontSize: 12 }}>×</Text>
                  </Button>
                </If>
              </View>
            </View>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ padding: 7, gap: 2 }}>
                <If when={folder()}>
                  <Button testID="parent-folder" onPress={() => navigate(folder().split("/").slice(0, -1).join("/"))}
                    disabled={busy()} style={{ padding: 8, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                    <Text style={{ color: color.accent, fontSize: 13 }}>↑ Parent folder</Text>
                  </Button>
                </If>
                <Each of={visibleEntries()} key={(entry) => entry.name}>
                  {(entry) => {
                    const path = () => folder() ? folder() + "/" + entry().name : entry().name;
                    const isFolder = () => entry().kind === "directory";
                    const glyph = () => entryGlyph(entry().name, entry().kind);
                    return (
                      <Button testID={"entry-" + entry().name} selected={editor.selected() === path()}
                        disabled={busy() || entry().kind === "other"}
                        onPress={() => isFolder() ? navigate(path()) : openFile(path())}
                        style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 8, borderRadius: 4 }}
                        hoverStyle={{ backgroundColor: color.bar }} selectedStyle={{ backgroundColor: color.selected }}>
                        <Text testID={"entry-glyph-" + entry().name} style={{ width: 22, color: glyph().color, fontSize: 12, fontWeight: 700, fontFamily: "monospace" }}>
                          {glyph().glyph}
                        </Text>
                        <Text class="truncate" style={{ flex: 1, color: color.text, fontSize: 13 }}>{entry().name}</Text>
                      </Button>
                    );
                  }}
                </Each>
                <If when={!visibleEntries().length}>
                  <Text style={{ color: color.muted, padding: 8, fontSize: 13 }}>
                    {nonGitEntries().length ? "No matching files or folders" : "This folder is empty"}
                  </Text>
                </If>
              </View>
            </Scroll>
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <FileEditor editor={editor} folder={folder()} onError={reportError} />
            <TerminalPane onDirectory={followDirectory} onError={reportError} onSpawnReady={(spawn) => { startTerminal = spawn; }}
              onFile={(location) => openFile(location.path, location)} />
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
