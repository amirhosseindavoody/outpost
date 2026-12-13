import { batch, effect, keymap, mount, Scroll, signal, Text, View } from "nsh";
import { AlertDialog, Button, Input, Tab, Tabs } from "nsh/base";
import { Window } from "nsh/desktop";
import { WorkspaceHost } from "outpost-native";
import { TerminalPane, type FileLocation } from "./src/TerminalPane";
import { createFileEditor, FileEditor } from "./src/FileEditor";
import { CommandPalette, type Command, type PaletteMode } from "./src/CommandPalette";
import { entryGlyph } from "./src/fileGlyphs";
import { SourceControl } from "./src/SourceControl";
import { DiffPane } from "./src/DiffPane";
import { SettingsView, type SettingsScope } from "./src/SettingsView";
import type { GitDiffSnapshot, GitEntry, GitStatusSnapshot } from "./src/gitTree";
import {
  isHiddenEntry,
  isPlainObject,
  resolveEffectiveSettings,
  tryParseJsonObject,
  type ConfigPayload,
  type KeybindingContext,
} from "./src/settings";
import {
  resolveBindingsForContext,
  shortcutForAction,
  usesModifierOrFunctionKey,
  type KeyAction,
} from "./src/keybindings";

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
  const sidebar = signal<"explorer" | "git">("explorer");
  const folder = signal("");
  const entries = signal<Entry[]>([]);
  const explorerFilter = signal("");
  const gitStatus = signal<GitStatusSnapshot | null>(null);
  const gitLoading = signal(false);
  const activeDiff = signal<GitDiffSnapshot | null>(null);
  const error = signal("");
  const busy = signal(false);
  const upgrade = signal<RemoteUpgrade | null>(null);
  const palette = signal<PaletteMode | null>(null);
  const settingsOpen = signal<SettingsScope | null>(null);
  const clientConfig = signal<ConfigPayload>({ path: null, json: "{}" });
  const daemonConfig = signal<ConfigPayload>({ path: null, json: "{}" });
  const workspaceConfig = signal<ConfigPayload>({ path: null, json: "{}" });
  const editorFocused = signal(false);
  const terminalFocused = signal(false);
  let startTerminal: (() => Promise<void>) | undefined;
  let explorerFilterInput: { focus(): void } | undefined;
  let navigation = 0;
  const editor = createFileEditor(reportError, (path) => {
    const parent = path.split("/").slice(0, -1).join("/");
    if (folder() === parent) void listFolder(parent).catch(reportError);
    if (gitStatus() !== null || sidebar() === "git") void runGit(loadGitStatus);
  });

  const effective = () => resolveEffectiveSettings(clientConfig().json, workspaceConfig().json, editor.storageWrap());
  const focusContext = (): KeybindingContext =>
    terminalFocused() ? "terminal" : editorFocused() ? "editor" : "global";

  function syncExplicitWrap(clientJson: string, workspaceJson: string) {
    const wsEditor = tryParseJsonObject(workspaceJson).editor;
    if (isPlainObject(wsEditor) && typeof wsEditor.wordWrap === "boolean") {
      editor.applyDefaultWrap(wsEditor.wordWrap, true);
      return;
    }
    const clientEditor = tryParseJsonObject(clientJson).editor;
    if (isPlainObject(clientEditor) && typeof clientEditor.wordWrap === "boolean") {
      editor.applyDefaultWrap(clientEditor.wordWrap, true);
    }
  }

  async function loadClientConfig() {
    try {
      const loaded: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfig());
      clientConfig.set(loaded);
      syncExplicitWrap(loaded.json, workspaceConfig().json);
    } catch (failure) {
      reportError(failure);
    }
  }

  async function loadRemoteConfigs() {
    try {
      const [daemonRaw, workspaceRaw] = await Promise.all([
        WorkspaceHost.daemonConfig(),
        WorkspaceHost.workspaceConfig(),
      ]);
      const nextDaemon: ConfigPayload = JSON.parse(daemonRaw);
      const nextWorkspace: ConfigPayload = JSON.parse(workspaceRaw);
      batch(() => {
        daemonConfig.set(nextDaemon);
        workspaceConfig.set(nextWorkspace);
      });
      syncExplicitWrap(clientConfig().json, nextWorkspace.json);
    } catch (failure) {
      reportError(failure);
    }
  }

  async function reloadDaemonConfig() {
    await run(async () => {
      const reloaded: ConfigPayload = JSON.parse(await WorkspaceHost.daemonReload());
      daemonConfig.set(reloaded);
    });
  }

  function openSettings(initialScope: SettingsScope = "local") {
    if (!workspace() && initialScope !== "local") return;
    settingsOpen.set(settingsOpen() === initialScope ? null : initialScope);
    if (settingsOpen()) {
      void loadClientConfig();
      if (workspace()) void loadRemoteConfigs();
    }
  }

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

  async function runGit(action: () => Promise<void>) {
    if (gitLoading()) return;
    gitLoading.set(true);
    error.set("");
    try {
      await action();
    } catch (failure) {
      reportError(failure);
    } finally {
      gitLoading.set(false);
    }
  }

  async function loadGitStatus() {
    const next: GitStatusSnapshot = JSON.parse(await WorkspaceHost.gitStatus());
    gitStatus.set(next);
    const diff = activeDiff();
    if (diff) {
      if (!next.repo || !next.entries.some((entry) => entry.path === diff.path)) {
        activeDiff.set(null);
      } else {
        activeDiff.set(JSON.parse(await WorkspaceHost.gitDiff(diff.path)));
      }
    }
  }

  function switchSidebar(tab: "explorer" | "git") {
    sidebar.set(tab);
    if (tab === "git") void runGit(loadGitStatus);
  }

  function connect(approveUpgrade = false) {
    return run(async () => {
      upgrade.set(null);
      const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.open(approveUpgrade));
      if ("upgrade" in opened) {
        upgrade.set(opened.upgrade);
        return;
      }
      batch(() => {
        workspace.set(opened);
        entries.set(opened.entries);
        folder.set("");
        explorerFilter.set("");
        gitStatus.set(null);
        activeDiff.set(null);
      });
      void loadRemoteConfigs();
      if (sidebar() === "git") void runGit(loadGitStatus);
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

  const unhiddenEntries = () => {
    const patterns = effective().hiddenPatterns;
    return entries().filter((entry) => !isHiddenEntry(entry.name, patterns));
  };
  const visibleEntries = () => {
    const query = explorerFilter().trim().toLowerCase();
    return unhiddenEntries().filter((entry) => !query || entry.name.toLowerCase().includes(query));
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
    return run(async () => {
      await editor.open(path, location);
      activeDiff.set(null);
      settingsOpen.set(null);
    });
  }

  function openDiff(path: string) {
    return runGit(async () => {
      const diff: GitDiffSnapshot = JSON.parse(await WorkspaceHost.gitDiff(path));
      activeDiff.set(diff);
      settingsOpen.set(null);
    });
  }

  function stageEntry(path: string) {
    return runGit(async () => {
      await WorkspaceHost.gitStage(path);
      await loadGitStatus();
    });
  }

  function unstageEntry(path: string) {
    return runGit(async () => {
      await WorkspaceHost.gitUnstage(path);
      await loadGitStatus();
    });
  }

  async function revertEntry(entry: GitEntry) {
    const hasStaged = entry.staged !== " " && entry.staged !== "?";
    const result = await AlertDialog.show({
      title: `Revert ${entry.path}?`,
      description: hasStaged
        ? "Restore from HEAD? Both staged and working tree changes will be discarded."
        : "Restore from HEAD? Working tree changes will be discarded.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "confirm", label: "Revert", role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    await runGit(async () => {
      await WorkspaceHost.gitRevert(entry.path);
      const syncPaths = entry.original_path ? [entry.path, entry.original_path] : [entry.path];
      await editor.syncExternal(syncPaths);
      await listFolder(folder());
      await loadGitStatus();
    });
  }

  async function removeUntrackedEntry(entry: GitEntry) {
    const result = await AlertDialog.show({
      title: `Delete ${entry.path}?`,
      description: "Delete this untracked file from disk? This cannot be undone.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "confirm", label: "Delete", role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    await runGit(async () => {
      await WorkspaceHost.gitRemoveUntracked(entry.path);
      await editor.syncExternal([entry.path]);
      await listFolder(folder());
      await loadGitStatus();
    });
  }

  async function commitChanges(message: string) {
    let committed = false;
    await runGit(async () => {
      await WorkspaceHost.gitCommit(message);
      committed = true;
      await loadGitStatus();
    });
    return committed;
  }

  function showPalette(mode: PaletteMode) {
    if (workspace()) palette.set(palette() === mode ? null : mode);
  }

  function runKeyAction(action: string) {
    switch (action) {
      case "quickOpen":
        showPalette("files");
        break;
      case "commands":
        showPalette("commands");
        break;
      case "search":
        showPalette("search");
        break;
      case "settings":
        openSettings();
        break;
      case "save":
        void editor.save().catch(reportError);
        break;
      case "saveAll":
        void editor.saveAll().catch(reportError);
        break;
      case "explorer":
        switchSidebar("explorer");
        break;
      case "sourceControl":
        switchSidebar("git");
        break;
      case "toggleWrap":
        void editor.toggleWrap().catch(reportError);
        break;
      case "newTerminal":
        void startTerminal?.();
        break;
      case "refreshExplorer":
        if (workspace()) void navigate(folder());
        break;
      case "gitRefresh":
        if (workspace()) void runGit(loadGitStatus);
        break;
    }
  }

  const shortcut = (action: KeyAction) =>
    shortcutForAction(effective().keybindings, action, focusContext());

  const commands = (): Command[] => [
    { id: "quick-open", label: "Quick open", shortcut: shortcut("quickOpen"), run: () => showPalette("files") },
    { id: "search", label: "Search in files", shortcut: shortcut("search"), run: () => showPalette("search") },
    { id: "settings", label: "Open Settings", shortcut: shortcut("settings"), run: () => openSettings("local") },
    { id: "daemon-reload", label: "Reload daemon config", run: reloadDaemonConfig },
    { id: "save", label: "Save file", shortcut: shortcut("save"), run: () => editor.save() },
    { id: "save-all", label: "Save all files", shortcut: shortcut("saveAll"), run: editor.saveAll },
    { id: "wrap", label: "Toggle word wrap", shortcut: shortcut("toggleWrap"), run: editor.toggleWrap },
    { id: "terminal", label: "New terminal", shortcut: shortcut("newTerminal"), run: () => startTerminal?.() },
    { id: "refresh", label: "Refresh explorer", shortcut: shortcut("refreshExplorer"), run: () => navigate(folder()) },
    { id: "filter-explorer", label: "Filter explorer", run: () => { switchSidebar("explorer"); setTimeout(() => explorerFilterInput?.focus(), 0); } },
    { id: "explorer", label: "Show Explorer", shortcut: shortcut("explorer"), run: () => switchSidebar("explorer") },
    { id: "source-control", label: "Show Source Control", shortcut: shortcut("sourceControl"), run: () => switchSidebar("git") },
    { id: "git-refresh", label: "Refresh Source Control", shortcut: shortcut("gitRefresh"), run: () => runGit(loadGitStatus) },
  ];

  effect(() => {
    const activeBindings = resolveBindingsForContext(effective().keybindings, focusContext());
    const disposers = activeBindings.map(({ key, action }) =>
      keymap.bind(
        key,
        () => runKeyAction(action),
        usesModifierOrFunctionKey(key) ? { when: "always", overFocused: true } : { when: "notEditing" },
      )
    );
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  void loadClientConfig();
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
          <Button testID="open-settings" selected={settingsOpen() !== null} onPress={() => openSettings("local")}
            selectedStyle={{ backgroundColor: color.selected }} style={{ padding: 5, borderRadius: 4 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Settings</Text>
          </Button>
        </If>
      </View>
      <Each of={palette() ? [palette()!] : []} key={(mode) => mode}>
        {(mode) => <CommandPalette mode={mode()} commands={commands()} openPaths={editor.files().map((file) => file.path)}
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
            <Tabs orientation="horizontal" accessibilityLabel="Sidebar views"
              style={{ flexDirection: "row", padding: 6, gap: 4, borderBottomWidth: 1, borderColor: color.border }}>
              <Tab testID="tab-explorer" selected={sidebar() === "explorer"} onPress={() => switchSidebar("explorer")}
                selectedStyle={{ backgroundColor: color.selected }}
                style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 4, alignItems: "center" }}>
                <Text style={{ color: sidebar() === "explorer" ? color.accent : color.text, fontSize: 12, fontWeight: 700 }}>Explorer</Text>
              </Tab>
              <Tab testID="tab-source-control" selected={sidebar() === "git"} onPress={() => switchSidebar("git")}
                selectedStyle={{ backgroundColor: color.selected }}
                style={{ flex: 1, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 4, alignItems: "center" }}>
                <Text class="truncate" style={{ color: sidebar() === "git" ? color.accent : color.text, fontSize: 12, fontWeight: 700 }}>
                  {gitStatus()?.entries.length ? `Source Control (${gitStatus()!.entries.length})` : "Source Control"}
                </Text>
              </Tab>
            </Tabs>
            <View style={{ flex: 1, minHeight: 0, display: sidebar() === "explorer" ? "flex" : "none" }}>
              <View style={{ padding: 13, gap: 7, borderBottomWidth: 1, borderColor: color.border }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text testID="folder-path" class="truncate" style={{ flex: 1, color: color.muted, fontSize: 12 }}>
                    {folder() || "Workspace root"}
                  </Text>
                  <Button testID="refresh-explorer" onPress={() => navigate(folder())} disabled={busy()} style={{ padding: 4 }}>
                    <Text style={{ color: color.accent, fontSize: 12 }}>Refresh</Text>
                  </Button>
                </View>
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
                      {unhiddenEntries().length ? "No matching files or folders" : "This folder is empty"}
                    </Text>
                  </If>
                </View>
              </Scroll>
            </View>
            <View style={{ flex: 1, minHeight: 0, display: sidebar() === "git" ? "flex" : "none" }}>
              <SourceControl status={gitStatus()} loading={gitLoading()} selectedDiffPath={activeDiff()?.path ?? null}
                onRefresh={() => runGit(loadGitStatus)} onSelectDiff={openDiff}
                onStage={stageEntry} onUnstage={unstageEntry}
                onRevert={revertEntry} onRemoveUntracked={removeUntrackedEntry}
                onCommit={commitChanges} />
            </View>
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <View style={{ flex: 1, minHeight: 0, display: settingsOpen() || activeDiff() ? "none" : "flex" }}>
              <FileEditor editor={editor} folder={folder()} fontSize={() => effective().editorFontSize}
                onFocusChange={(focused) => editorFocused.set(focused)} onError={reportError} />
            </View>
            <Each of={settingsOpen() ? [settingsOpen()!] : []} key={(scope) => scope}>
              {(scope) => (
                <SettingsView initialScope={scope()}
                  clientConfig={clientConfig()} daemonConfig={daemonConfig()} workspaceConfig={workspaceConfig()}
                  hasWorkspace={workspace() !== null}
                  onClientSaved={(payload) => {
                    clientConfig.set(payload);
                    syncExplicitWrap(payload.json, workspaceConfig().json);
                  }}
                  onDaemonSaved={(payload) => daemonConfig.set(payload)}
                  onWorkspaceSaved={(payload) => {
                    workspaceConfig.set(payload);
                    syncExplicitWrap(clientConfig().json, payload.json);
                  }}
                  onClose={() => settingsOpen.set(null)} />
              )}
            </Each>
            <Each of={settingsOpen() || !activeDiff() ? [] : [activeDiff()!]} key={(diff) => diff.path}>
              {(diff) => <DiffPane diff={diff()} onOpenFile={(path) => openFile(path)} onClose={() => activeDiff.set(null)} />}
            </Each>
            <TerminalPane fontSize={() => effective().terminalFontSize}
              onFocusChange={(focused) => terminalFocused.set(focused)}
              onDirectory={followDirectory} onError={reportError} onSpawnReady={(spawn) => { startTerminal = spawn; }}
              onFile={(location) => openFile(location.path, location)} />
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
