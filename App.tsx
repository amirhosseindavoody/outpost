import { batch, cleanup, Clipboard, effect, keymap, mount, Scroll, signal, Text, View } from "nsh";
import { AlertDialog, Button, Input, Tab, Tabs } from "nsh/base";
import { Window } from "nsh/desktop";
import { WorkspaceHost } from "outpost-native";
import { TerminalPane, type FileLocation, type PtySession } from "./src/TerminalPane";
import { AgentsPanel, configuredAgents } from "./src/AgentsPanel";
import type { Sidebar } from "./src/session";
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
import {
  extractWorkspaceRail,
  extractWorkspaceState,
  formatWorkspaceTarget,
  normalizeTargetString,
  type NamedWorkspace,
  type PersistedWorkspaceState,
  type TerminalLayout,
  formatServerStatus,
  isDisconnectError,
  reconnectDelayMs,
  updateWorkspaceRailDoc,
  updateWorkspaceStateDoc,
  workspaceStateKey,
  workspaceTargetString,
  type ConnectionState,
  type DaemonStatusPayload,
} from "./src/session";
import type { PersistedEditorLayout } from "./src/dockLayout";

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
  const sidebar = signal<Sidebar>("explorer");
  const agentSessions = signal<PtySession[]>([]);
  const selectedAgent = signal<PtySession | null>(null);
  const agentBusy = signal(false);
  let agentRequest = 0;
  const folder = signal("");
  const entries = signal<Entry[]>([]);
  const explorerFilter = signal("");
  const explorerSelection = signal<string[]>([]);
  const renameName = signal("");
  const renaming = signal(false);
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
  const connectionState = signal<ConnectionState>("connecting");
  const reconnectAttempt = signal(0);
  const reconnectDelay = signal(0);
  const serverNotice = signal("");
  const restored = signal(false);
  const savedTerminals = signal<TerminalLayout | null>(null);
  const terminalLayout = signal<TerminalLayout | undefined>(undefined);
  const workspaces = signal<NamedWorkspace[]>([]);
  const workspaceForm = signal(false);
  const workspaceName = signal("");
  const workspaceTargetInput = signal("");
  const editingWorkspace = signal<number | null>(null);
  const workspaceGeneration = signal(0);
  const switchingWorkspace = signal(false);
  let pendingWorkspace: NamedWorkspace | null = null;
  let terminalActions:
    | { spawn: () => Promise<void>; splitRight: () => Promise<void>; splitDown: () => Promise<void> }
    | undefined;
  let editorToolActions: { toggleProblems: () => void } | undefined;
  let explorerFilterInput: { focus(): void } | undefined;
  let selectionAnchor = "";
  let selectionCursor = "";
  let navigation = 0;
  let disposed = false;
  let intentionalStop = false;
  let reconnectTimer: number | undefined;
  let reconnectInFlight = false;
  let restoring = false;
  let cachedClientState = "{}";
  let stateSaveChain: Promise<unknown> = Promise.resolve();

  cleanup(() => {
    disposed = true;
    clearTimeout(reconnectTimer);
  });

  const editor = createFileEditor(reportError, (path) => {
    const parent = path.split("/").slice(0, -1).join("/");
    if (folder() === parent) void listFolder(parent).catch(reportError);
    if (gitStatus() !== null || sidebar() === "git") void runGit(loadGitStatus);
  });

  const effective = () => resolveEffectiveSettings(clientConfig().json, workspaceConfig().json, editor.storageWrap());
  effect(() => {
    editor.setFormatOnSave(effective().formatOnSave);
  });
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
      serverNotice.set(reloaded.path ? `Reloaded daemon config (${reloaded.path})` : "Reloaded daemon config");
    });
  }

  function persistWorkspaceState(ws: Workspace, state: PersistedWorkspaceState, rail: NamedWorkspace[]) {
    const key = workspaceStateKey(ws.root, ws.host);
    stateSaveChain = stateSaveChain.catch(() => {}).then(async () => {
      if (disposed) return;
      cachedClientState = updateWorkspaceStateDoc(cachedClientState, key, state);
      cachedClientState = updateWorkspaceRailDoc(cachedClientState, rail);
      await WorkspaceHost.clientStateUpdate(cachedClientState);
    }).catch(() => {});
  }

  async function restoreWorkspaceState(opened: Workspace) {
    restoring = true;
    try {
      cachedClientState = await WorkspaceHost.clientState();
    } catch {
      cachedClientState = "{}";
    }
    try {
      workspaces.set(extractWorkspaceRail(cachedClientState, opened));
      const saved = extractWorkspaceState(cachedClientState, workspaceStateKey(opened.root, opened.host));
      savedTerminals.set(saved?.terminals ?? null);
      if (!saved) return;
      if (saved.folder) {
        try {
          await listFolder(saved.folder);
        } catch {
          // Keep root if saved folder no longer exists.
        }
      }
      for (const path of saved.tabs) {
        try {
          await editor.open(path);
        } catch {
          // Skip files that no longer exist or cannot be viewed.
        }
      }
      editor.restoreLayout(saved.editorLayout, saved.pinnedTabs, saved.activeFile);
      if (saved.sidebar) switchSidebar(saved.sidebar);
    } finally {
      restoring = false;
      restored.set(true);
    }
  }

  effect(() => {
    const ws = workspace();
    const tabs = editor.files().map((file) => file.path);
    const activeFile = editor.selected();
    const currentFolder = folder();
    const activeSidebar = sidebar();
    const terminals = terminalLayout();
    const editorLayout: PersistedEditorLayout | undefined = editor.persistedLayout();
    const pinnedTabs = editor.pinned();
    const rail = workspaces();
    if (!ws || restoring || !restored()) return;
    persistWorkspaceState(ws, { tabs, activeFile, folder: currentFolder, sidebar: activeSidebar, terminals, editorLayout, pinnedTabs }, rail);
  });

  function clearReconnectTimer() {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }

  function scheduleNextReconnect(attempt: number) {
    if (disposed || intentionalStop) return;
    clearReconnectTimer();
    const delay = reconnectDelayMs(attempt);
    batch(() => {
      connectionState.set("reconnecting");
      reconnectAttempt.set(attempt + 1);
      reconnectDelay.set(delay);
    });
    editor.setConnected(false);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void attemptReconnect(false, attempt + 1);
    }, delay);
  }

  function startReconnect() {
    if (disposed || intentionalStop || connectionState() === "reconnecting" || connectionState() === "upgrade") return;
    scheduleNextReconnect(0);
  }

  async function applyConnectedWorkspace(opened: Workspace, isReconnect: boolean) {
    clearReconnectTimer();
    intentionalStop = false;
    batch(() => {
      workspace.set(opened);
      if (!isReconnect) {
        entries.set(opened.entries);
        folder.set("");
        explorerFilter.set("");
        gitStatus.set(null);
        activeDiff.set(null);
        agentSessions.set([]);
        selectedAgent.set(null);
      }
      connectionState.set("connected");
      reconnectAttempt.set(0);
      reconnectDelay.set(0);
      error.set("");
    });
    editor.setConnected(true);
    void loadRemoteConfigs();
    if (isReconnect) {
      try {
        await listFolder(folder());
      } catch {
        try {
          await listFolder("");
        } catch {
          // Non-fatal if explorer refresh fails during reconnect recovery.
        }
      }
      try {
        await editor.reconnectSync();
      } catch (failure) {
        reportError(failure);
      }
    }
    if (sidebar() === "git" || gitStatus() !== null) {
      void runGit(loadGitStatus);
    }
  }

  async function attemptReconnect(approveUpgrade = false, nextFailureAttempt = reconnectAttempt()) {
    if (disposed || reconnectInFlight) return;
    reconnectInFlight = true;
    clearReconnectTimer();
    try {
      upgrade.set(null);
      const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.open(approveUpgrade));
      if (disposed) return;
      if ("upgrade" in opened) {
        upgrade.set(opened.upgrade);
        connectionState.set("upgrade");
        return;
      }
      await applyConnectedWorkspace(opened, true);
    } catch (failure) {
      if (disposed) return;
      reportError(failure);
      if (!intentionalStop) {
        scheduleNextReconnect(nextFailureAttempt);
      }
    } finally {
      reconnectInFlight = false;
    }
  }

  async function triggerManualReconnect() {
    intentionalStop = false;
    if (connectionState() === "stopped") {
      await restartServer();
      return;
    }
    await attemptReconnect(false, reconnectAttempt());
  }

  async function checkServerStatus() {
    await run(async () => {
      const status: DaemonStatusPayload = JSON.parse(await WorkspaceHost.daemonStatus());
      serverNotice.set(formatServerStatus(status));
    });
  }

  async function stopServer() {
    intentionalStop = true;
    clearReconnectTimer();
    editor.setConnected(false);
    await run(async () => {
      await WorkspaceHost.daemonStop();
      batch(() => {
        connectionState.set("stopped");
        reconnectAttempt.set(0);
        reconnectDelay.set(0);
        serverNotice.set("Daemon stopped");
      });
    });
  }

  async function restartServer() {
    intentionalStop = false;
    clearReconnectTimer();
    editor.setConnected(false);
    connectionState.set("reconnecting");
    await run(async () => {
      const reopened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.daemonRestart());
      if ("upgrade" in reopened) {
        upgrade.set(reopened.upgrade);
        connectionState.set("upgrade");
        return;
      }
      await applyConnectedWorkspace(reopened, workspace() !== null);
      if (!restored()) {
        await restoreWorkspaceState(reopened);
      }
      serverNotice.set("Daemon restarted");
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
    const message = failure instanceof Error ? failure.message : String(failure);
    error.set(message);
    if (isDisconnectError(failure) && workspace() && !intentionalStop) {
      startReconnect();
    }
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

  function switchSidebar(tab: Sidebar) {
    sidebar.set(tab);
    if (tab === "git") void runGit(loadGitStatus);
  }

  function isActiveWorkspaceItem(item: NamedWorkspace, current = workspace()): boolean {
    if (!current) return false;
    return normalizeTargetString(workspaceTargetString(current.root, current.host)) === normalizeTargetString(item.target);
  }

  function editWorkspace(index: number | null) {
    const item = index === null ? null : workspaces()[index];
    workspaceName.set(item?.name ?? "");
    workspaceTargetInput.set(item?.target ?? "");
    editingWorkspace.set(index);
    workspaceForm.set(true);
  }

  function removeWorkspace(index: number) {
    const list = workspaces();
    const item = list[index];
    if (!item || isActiveWorkspaceItem(item)) return;
    workspaces.set(list.filter((_, idx) => idx !== index));
    if (editingWorkspace() === index) workspaceForm.set(false);
  }

  function saveWorkspaceForm() {
    const name = workspaceName().trim();
    const target = workspaceTargetInput().trim();
    if (!name || !target) {
      error.set("Enter a workspace name and target");
      return;
    }
    const items = [...workspaces()];
    const index = editingWorkspace();
    const normalized = normalizeTargetString(target);
    if (items.some((entry, idx) => idx !== index && normalizeTargetString(entry.target) === normalized)) {
      error.set("A workspace with that target already exists");
      return;
    }
    const previous = index === null ? null : items[index];
    const updated: NamedWorkspace = { name, target };
    const editedActiveRoot = Boolean(previous && isActiveWorkspaceItem(previous) && normalizeTargetString(previous.target) !== normalized);
    if (index === null) items.push(updated);
    else items[index] = updated;
    error.set("");
    workspaces.set(items);
    workspaceForm.set(false);
    if (editedActiveRoot) {
      void switchWorkspace(updated);
    }
  }

  async function switchWorkspace(item: NamedWorkspace, approveUpgrade = false) {
    if (!approveUpgrade && isActiveWorkspaceItem(item)) return;
    await run(async () => {
      switchingWorkspace.set(true);
      editor.setConnected(false);
      try {
        await editor.prepareWorkspaceSwitch();
        await stateSaveChain;
        const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.openTarget(item.target, approveUpgrade));
        if ("upgrade" in opened) {
          pendingWorkspace = item;
          upgrade.set(opened.upgrade);
          editor.setConnected(true);
          return;
        }
        pendingWorkspace = null;
        upgrade.set(null);
        const canonical = workspaceTargetString(opened.root, opened.host);
        if (normalizeTargetString(canonical) !== normalizeTargetString(item.target)) {
          workspaces.set(workspaces().map((entry) => (
            normalizeTargetString(entry.target) === normalizeTargetString(item.target)
              ? { ...entry, target: canonical }
              : entry
          )));
        }
        restoring = true;
        restored.set(false);
        navigation++;
        editor.clearWorkspace();
        terminalLayout.set(undefined);
        savedTerminals.set(null);
        terminalFocused.set(false);
        editorFocused.set(false);
        explorerSelection.set([]);
        renaming.set(false);
        workspaceGeneration.set(workspaceGeneration() + 1);
        sidebar.set("explorer");
        settingsOpen.set(null);
        await applyConnectedWorkspace(opened, false);
        await restoreWorkspaceState(opened);
      } catch (failure) {
        editor.setConnected(true);
        throw failure;
      } finally {
        switchingWorkspace.set(false);
      }
    });
  }

  async function loadAgents() {
    const request = ++agentRequest;
    try {
      const sessions: PtySession[] = JSON.parse(await WorkspaceHost.ptyList());
      if (disposed || request !== agentRequest) return;
      agentSessions.set(sessions.filter((session) => session.agent !== null));
      const selected = selectedAgent();
      if (selected && !sessions.some((session) => session.id === selected.id)) selectedAgent.set(null);
    } catch (failure) {
      if (!disposed && request === agentRequest) reportError(failure);
    }
  }

  effect(() => {
    const active = sidebar() === "agents" || selectedAgent() !== null;
    if (active && connectionState() === "connected") void loadAgents();
  });

  async function changeAgent(change: () => Promise<void>) {
    if (agentBusy() || connectionState() !== "connected") return;
    ++agentRequest;
    agentBusy.set(true);
    try {
      await change();
    } catch (failure) {
      if (!disposed) reportError(failure);
    } finally {
      if (!disposed) agentBusy.set(false);
    }
  }

  function startAgent(name: string) {
    return changeAgent(async () => {
      const session: PtySession = JSON.parse(await WorkspaceHost.ptySpawn(name, 24, 80));
      if (!disposed) {
        agentSessions.set([...agentSessions(), session]);
        selectedAgent.set(session);
      }
    });
  }

  function closeAgent(id: string) {
    return changeAgent(async () => {
      await WorkspaceHost.ptyClose(id);
      if (!disposed) {
        agentSessions.set(agentSessions().filter((session) => session.id !== id));
        if (selectedAgent()?.id === id) selectedAgent.set(null);
      }
    });
  }

  function connect(approveUpgrade = false) {
    if (pendingWorkspace && approveUpgrade) return switchWorkspace(pendingWorkspace, true);
    if (workspace()) {
      return attemptReconnect(approveUpgrade, reconnectAttempt());
    }
    intentionalStop = false;
    connectionState.set("connecting");
    return run(async () => {
      upgrade.set(null);
      const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.open(approveUpgrade));
      if ("upgrade" in opened) {
        upgrade.set(opened.upgrade);
        connectionState.set("upgrade");
        return;
      }
      await applyConnectedWorkspace(opened, false);
      await restoreWorkspaceState(opened);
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
      if (changedFolder) { explorerFilter.set(""); explorerSelection.set([]); renaming.set(false); }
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

  function toggleExplorerSelection(path: string) {
    explorerSelection.set(explorerSelection().includes(path)
      ? explorerSelection().filter((item) => item !== path)
      : [...explorerSelection(), path]);
    selectionAnchor = path;
    selectionCursor = path;
    renaming.set(false);
  }

  function extendExplorerSelection(direction: number) {
    const paths = visibleEntries().map((entry) => folder() ? `${folder()}/${entry.name}` : entry.name);
    const anchor = paths.indexOf(selectionAnchor);
    const cursor = paths.indexOf(selectionCursor);
    if (anchor < 0 || cursor < 0) return;
    const next = Math.max(0, Math.min(paths.length - 1, cursor + direction));
    selectionCursor = paths[next];
    explorerSelection.set(paths.slice(Math.min(anchor, next), Math.max(anchor, next) + 1));
  }

  async function saveOpenEntries(root: string) {
    const affected = editor.files()
      .map((file) => file.path)
      .filter((path) => path === root || path.startsWith(`${root}/`));
    for (const path of affected) await editor.save(path);
    return affected;
  }

  async function renameExplorerEntry() {
    const from = explorerSelection()[0];
    const name = renameName().trim();
    if (!from || !name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
      reportError(new Error("Enter a valid file or folder name"));
      return;
    }
    const to = folder() ? `${folder()}/${name}` : name;
    if (to === from) {
      renaming.set(false);
      return;
    }
    await run(async () => {
      const affected = await saveOpenEntries(from);
      await WorkspaceHost.explorerRename(from, to);
      for (const path of affected) editor.close(path);
      explorerSelection.set([]);
      renaming.set(false);
      await listFolder(folder());
    });
  }

  async function deleteExplorerSelection() {
    const paths = explorerSelection().slice();
    if (!paths.length) return;
    const result = await AlertDialog.show({
      title: `Delete ${paths.length} ${paths.length === 1 ? "entry" : "entries"}?`,
      description: `${paths.join("\n")}\nThis cannot be undone.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "confirm", label: "Delete", role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    await run(async () => {
      try {
        for (const path of paths) {
          const affected = await saveOpenEntries(path);
          await WorkspaceHost.explorerDelete(path);
          explorerSelection.set(explorerSelection().filter((item) => item !== path && !item.startsWith(`${path}/`)));
          for (const file of affected) editor.close(file);
        }
      } finally {
        await listFolder(folder());
      }
    });
  }

  function copyExplorerPaths(absolute: boolean) {
    const root = workspace()?.root;
    const paths = explorerSelection();
    if (!root || !paths.length) return;
    void Clipboard.writeText(paths.map((path) => absolute ? `${root.replace(/\/$/, "")}/${path}` : path).join("\n")).catch(reportError);
  }

  effect(() => {
    const active = sidebar() === "explorer" && explorerSelection().length > 0 && !editorFocused() && !terminalFocused();
    if (!active) return;
    return keymap.bind({
      "shift+down": () => extendExplorerSelection(1),
      "shift+up": () => extendExplorerSelection(-1),
    }, { when: "notEditing", overFocused: true });
  });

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

  async function pullRepo() {
    await runGit(async () => {
      const summary = await WorkspaceHost.gitPull();
      serverNotice.set(summary || "Pulled changes");
      const openPaths = editor.files().map((file) => file.path);
      if (openPaths.length) await editor.syncExternal(openPaths);
      await listFolder(folder());
      await loadGitStatus();
    });
  }

  async function pushRepo() {
    await runGit(async () => {
      const summary = await WorkspaceHost.gitPush();
      serverNotice.set(summary || "Pushed changes");
      await loadGitStatus();
    });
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
      case "newUntitled":
        void editor.newUntitled().catch(reportError);
        break;
      case "format":
        void editor.format().catch(reportError);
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
      case "toggleMarkdownPreview":
        editor.toggleMarkdownPreview("preview");
        break;
      case "pinTab":
        editor.togglePin();
        break;
      case "splitEditorRight":
        editor.split("right");
        break;
      case "splitEditorDown":
        editor.split("bottom");
        break;
      case "closeOtherTabs":
        editor.closeBulk("others");
        break;
      case "closeTabsToRight":
        editor.closeBulk("right");
        break;
      case "closeSavedTabs":
        editor.closeBulk("saved");
        break;
      case "closeAllTabs":
        editor.closeBulk("all");
        break;
      case "newTerminal":
        void terminalActions?.spawn();
        break;
      case "splitTerminal":
        void terminalActions?.splitRight();
        break;
      case "splitTerminalDown":
        void terminalActions?.splitDown();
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
    { id: "server-status", label: "Server status", run: checkServerStatus },
    { id: "server-stop", label: "Stop server", run: stopServer },
    { id: "server-restart", label: "Restart server", run: restartServer },
    { id: "daemon-reload", label: "Reload daemon config", run: reloadDaemonConfig },
    { id: "save", label: "Save file", shortcut: shortcut("save"), run: () => editor.save() },
    { id: "save-all", label: "Save all files", shortcut: shortcut("saveAll"), run: editor.saveAll },
    { id: "new-untitled", label: "New untitled file", shortcut: shortcut("newUntitled"), run: () => editor.newUntitled() },
    { id: "format", label: "Format document", shortcut: shortcut("format"), run: () => editor.format() },
    { id: "problems", label: "Toggle Problems", run: () => editorToolActions?.toggleProblems() },
    { id: "wrap", label: "Toggle word wrap", shortcut: shortcut("toggleWrap"), run: editor.toggleWrap },
    { id: "markdown-preview", label: "Toggle Markdown preview", shortcut: shortcut("toggleMarkdownPreview"), run: () => editor.toggleMarkdownPreview("preview") },
    { id: "markdown-split", label: "Toggle Markdown split preview", run: () => editor.toggleMarkdownPreview("split") },
    { id: "pin-tab", label: "Pin or unpin tab", shortcut: shortcut("pinTab"), run: () => editor.togglePin() },
    { id: "editor-split-right", label: "Split editor right", shortcut: shortcut("splitEditorRight"), run: () => editor.split("right") },
    { id: "editor-split-down", label: "Split editor down", shortcut: shortcut("splitEditorDown"), run: () => editor.split("bottom") },
    { id: "close-other-tabs", label: "Close other tabs", shortcut: shortcut("closeOtherTabs"), run: () => editor.closeBulk("others") },
    { id: "close-tabs-right", label: "Close tabs to the right", shortcut: shortcut("closeTabsToRight"), run: () => editor.closeBulk("right") },
    { id: "close-saved-tabs", label: "Close saved tabs", shortcut: shortcut("closeSavedTabs"), run: () => editor.closeBulk("saved") },
    { id: "close-all-tabs", label: "Close all tabs", shortcut: shortcut("closeAllTabs"), run: () => editor.closeBulk("all") },
    { id: "terminal", label: "New terminal", shortcut: shortcut("newTerminal"), run: () => terminalActions?.spawn() },
    { id: "terminal-split-right", label: "Split terminal right", shortcut: shortcut("splitTerminal"), run: () => terminalActions?.splitRight() },
    { id: "terminal-split-down", label: "Split terminal down", shortcut: shortcut("splitTerminalDown"), run: () => terminalActions?.splitDown() },
    { id: "refresh", label: "Refresh explorer", shortcut: shortcut("refreshExplorer"), run: () => navigate(folder()) },
    { id: "filter-explorer", label: "Filter explorer", run: () => { switchSidebar("explorer"); setTimeout(() => explorerFilterInput?.focus(), 0); } },
    { id: "explorer", label: "Show Explorer", shortcut: shortcut("explorer"), run: () => switchSidebar("explorer") },
    { id: "source-control", label: "Show Source Control", shortcut: shortcut("sourceControl"), run: () => switchSidebar("git") },
    { id: "agents", label: "Show Agents", run: () => switchSidebar("agents") },
    { id: "git-refresh", label: "Refresh Source Control", shortcut: shortcut("gitRefresh"), run: () => runGit(loadGitStatus) },
    { id: "git-pull", label: "Git: Pull", run: pullRepo },
    { id: "git-push", label: "Git: Push", run: pushRepo },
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

  const connectionLabel = () => {
    switch (connectionState()) {
      case "connected":
        return "Connected";
      case "connecting":
        return "Connecting…";
      case "reconnecting": {
        const secs = Math.round((reconnectDelay() / 1000) * 10) / 10;
        return reconnectAttempt() > 0
          ? `Reconnecting (attempt ${reconnectAttempt()}, ${secs}s)…`
          : "Reconnecting…";
      }
      case "stopped":
        return "Server stopped";
      case "upgrade":
        return "Upgrade required";
    }
  };

  const connectionColor = () => {
    switch (connectionState()) {
      case "connected":
        return color.accent;
      case "stopped":
        return color.error;
      case "reconnecting":
      case "upgrade":
        return "#f7c873";
      default:
        return color.muted;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: color.canvas }}>
      <View style={{
        height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 17, gap: 14,
        backgroundColor: color.bar, borderBottomWidth: 1, borderColor: color.border,
      }}>
        <Text style={{ color: color.accent, fontSize: 18, fontWeight: 750 }}>outpost</Text>
        <If when={workspace()}>
          <Text class="truncate" style={{ color: color.text, fontSize: 13, flex: 1 }}>
            {workspace()?.root}
          </Text>
          <Text style={{ color: color.muted, fontSize: 12 }}>{workspace()?.host || "Local"}</Text>
          <Text testID="connection-status" style={{ color: connectionColor(), fontSize: 12 }}>
            {connectionLabel()}
          </Text>
          <If when={connectionState() === "reconnecting" || connectionState() === "stopped"}>
            <Button testID="reconnect-now" onPress={() => void triggerManualReconnect()}
              style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, backgroundColor: color.selected }}>
              <Text style={{ color: color.accent, fontSize: 12 }}>
                {connectionState() === "stopped" ? "Start server" : "Reconnect now"}
              </Text>
            </Button>
          </If>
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
      <If when={serverNotice()}>
        <View testID="server-status-banner" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 7, gap: 10, backgroundColor: color.selected, borderBottomWidth: 1, borderColor: color.border }}>
          <Text class="truncate" style={{ color: color.text, fontSize: 12, flex: 1 }}>{serverNotice()}</Text>
          <Button testID="close-server-banner" onPress={() => serverNotice.set("")} style={{ padding: 3 }}>
            <Text style={{ color: color.muted, fontSize: 12 }}>Dismiss</Text>
          </Button>
        </View>
      </If>
      <If when={workspace() && upgrade()}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 8, gap: 10, backgroundColor: "#332c1d", borderBottomWidth: 1, borderColor: color.border }}>
          <Text testID="remote-upgrade" style={{ color: color.text, fontSize: 12, flex: 1 }}>
            Replace running daemon on {upgrade()?.host} ({upgrade()?.version || "Unknown version"}, PID {upgrade()?.pid})?
          </Text>
          <Button testID="confirm-remote-upgrade" onPress={() => connect(true)} style={{ paddingHorizontal: 8, paddingVertical: 5, backgroundColor: color.selected, borderRadius: 4 }}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Replace and connect</Text>
          </Button>
          <Button testID="cancel-remote-upgrade" onPress={() => { pendingWorkspace = null; upgrade.set(null); }} style={{ paddingHorizontal: 8, paddingVertical: 5, backgroundColor: color.bar, borderRadius: 4 }}>
            <Text style={{ color: color.text, fontSize: 12 }}>Cancel</Text>
          </Button>
        </View>
      </If>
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
          <View testID="workspace-rail" style={{ width: 158, minHeight: 0, backgroundColor: color.sidebar, borderRightWidth: 1, borderColor: color.border }}>
            <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 7, borderBottomWidth: 1, borderColor: color.border }}>
              <Text style={{ color: color.text, flex: 1, fontSize: 12, fontWeight: 700 }}>Workspaces</Text>
              <Button testID="workspace-add" accessibilityLabel="Add workspace" onPress={() => editWorkspace(null)} style={{ paddingHorizontal: 6, paddingVertical: 3, borderRadius: 4 }}>
                <Text style={{ color: color.accent, fontSize: 13 }}>+</Text>
              </Button>
            </View>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ padding: 4, gap: 3 }}>
                <Each of={workspaces()} key={(item) => item.target}>
                  {(item) => {
                    const activeItem = () => isActiveWorkspaceItem(item());
                    return (
                      <View style={{
                        flexDirection: "row",
                        alignItems: "center",
                        borderRadius: 4,
                        backgroundColor: activeItem() ? color.selected : "transparent",
                      }}>
                        <Button testID={"workspace-select-" + item().name} selected={activeItem()} disabled={busy() || switchingWorkspace()}
                          onPress={() => switchWorkspace(item())} style={{ paddingHorizontal: 7, paddingVertical: 6, flex: 1, minWidth: 0 }}>
                          <Text class="truncate" style={{ color: activeItem() ? color.accent : color.text, fontSize: 12, fontWeight: activeItem() ? 700 : 400 }}>{item().name}</Text>
                          <Text class="truncate" style={{ color: color.muted, fontSize: 10 }}>{formatWorkspaceTarget(item().target)}</Text>
                        </Button>
                        <Button testID={"workspace-edit-" + item().name} accessibilityLabel={"Edit " + item().name}
                          onPress={() => editWorkspace(workspaces().indexOf(item()))} style={{ paddingHorizontal: 4, paddingVertical: 6 }}>
                          <Text style={{ color: color.accent, fontSize: 11 }}>✎</Text>
                        </Button>
                        <If when={!activeItem()}>
                          <Button testID={"workspace-remove-" + item().name} accessibilityLabel={"Remove " + item().name}
                            onPress={() => removeWorkspace(workspaces().indexOf(item()))} style={{ paddingHorizontal: 4, paddingVertical: 6 }}>
                            <Text style={{ color: color.muted, fontSize: 12 }}>×</Text>
                          </Button>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
            <If when={workspaceForm()}>
              <View style={{ padding: 7, gap: 6, borderTopWidth: 1, borderColor: color.border, backgroundColor: color.bar }}>
                <Input testID="workspace-name" value={workspaceName()} placeholder="Name"
                  onChange={({ value }) => workspaceName.set(value)}
                  onSubmit={saveWorkspaceForm}
                  style={{ color: color.text, backgroundColor: color.canvas, fontSize: 12, paddingHorizontal: 6, paddingVertical: 5, borderRadius: 4, borderWidth: 1, borderColor: color.border }} />
                <Input testID="workspace-target" value={workspaceTargetInput()} placeholder="Path or user@host:path"
                  autoCorrect={false} autoCapitalize="none"
                  onChange={({ value }) => workspaceTargetInput.set(value)}
                  onSubmit={saveWorkspaceForm}
                  style={{ color: color.text, backgroundColor: color.canvas, fontSize: 12, paddingHorizontal: 6, paddingVertical: 5, borderRadius: 4, borderWidth: 1, borderColor: color.border }} />
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <Button testID="workspace-save" onPress={saveWorkspaceForm} style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4, backgroundColor: color.selected }}>
                    <Text style={{ color: color.accent, fontSize: 12 }}>Save</Text>
                  </Button>
                  <Button testID="workspace-cancel" onPress={() => workspaceForm.set(false)} style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 }}>
                    <Text style={{ color: color.muted, fontSize: 12 }}>Cancel</Text>
                  </Button>
                </View>
              </View>
            </If>
          </View>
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
              <Tab testID="tab-agents" selected={sidebar() === "agents"} onPress={() => switchSidebar("agents")}
                selectedStyle={{ backgroundColor: color.selected }}
                style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 4 }}>
                <Text style={{ color: sidebar() === "agents" ? color.accent : color.text, fontSize: 12, fontWeight: 700 }}>Agents</Text>
              </Tab>
            </Tabs>
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column", display: sidebar() === "explorer" ? "flex" : "none" }}>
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
              <If when={explorerSelection().length > 0}>
                <View style={{ padding: 7, gap: 2, minWidth: 0 }}>
                  <Button testID="explorer-copy-path" onPress={() => copyExplorerPaths(true)} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.accent, fontSize: 12 }}>Copy path</Text></Button>
                  <Button testID="explorer-copy-relative" onPress={() => copyExplorerPaths(false)} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.accent, fontSize: 12 }}>Copy relative path</Text></Button>
                  <Button testID="explorer-rename" disabled={explorerSelection().length !== 1} onPress={() => { renameName.set(explorerSelection()[0].split("/").pop() ?? ""); renaming.set(true); }} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.accent, fontSize: 12 }}>Rename</Text></Button>
                  <Button testID="explorer-delete" onPress={() => { void deleteExplorerSelection(); }} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.error, fontSize: 12 }}>Delete</Text></Button>
                </View>
              </If>
              <If when={renaming()}>
                <View style={{ width: 232, maxWidth: "100%", padding: 7, gap: 4 }}>
                  <Input testID="explorer-rename-input" value={renameName()} onChange={({ value }) => renameName.set(value)} style={{ width: "100%", minWidth: 0, color: color.text, backgroundColor: color.canvas }} />
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Button testID="explorer-rename-save" onPress={() => { void renameExplorerEntry(); }} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.accent, fontSize: 12 }}>Save</Text></Button>
                    <Button testID="explorer-rename-cancel" onPress={() => renaming.set(false)} style={{ alignSelf: "flex-start", padding: 4 }}><Text style={{ color: color.text, fontSize: 12 }}>Cancel</Text></Button>
                  </View>
                </View>
              </If>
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
                        <View style={{ flexDirection: "row", alignItems: "center" }}>
                          <Button testID={"select-entry-" + entry().name} selected={explorerSelection().includes(path())} onPress={() => toggleExplorerSelection(path())} style={{ padding: 8 }}>
                            <Text style={{ color: color.accent }}>{explorerSelection().includes(path()) ? "☑" : "☐"}</Text>
                          </Button>
                          <Button testID={"entry-" + entry().name} selected={editor.selected() === path()}
                            disabled={busy() || entry().kind === "other"}
                            onPress={() => isFolder() ? navigate(path()) : openFile(path())}
                            style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, padding: 8, borderRadius: 4 }}
                            hoverStyle={{ backgroundColor: color.bar }} selectedStyle={{ backgroundColor: color.selected }}>
                            <Text testID={"entry-glyph-" + entry().name} style={{ width: 22, color: glyph().color, fontSize: 12, fontWeight: 700, fontFamily: "monospace" }}>
                              {glyph().glyph}
                            </Text>
                            <Text class="truncate" style={{ flex: 1, color: color.text, fontSize: 13 }}>{entry().name}</Text>
                          </Button>
                        </View>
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
                onCommit={commitChanges} onPull={pullRepo} onPush={pushRepo} />
            </View>
            <If when={sidebar() === "agents"}>
              <AgentsPanel names={configuredAgents(daemonConfig().json)} sessions={agentSessions()}
                selected={selectedAgent()?.id ?? null} busy={agentBusy() || connectionState() !== "connected"}
                onStart={startAgent} onSelect={(session) => selectedAgent.set(session)} onClose={closeAgent}
                onRefresh={loadAgents} onSettings={() => settingsOpen.set("daemon")} />
            </If>
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <View style={{ flex: 1, minHeight: 0, display: settingsOpen() || activeDiff() || switchingWorkspace() ? "none" : "flex" }}>
              <Each of={[workspaceGeneration()]} key={(generation) => generation}>
                {() => (
                  <FileEditor editor={editor} folder={folder()} fontSize={() => effective().editorFontSize}
                    onFocusChange={(focused) => editorFocused.set(focused)}
                    onToolsReady={(actions) => { editorToolActions = actions; }}
                    onError={reportError} />
                )}
              </Each>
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
            <Each of={[workspaceGeneration()]} key={(generation) => generation}>
              {() => (
                <TerminalPane fontSize={() => effective().terminalFontSize}
                  connected={() => connectionState() === "connected"}
                  restored={restored} savedTerminals={savedTerminals} onLayout={terminalLayout.set}
                  agent={selectedAgent()} onHideAgent={() => selectedAgent.set(null)}
                  onFocusChange={(focused) => terminalFocused.set(focused)}
                  onDirectory={followDirectory} onError={reportError} onActionsReady={(actions) => { terminalActions = actions; }}
                  onFile={(location) => openFile(location.path, location)} />
              )}
            </Each>
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
