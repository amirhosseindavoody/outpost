import { batch, cleanup, Clipboard, computed, effect, keymap, mount, openUrl, Scroll, signal, Text, untracked, View, type JSX, type PanEvent } from "nsh";
import { AlertDialog, Button, Input, Popover, ResizablePanel, ResizablePanelGroup, Switch, Tooltip } from "nsh/base";
import { Menu, Window } from "nsh/desktop";
import { isVirtualBufferPath, VIRTUAL_BUFFER_PREFIX } from "./src/clientCommands";
import { createClientCommandRunner } from "./src/clientCommandRunner";
import { createAgentSessions } from "./src/agentSessions";
import { createGitHistory } from "./src/gitHistoryState";
import { WorkspaceHost } from "outpost-native";
import { TerminalPane, TerminalSession, type FileLocation, type PtySession } from "./src/TerminalPane";
import { AgentsPanel, configuredAgents } from "./src/AgentsPanel";
import { AgentChat, AgentSidebar, agentStatusLabel, sessionTitle } from "./src/AgentManager";
import { createStructuredAgents, structuredAgentsAvailable } from "./src/structuredAgents";
import { AskOverlay } from "./src/AskOverlay";
import { askAnswer, askMessage, editorAskContext, insertAnswer } from "./src/askContext";
import type { AgentListScope, Sidebar } from "./src/session";
import { workspaceRootName } from "./src/agentWork";
import { createFileEditor, encodingLabel, eolLabel, FileEditor, tabLabel, type EditorStatusInfo } from "./src/FileEditor";
import { editorActions } from "./src/editorCommands";
import { CommandPalette, type Command, type PaletteMode, type SymbolPaletteItem } from "./src/CommandPalette";
import { isMutedDirectory } from "./src/fileIcons";
import { Icon, IconButton, type IconName } from "./src/Icon";
import { SourceControl } from "./src/SourceControl";
import { Dashboard, type DashboardShortcut } from "./src/Dashboard";
import { ToursPanel } from "./src/ToursPanel";
import { isWorkspaceTourPath, parseCodeTour, type ActiveTour, type CodeTour } from "./src/tours";
import { parseWorkspaceCommands, workspaceCommandActionId, workspaceCommandInput, type WorkspaceCommand } from "./src/workspaceScripts";
import {
  compileHighlighters,
  flattenColorTokens,
  highlighterDecorations,
  methodResultText,
  packageCommands,
  packageKeyBindings,
  packageLanguages,
  packageOpenerKinds,
  packageSidebarKinds,
  usablePackage,
  type PackageCommand,
  type PackageEntry,
  packageFormatterFor,
} from "./src/packages";
import { listPackages, setPackageEnabled as savePackageEnabled } from "./src/state/packageInstall";
import { DiffPane, type DiffTabItem } from "./src/DiffPane";
import { GitHistory } from "./src/GitHistory";
import { diffTabLabel, encodeDiffTabId, type DiffComparisonMode, type DiffTabSpec } from "./src/gitDiff";
import {
  diffSpecFromEntry,
  gitRefsForMode,
  normalizeGitDiff,
  parseGitConflict,
  parseGitWorktrees,
  specFromPersistedTab,
  type GitCommitFile,
  type GitWorktree,
  type PersistedDiffTab,
} from "./src/gitReview";
import { isConflictedGitEntry } from "./src/mergeConflicts";
import { SearchPanel, WorkspaceReplacePreviewView, type WorkspaceReplacePreviewState } from "./src/SearchPanel";
import { SettingsView, type SettingsScope } from "./src/SettingsView";
import { gitEntryStatus, type GitDiffSnapshot, type GitEntry, type GitStatusSnapshot } from "./src/gitTree";
import { languageChoices } from "./src/languages";
import {
  clampZoom,
  isHiddenEntry,
  isPlainObject,
  resolveEffectiveSettings,
  tryParseJsonObject,
  validZoom,
  type ConfigPayload,
  type KeybindingContext,
} from "./src/settings";
import {
  keystrokeId,
  normalizeKeystroke,
  resolveBindingsForContext,
  shortcutForAction,
  usesModifierOrFunctionKey,
  type KeyAction,
} from "./src/keybindings";
import {
  extractAgentScope,
  extractWorkspaceRail,
  extractWorkspaceState,
  formatWorkspaceTarget,
  normalizeTargetString,
  pushRecentFile,
  recentFilesFromTabs,
  type NamedWorkspace,
  type PersistedWorkspaceState,
  type TerminalLayout,
  formatServerStatus,
  isDisconnectError,
  reconnectDelayMs,
  updateAgentScopeDoc,
  updateWorkspaceRailDoc,
  updateWorkspaceStateDoc,
  workspaceStateKey,
  workspaceTargetString,
  type ConnectionState,
  type DaemonStatusPayload,
} from "./src/session";
import { serializeDockLayout, syncEditorLayout, type PersistedEditorLayout } from "./src/dockLayout";
import type { SavedTerminalScrollback } from "./src/terminalScroll";
import {
  defaultExplorerView,
  explorerTreeRows,
  folderAncestors,
  normalizeExplorerView,
  parentFolder,
  remapMovedPath,
  visibleExplorerEntries,
  type ExplorerEntry,
} from "./src/explorerOps";
import { rtlLabel, t } from "./src/i18n";
import { colors, fontSize, gitStatusColor, layout, lightColors, radius, space, styles } from "./src/theme";
import { listThemes, readThemeSources } from "./src/themes";
import { Appear, Button as UiButton, PanelHeader, popoverStyle, setAnimationStyle, StatusDot, StatusItem } from "./src/ui";
import { detectIndentation, selectedLength } from "./src/indentation";
import { isViewerPath, packageOpenerKind, packageOpeners, viewerTarget } from "./src/blocks/openers";
import { blockId, blockTestId, isBlockPath, parseBlockId, type BlockInfo } from "./src/blocks/registry";
import { dockIdOfAny, publicIdOfDock, reportWindowBlocks, windowBlockInstances, windowCallResult, type WindowBlockHost } from "./src/blocks/windowBlocks";
import { PackageBlockView, PackageSidebarSection } from "./src/blocks/blockView";
import { callBlock, daemonBlocks, daemonLayout, isPackageKind, newBlock, saveDaemonLayout } from "./src/blocks/daemon";
import { formatBytes } from "./src/blocks/fs";
import { forwardPort, listeningPorts, newPorts, portTunnels, portsAvailable, stopForward, type ListeningPort } from "./src/state/ports";
import { answerAgentPermission } from "./src/agentClient";
import { answeredElsewhere, barPrompts, listPrompts, promptKey, promptsAvailable, type PendingPrompt } from "./src/state/prompts";
import { PortsList } from "./src/workspace/PortsList";
import { baseName, closePeer, copyBetween, copyLocal, dropTarget, listOn, localPathFromUri, openPeer, readTextOn, statOn, type HostResource } from "./src/state/hosts";
import { buildCommands, type CommandHandler } from "./src/state/commands";
import { TREE_INDENT, TreeRowContent } from "./src/workspace/TreeRow";
import { agentTouches, agentTouchesAvailable, fileMarks, folderBadges, mentionText, mergeTouchSessions, reportSelection, type AgentTouches, type FileMark, type FolderBadge } from "./src/state/agentTouches";
import { ExplorerBlock } from "./src/workspace/ExplorerBlock";
import { ActivityList } from "./src/workspace/ActivityList";
import { agentActivity, attentionCount, sortActivity, type Activity, type ActivityItem } from "./src/state/activity";
import { createFileTree, type FileTree } from "./src/state/fileTree";
import { fileChangeQueue, filesToCheck, foldersToList, touchesGit } from "./src/state/fileChanges";
import { watchWorkspaceEvents } from "./src/workspaceEvents";
import {
  adjacentWorkspaceIndex,
  canRemoveWorktree,
  defaultWorktreePath,
  worktreeBranchLabel,
  worktreeFolderName,
  worktreeRailName,
} from "./src/worktrees";
import { emacsBindings, extrasStatus, vimNormalBindings } from "./src/editorExtras";
import { isMarkdownFile } from "./src/MarkdownPreview";
import { PreviewBlock, previewBlockId, previewTarget } from "./src/blocks/PreviewBlock";
import { activeHeadingIndex, markdownHeadings } from "./src/markdownOutline";
import {
  DEVCONTAINER_LOG_TITLE,
  containerIdFromHost,
  containerWorkspaceTarget,
  devcontainerCommandSpecs,
  devcontainerLifecycle,
  devcontainerLogDocument,
  devcontainerLogOffset,
  devcontainerOpensContainer,
  devcontainerOperationRoot,
  devcontainerWorkspaceKind,
  emptyDevcontainerLog,
  localWorkspaceTarget,
  mergeDevcontainerLog,
  parseDevcontainerDetection,
  parseDevcontainerJob,
  parseDevcontainerPoll,
  readDevcontainerLink,
  writeDevcontainerLink,
  type DevcontainerCommandAction,
  type DevcontainerLifecycle,
  type DevcontainerLog,
} from "./src/devcontainer";
import {
  GRAPH_DEFAULT,
  GRAPH_MAX,
  GRAPH_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  TERMINAL_COLLAPSED,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  clampSize,
  readResizeSize,
} from "./src/panelSize";

type Entry = ExplorerEntry;
const EXPLORER_FILTER_DELAY_MS = 150;
/** Panel resize handles: a hairline that takes the accent color while hovered or dragged. */
const RESIZE_HANDLE_CLASS = "bg-border group-hover:bg-primary group-active:bg-primary";
type Workspace = { root: string; host: string | null; entries: Entry[] };
type RemoteUpgrade = { host: string; pid: number; version: string };

type WorkspaceTrustState = {
  choice: "restricted" | "trusted" | "blocked";
  environment: string;
  environment_path: string | null;
  applied: boolean;
};

function trustState(value: unknown): WorkspaceTrustState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const choice = record.choice;
  if (choice !== "restricted" && choice !== "trusted" && choice !== "blocked") return null;
  return {
    choice,
    environment: typeof record.environment === "string" ? record.environment : "none",
    environment_path: typeof record.environment_path === "string" ? record.environment_path : null,
    applied: record.applied === true,
  };
}

function App() {
  const workspace = signal<Workspace | null>(null);
  const workspaceTrust = signal<WorkspaceTrustState | null>(null);
  const sidebar = signal<Sidebar>("explorer");
  const workspaceCommands = signal<WorkspaceCommand[]>([]);
  /** The packages of the daemon's host and the workspace, with their kinds. */
  const packages = signal<PackageEntry[]>([]);
  const languageModes = signal<Record<string, string>>({});
  const packagesBusy = signal(false);
  const codeTours = signal<CodeTour[]>([]);
  const activeTour = signal<ActiveTour | null>(null);
  const scriptsReload = signal(0);
  const sidebarVisible = signal(true);
  const sidebarWidth = signal(SIDEBAR_DEFAULT);
  const terminalHeight = signal(TERMINAL_DEFAULT);
  const terminalOpen = signal(false);
  /** The terminal panel is put away; its shells keep running. */
  const panelHidden = signal(false);
  const explorerFilterOpen = signal(false);
  const goToLineOpen = signal(false);
  const goToLineText = signal("");
  const projectMenuOpen = signal(false);
  const editorStatus = signal<EditorStatusInfo>({
    cursor: null,
    language: null,
    errorCount: 0,
    warningCount: 0,
    lspRunningCount: 0,
    lspInstallingCount: 0,
    lspInstallErrorCount: 0,
    lspRestartingCount: 0,
    lspErrorCount: 0,
  });
  const problemSummary = () => t("status.problemCounts", { errors: editorStatus().errorCount, warnings: editorStatus().warningCount });
  const lspSummary = () => {
    const { lspErrorCount, lspInstallingCount, lspInstallErrorCount, lspRestartingCount, lspRunningCount } = editorStatus();
    const activity = [
      lspInstallErrorCount && t("status.lspInstallFailed", { count: lspInstallErrorCount }),
      lspErrorCount && t("status.lspError", { count: lspErrorCount }),
      lspRestartingCount && t("status.lspRestarting", { count: lspRestartingCount }),
      lspInstallingCount && t("status.lspInstalling", { count: lspInstallingCount }),
    ].filter(Boolean);
    return activity.join(" · ") || (lspRunningCount ? t("status.lspRunning", { count: lspRunningCount }) : t("status.lsp"));
  };
  /** The explorer's current folder: where new files and pasted items go. */
  const folder = signal("");
  /** The entries of `folder()`. */
  const entries = signal<Entry[]>([]);
  /** Every folder the explorer tree has listed, by path ("" is the root). */
  const tree = signal<Record<string, Entry[]>>({});
  /** The folders open in the explorer tree. */
  const expanded = signal<string[]>([]);
  const explorerFilter = signal("");
  // The filter the tree applies: it follows the input once typing pauses.
  const appliedExplorerFilter = signal("");
  let explorerFilterTimer: ReturnType<typeof setTimeout> | undefined;
  const explorerSelectMode = signal(false);
  const explorerSelection = signal<string[]>([]);
  const multiSelecting = () => explorerSelectMode() || explorerSelection().length > 0;
  const renameName = signal("");
  const renaming = signal(false);
  /** The entry the Explorer is creating: a file or a folder, in `parent`. */
  const creating = signal<{ directory: boolean; parent: string } | null>(null);
  const createName = signal("");
  const showHidden = signal(false);
  const showIgnored = signal(false);
  const foldersFirst = signal(true);
  const markdownContents = signal(true);
  const cutPaths = signal<string[]>([]);
  // Tree drag and drop: the entries being dragged and the folder they would land in.
  const draggedPaths = signal<string[]>([]);
  const dropFolder = signal<string | null>(null);
  let dragGrab = { path: "", offsetY: 0 };
  let lastEntryPress = { path: "", time: 0 };
  const gitStatus = signal<GitStatusSnapshot | null>(null);
  const recentFiles = signal<string[]>([]);
  const dashboardPinned = signal(false);
  const gitLoading = signal(false);
  const diffTabs = signal<DiffTabItem[]>([]);
  const activeDiffId = signal<string | null>(null);
  const graphCollapsed = signal(false);
  const graphHeight = signal(GRAPH_DEFAULT);
  const liveBases = signal<Record<string, string>>({});
  const conflictStages = signal<Record<string, { base: string | null; current: string | null; incoming: string | null }>>({});
  let liveBaseMap: Record<string, string> = {};
  let conflictStageMap: Record<string, { base: string | null; current: string | null; incoming: string | null }> = {};
  const searchReplacePreview = signal<WorkspaceReplacePreviewState | null>(null);
  const searchFocusSeq = signal(0);
  const searchWithReplace = signal(false);
  const error = signal("");
  const organizeImportsStatus = signal("");
  effect(() => {
    if (!organizeImportsStatus()) return;
    const timer = setTimeout(() => organizeImportsStatus.set(""), 4000);
    return () => clearTimeout(timer);
  });
  const busy = signal(false);
  const devcontainerDetection = signal<{ found: boolean; name: string; configPath: string } | null>(null);
  const devcontainerLink = signal<{ hostRoot: string; name: string } | null>(null);
  const devcontainerFailure = signal<{ action: DevcontainerLifecycle; root: string; reopen: boolean; message: string } | null>(null);
  let devcontainerLog: DevcontainerLog = emptyDevcontainerLog();
  let devcontainerJobEpoch = 0;
  let devcontainerJobRunning = false;
  const devcontainerIcon: Record<DevcontainerCommandAction, IconName> = {
    reopen: "server",
    rebuild: "refresh-cw",
    stop: "x",
    local: "laptop",
    log: "file-text",
  };
  const upgrade = signal<RemoteUpgrade | null>(null);
  const palette = signal<PaletteMode | null>(null);
  const settingsOpen = signal<SettingsScope | null>(null);
  const askOpen = signal(false);
  const askSessionId = signal<string | null>(null);
  const settingsCategory = signal<string | undefined>(undefined);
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
  const terminalScrollback = signal<SavedTerminalScrollback[]>([]);
  const terminalCapture = signal(false);
  let initialTerminalScrollback: SavedTerminalScrollback[] = [];
  const workspaces = signal<NamedWorkspace[]>([]);
  const workspaceForm = signal(false);
  const workspaceName = signal("");
  const workspaceTargetInput = signal("");
  const editingWorkspace = signal<number | null>(null);
  const workspaceGeneration = signal(0);
  const switchingWorkspace = signal(false);
  const gitWorktrees = signal<GitWorktree[]>([]);
  const worktreeLoading = signal(false);
  const worktreeListError = signal("");
  const worktreeForm = signal(false);
  const worktreeBranch = signal("");
  const worktreeCreateBranch = signal(true);
  const worktreeBase = signal("");
  const worktreePath = signal("");
  let worktreePathCustom = false;
  let pendingWorkspace: NamedWorkspace | null = null;
  let terminalActions:
    | {
        spawn: () => Promise<void>;
        runLine: (line: string) => Promise<void>;
        runInDock: (line: string, title: string) => Promise<void>;
        splitRight: () => Promise<void>;
        splitDown: () => Promise<void>;
        findScrollback: () => void;
        toggleCapture: () => void;
        sendSelection: () => void;
        toggleFollow: () => void;
        restartFocused: () => Promise<void>;
        activate: (id: string) => void;
        adopt: (session: PtySession) => void;
      }
    | undefined;
  let editorToolActions:
    | {
        toggleProblems: () => void;
        toggleServers: () => void;
        restartLanguageServers: () => Promise<void>;
        showSignatureHelp: () => Promise<void>;
        goToDefinition: () => Promise<void>;
        findReferences: () => Promise<void>;
        findImplementations: () => Promise<void>;
        documentSymbols: (path?: string) => Promise<SymbolPaletteItem[]>;
        workspaceSymbols: (query: string) => Promise<SymbolPaletteItem[]>;
        renameSymbol: () => Promise<void>;
        showCodeActions: () => Promise<void>;
        organizeImports: () => Promise<string | undefined>;
      }
    | undefined;
  let explorerFilterInput: { focus(): void } | undefined;
  let shownTourStep = "";
  let selectionAnchor = "";
  let selectionCursor = "";
  let navigation = 0;
  let disposed = false;
  const gitHistory = createGitHistory({
    runGit,
    beforeOpen: () => {
    },
    disposed: () => disposed,
  });
  const {
    historyOpen, historyPath, historyEntries, historyHasMore, historyLimit, historyLoading,
    historySelected, historyMessage, historyFiles,
    graphRows, graphHasMore, graphLoading, graphLimit, graphSelected,
    loadGraph, clearGraph, loadHistory, openHistory, selectHistoryCommit, selectGraphCommit,
  } = gitHistory;
  let intentionalStop = false;
  let reconnectTimer: number | undefined;
  let reconnectInFlight = false;
  let restoring = false;
  let cachedClientState = "{}";
  let stateSaveChain: Promise<unknown> = Promise.resolve();

  cleanup(() => {
    disposed = true;
    clearTimeout(reconnectTimer);
    agents.dispose();
    structuredAgents.dispose();
    clientCommands.dispose();
  });

  const editor = createFileEditor(reportError, (path) => {
    const parent = path.split("/").slice(0, -1).join("/");
    if (tree()[parent]) void refreshFolder(parent).catch(reportError);
    if (gitStatus() !== null || sidebar() === "git") void runGit(() => loadGitStatus());
    if (path === ".outpost/commands.json" || isWorkspaceTourPath(path)) scriptsReload.set(scriptsReload() + 1);
  }, (path) => clientCommands.finishWait(path));

  const effective = () => resolveEffectiveSettings(clientConfig().json, workspaceConfig().json, editor.storageWrap());
  effect(() => {
    setAnimationStyle(effective().animation);
  });
  effect(() => {
    editor.setOpenerOverrides(effective().openers);
  });
  effect(() => {
    editor.setExtraOpeners(packageOpeners(packageOpenerKinds(packages(), workspaceTrust()?.choice === "trusted")));
  });
  effect(() => {
    editor.setLanguageContext({
      associations: effective().fileAssociations,
      addedLanguages: packageLanguages(packages()),
      overrides: languageModes(),
    });
  });
  effect(() => {
    const settings = effective();
    editor.setFormatOnSave(settings.formatOnSave && (!workspaceTrust() || workspaceTrust()?.choice === "trusted"));
    editor.setSavePolicy({
      autoSave: settings.autoSave,
      trimTrailingWhitespace: settings.trimTrailingWhitespace,
      insertFinalNewline: settings.insertFinalNewline,
    });
    editor.setViewDefaults({
      showWhitespaces: settings.showWhitespaces,
      indentGuides: settings.indentGuides,
      rulers: settings.rulers,
    });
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
      structuredAgents.setScope(extractAgentScope(cachedClientState));
      workspaces.set(extractWorkspaceRail(cachedClientState, opened));
      refreshDevcontainerLink(opened.host);
      const saved = extractWorkspaceState(cachedClientState, workspaceStateKey(opened.root, opened.host));
      initialTerminalScrollback = saved?.terminalScrollback ?? [];
      terminalScrollback.set(initialTerminalScrollback);
      savedTerminals.set(saved?.terminals ?? null);
      const explorerView = saved?.explorer ?? defaultExplorerView();
      showHidden.set(explorerView.showHidden);
      showIgnored.set(explorerView.showIgnored);
      foldersFirst.set(explorerView.foldersFirst);
      sidebarWidth.set(saved?.sidebarWidth ?? SIDEBAR_DEFAULT);
      terminalHeight.set(saved?.terminalHeight ?? TERMINAL_DEFAULT);
      graphHeight.set(saved?.graphHeight ?? GRAPH_DEFAULT);
      graphCollapsed.set(saved?.graphCollapsed ?? false);
      cutPaths.set([]);
      if (!saved) {
        recentFiles.set([]);
        return;
      }
      recentFiles.set((saved.recentFiles?.length ? saved.recentFiles : recentFilesFromTabs(saved.tabs, saved.activeFile)).filter((path) => !transientTab(path)));
      // Open the saved tree, outermost first, so each folder loads below its parent.
      const reopen = [...(saved.expandedFolders ?? [])].sort((a, b) => a.split("/").length - b.split("/").length);
      // Folders that no longer exist are skipped.
      const { listed } = await listFolders(reopen);
      batch(() => {
        tree.set({ ...tree(), ...listed });
        expanded.set([...new Set([...expanded(), ...Object.keys(listed)])]);
      });
      if (saved.folder) {
        try {
          await listFolder(saved.folder);
        } catch {
          // Keep root if saved folder no longer exists.
        }
      }
      editor.applyPersistedViews(saved.editorViews);
      editor.applyPersistedExtras(saved.editorExtras);
      for (const path of saved.tabs) {
        if (transientTab(path)) continue;
        try {
          await editor.open(path);
        } catch {
          // Skip files that no longer exist or cannot be viewed.
        }
      }
      // A window with no layout of its own for this workspace starts from
      // the one the daemon keeps (another window's).
      let editorLayout = saved.editorLayout;
      if (!editorLayout) {
        const shared = await daemonLayout().catch(() => null) as { editor?: PersistedEditorLayout | null } | null;
        if (shared?.editor) editorLayout = shared.editor;
      }
      editor.restoreLayout(editorLayout, saved.pinnedTabs, saved.activeFile);
      editor.applyPersistedSearchOptions(saved.editorSearch);
      if (saved.diffTabs?.length) {
        const restoredTabs: DiffTabItem[] = [];
        for (const savedTab of saved.diffTabs) {
          const spec = specFromPersistedTab(savedTab);
          if (!spec) continue;
          try {
            const diff = await fetchDiff(spec);
            restoredTabs.push({
              id: savedTab.id,
              spec,
              diff,
              layout: savedTab.layout,
              editable: savedTab.editable,
              draft: null,
              currentHunk: null,
            });
          } catch {
            // Skip a diff that the repository can no longer show.
          }
        }
        diffTabs.set(restoredTabs);
        activeDiffId.set(saved.activeDiffId && restoredTabs.some((tab) => tab.id === saved.activeDiffId) ? saved.activeDiffId : null);
      }
      if (saved.tour) activeTour.set(saved.tour);
      else activeTour.set(null);
      if (saved.sidebar) switchSidebar(saved.sidebar);
    } finally {
      restoring = false;
      restored.set(true);
    }
  }

  // Tabs that are not files on disk (a virtual buffer, a block, a viewer)
  // are not saved with the layout: nothing could reopen them as they were.
  const transientTab = (path: string) => isVirtualBufferPath(path) || isBlockPath(path) || isViewerPath(path);

  effect(() => {
    const ws = workspace();
    const hasVirtual = editor.files().some((file) => transientTab(file.path));
    const tabs = editor.files().map((file) => file.path).filter((path) => !transientTab(path));
    const selectedFile = editor.selected();
    const activeFile = selectedFile && tabs.includes(selectedFile) ? selectedFile : null;
    const currentFolder = folder();
    const openFolders = expanded();
    const activeSidebar = sidebar();
    const terminals = terminalLayout();
    const scrollback = terminalScrollback();
    const pinnedTabs = editor.pinned().filter((path) => !transientTab(path));
    const editorLayout: PersistedEditorLayout | undefined = hasVirtual
      ? serializeDockLayout(syncEditorLayout(editor.dockLayout(), tabs, activeFile, new Set(pinnedTabs)))
      : editor.persistedLayout();
    const editorSearch = editor.persistedSearchOptions();
    const rawViews = editor.persistedViews();
    const editorViews = rawViews && hasVirtual
      ? Object.fromEntries(Object.entries(rawViews).filter(([path]) => !transientTab(path)))
      : rawViews;
    const persistedViews = editorViews && Object.keys(editorViews).length ? editorViews : undefined;
    const persistedDiffs: PersistedDiffTab[] = diffTabs().map((tab) => {
      const item: PersistedDiffTab = { id: tab.id, layout: tab.layout, editable: tab.editable };
      if (tab.spec.contextPath) item.contextPath = tab.spec.contextPath;
      return item;
    });
    const activeDiff = activeDiffId();
    const explorer = normalizeExplorerView({
      showHidden: showHidden(),
      showIgnored: showIgnored(),
      foldersFirst: foldersFirst(),
    });
    const editorExtras = editor.persistedExtras();
    const tour = activeTour();
    const recent = recentFiles();
    const storedSidebarWidth = sidebarWidth() === SIDEBAR_DEFAULT ? undefined : clampSize(sidebarWidth(), SIDEBAR_MIN, SIDEBAR_MAX);
    const storedTerminalHeight = terminalHeight() === TERMINAL_DEFAULT ? undefined : clampSize(terminalHeight(), TERMINAL_MIN, TERMINAL_MAX);
    const storedGraphHeight = graphHeight() === GRAPH_DEFAULT ? undefined : clampSize(graphHeight(), GRAPH_MIN, GRAPH_MAX);
    const storedGraphCollapsed = graphCollapsed() ? true : undefined;
    const rail = workspaces();
    if (!ws || restoring || !restored()) return;
    if (connectionState() === "connected") saveDaemonLayout({ editor: editorLayout ?? null, pinned: pinnedTabs, active: activeFile });
    persistWorkspaceState(ws, {
      tabs,
      activeFile,
      folder: currentFolder,
      expandedFolders: openFolders,
      sidebar: activeSidebar,
      terminals,
      terminalScrollback: scrollback,
      editorLayout,
      pinnedTabs,
      editorSearch,
      editorViews: persistedViews,
      diffTabs: persistedDiffs,
      activeDiffId: activeDiff,
      explorer,
      sidebarWidth: storedSidebarWidth,
      terminalHeight: storedTerminalHeight,
      graphHeight: storedGraphHeight,
      graphCollapsed: storedGraphCollapsed,
      editorExtras,
      recentFiles: recent,
      ...(tour ? { tour } : {}),
    }, rail);
  });

  effect(() => {
    if (!restored()) return;
    // A viewer counts as its file; a block or a virtual buffer is no file.
    const selected = editor.selected();
    const path = !selected || isBlockPath(selected) || isVirtualBufferPath(selected) ? "" : viewerTarget(selected);
    const current = recentFiles();
    const next = pushRecentFile(current, path);
    if (next !== current) recentFiles.set(next);
  });

  effect(() => {
    // The status bar shows the commits to pull and push, which come with the
    // worktrees, so they follow the Git status too.
    if (!(projectMenuOpen() || gitStatus()?.repo) || !workspace()) return;
    workspaceGeneration();
    let cancelled = false;
    worktreeLoading.set(true);
    void (async () => {
      try {
        const raw = await WorkspaceHost.gitWorktreeList();
        if (cancelled || disposed) return;
        gitWorktrees.set(parseGitWorktrees(raw));
        worktreeListError.set("");
      } catch (failure) {
        if (cancelled || disposed) return;
        gitWorktrees.set([]);
        worktreeListError.set(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (!cancelled) worktreeLoading.set(false);
      }
    })();
    return () => { cancelled = true; };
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
    // A drop during workspace recovery still needs a retry after that recovery returns.
    if (reconnectInFlight) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void attemptReconnect(false, attempt + 1);
    }, delay);
  }

  function startReconnect() {
    if (disposed || intentionalStop || connectionState() === "reconnecting" || connectionState() === "upgrade") return;
    agents.expectLoss();
    scheduleNextReconnect(0);
  }

  // What the daemon's folder watch reports: read again only what changed.
  const fileChanges = fileChangeQueue(async (change) => {
    if (disposed || connectionState() !== "connected") return;
    try {
      const folders = foldersToList(change, ["", ...expanded()]);
      if (folders.length) await relistFolders(folders);
      for (const [id, tree] of explorerBlocks) if (!hostExplorers.get(id)?.target) await tree.follow(change);
      const files = filesToCheck(change, editor.files().map((file) => file.path));
      if (files.length) await editor.checkFiles(files);
      if (touchesGit(change) && gitStatus() !== null) await loadGitStatus(change.git || change.rescan);
    } catch (failure) {
      // A folder that goes away between the report and the listing is no news.
      if (!disposed && isDisconnectError(failure)) reportError(failure);
    }
  });
  const stopFileChanges = watchWorkspaceEvents({ files: fileChanges.push });
  cleanup(() => {
    stopFileChanges();
    fileChanges.dispose();
  });

  async function applyConnectedWorkspace(opened: Workspace, isReconnect: boolean) {
    clearReconnectTimer();
    intentionalStop = false;
    batch(() => {
      workspace.set(opened);
      if (!isReconnect) {
        entries.set(opened.entries);
        folder.set("");
        tree.set({ "": opened.entries });
        expanded.set([]);
        setExplorerFilter("");
        gitStatus.set(null);
        // The worktree list loads only when the project menu opens, so the
        // previous workspace's list (and its current row) would otherwise
        // stand in for this one's on the dashboard.
        gitWorktrees.set([]);
        worktreeListError.set("");
        gitHistory.resetForWorkspace();
        diffTabs.set([]);
        activeDiffId.set(null);
        liveBaseMap = {};
        liveBases.set({});
        conflictStageMap = {};
        conflictStages.set({});
        agents.reset();
        structuredAgents.reset();
        askSessionId.set(null);
      }
      connectionState.set("connected");
      reconnectAttempt.set(0);
      reconnectDelay.set(0);
      error.set("");
    });
    editor.setConnected(true);
    void refreshWorkspaceTrust();
    void loadRemoteConfigs();
    if (isReconnect) {
      try {
        await refreshExplorer();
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
    await agents.load();
    if (sidebar() === "git" || gitStatus() !== null) {
      void runGit(() => loadGitStatus());
    } else {
      void Promise.resolve().then(async () => {
        try {
          const snapshot: GitStatusSnapshot = JSON.parse(await WorkspaceHost.gitStatus());
          if (!disposed) gitStatus.set(snapshot);
        } catch {
          // Optional git prefetch when connected workspace or test mock supports gitStatus.
        }
      });
    }
  }

  async function bumpZoom(kind: "uiZoom" | "contentZoom", delta: number) {
    const current = tryParseJsonObject(clientConfig().json);
    const appearance = isPlainObject(current.appearance) ? { ...current.appearance } : {};
    const next = clampZoom((validZoom(appearance[kind]) ?? 100) + delta);
    if (next === 100) delete appearance[kind];
    else appearance[kind] = next;
    const document: Record<string, unknown> = { ...current };
    if (Object.keys(appearance).length === 0) delete document.appearance;
    else document.appearance = appearance;
    const payload: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfigUpdate(JSON.stringify(document)));
    clientConfig.set(payload);
  }

  async function refreshWorkspaceTrust() {
    try {
      const payload = trustState(JSON.parse(await WorkspaceHost.workspaceTrust()));
      if (!disposed && payload) workspaceTrust.set(payload);
    } catch {
      // Keep the previous choice when the daemon does not answer.
    }
  }

  async function setWorkspaceTrust(choice: WorkspaceTrustState["choice"]) {
    const payload = trustState(JSON.parse(await WorkspaceHost.workspaceTrustSet(choice)));
    if (payload) workspaceTrust.set(payload);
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
      if (connectionState() === "reconnecting" && reconnectAttempt() > 0 && reconnectTimer === undefined) {
        scheduleNextReconnect(reconnectAttempt() - 1);
      }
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
        serverNotice.set(t("message.daemonStopped"));
      });
    });
  }

  async function restartServer() {
    intentionalStop = false;
    clearReconnectTimer();
    editor.setConnected(false);
    connectionState.set("reconnecting");
    agents.expectLoss();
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
      serverNotice.set(t("message.daemonRestarted"));
    });
  }

  function workspaceDashboardGit() {
    const status = gitStatus();
    const root = workspace()?.root ?? "";
    const trees = gitWorktrees();
    const current = trees.find((tree) => tree.is_current) ?? trees.find((tree) => tree.path === root);
    if (current) {
      return {
        branch: worktreeBranchLabel(current.branch, current.head),
        dirty: current.dirty,
        ahead: current.ahead,
        behind: current.behind,
      };
    }
    if (status?.repo) {
      return { branch: status.branch || "HEAD", dirty: status.entries.length, ahead: null, behind: null };
    }
    return { branch: null, dirty: null, ahead: null, behind: null };
  }

  function openDashboard() {
    dashboardPinned.set(true);
  }

  function openDashboardShortcut(action: DashboardShortcut) {
    if (action === "quickOpen") showPalette("files");
    else if (action === "commands") showPalette("commands");
    else if (action === "search") openSearchSidebar(false);
    else openSettings("local");
  }

  function openSettings(initialScope: SettingsScope = "local", initialCategory?: string) {
    if (!workspace() && initialScope !== "local") return;
    if (initialCategory) {
      settingsCategory.set(initialCategory);
      settingsOpen.set(initialScope);
    } else {
      settingsCategory.set(undefined);
      // Settings is a tab: when it is open behind another tab, bring it forward.
      if (settingsOpen() === initialScope && editor.selected() !== blockId("settings")) editor.select(blockId("settings"));
      else settingsOpen.set(settingsOpen() === initialScope ? null : initialScope);
    }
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

  function activeDiffItem() {
    const id = activeDiffId();
    return diffTabs().find((tab) => tab.id === id) ?? null;
  }

  function updateDiffTab(id: string, patch: Partial<DiffTabItem>) {
    diffTabs.set(diffTabs().map((tab) => tab.id === id ? { ...tab, ...patch } : tab));
  }

  async function fetchDiff(spec: DiffTabSpec): Promise<GitDiffSnapshot> {
    if (spec.mode === "head") return normalizeGitDiff(await WorkspaceHost.gitDiff(spec.path));
    const refs = gitRefsForMode(spec.mode, spec.rev);
    return normalizeGitDiff(await WorkspaceHost.gitDiffBetween(
      spec.path,
      refs.base,
      refs.target,
      spec.contextPath ?? null,
    ));
  }

  async function showDiff(spec: DiffTabSpec, replaceId?: string) {
    const diff = await fetchDiff(spec);
    const id = encodeDiffTabId(spec);
    const previous = diffTabs().find((tab) => tab.id === (replaceId ?? id));
    const next: DiffTabItem = {
      id,
      spec,
      diff,
      layout: previous?.layout ?? "split",
      editable: previous?.editable ?? false,
      draft: previous?.editable ? previous.draft : null,
      currentHunk: null,
    };
    const kept = diffTabs().filter((tab) => tab.id !== id && tab.id !== replaceId);
    diffTabs.set([...kept, next].slice(-16));
    activeDiffId.set(id);
    editor.openBlock(blockId("diff", id), { title: diffTabLabel(spec), icon: "file-diff", detail: spec.path });
  }

  async function loadGitStatus(commits = true) {
    const next: GitStatusSnapshot = JSON.parse(await WorkspaceHost.gitStatus());
    gitStatus.set(next);
    if (!next.repo) clearGraph();
    else if (commits) void loadGraph(graphLimit()).catch(reportError);
    const tabs = diffTabs();
    if (!tabs.length) return;
    const refreshed: DiffTabItem[] = [];
    for (const tab of tabs) {
      if (tab.spec.mode === "commit") {
        refreshed.push(tab);
        continue;
      }
      if (!next.repo || !next.entries.some((entry) => entry.path === tab.spec.path)) continue;
      try {
        const diff = await fetchDiff(tab.spec);
        refreshed.push({ ...tab, diff, draft: tab.editable ? tab.draft : null });
      } catch {
        refreshed.push(tab);
      }
    }
    diffTabs.set(refreshed);
    const active = activeDiffId();
    if (active && !refreshed.some((tab) => tab.id === active)) activeDiffId.set(null);
  }

  effect(() => {
    const path = editor.selected();
    const repo = Boolean(gitStatus()?.repo);
    if (!path || !repo || path.startsWith("untitled:")) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void WorkspaceHost.gitDiff(path).then((raw) => {
        if (cancelled) return;
        const diff = normalizeGitDiff(raw);
        if (diff.binary) return;
        liveBaseMap = { ...liveBaseMap, [path]: diff.old_exists ? diff.old_text : "" };
        liveBases.set(liveBaseMap);
      }).catch(() => {});
    }, 40);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  effect(() => {
    const path = editor.selected();
    const entry = gitStatus()?.entries.find((item) => item.path === path);
    if (!path || !entry || !isConflictedGitEntry(entry) || conflictStageMap[path]) return;
    let cancelled = false;
    void WorkspaceHost.gitConflictStages(path).then((raw) => {
      if (cancelled) return;
      const parsed = parseGitConflict(raw);
      if (!parsed.conflicted || parsed.binary) return;
      conflictStageMap = {
        ...conflictStageMap,
        [path]: { base: parsed.base, current: parsed.current, incoming: parsed.incoming },
      };
      conflictStages.set(conflictStageMap);
    }).catch(() => {});
    return () => { cancelled = true; };
  });

  function switchSidebar(tab: Sidebar) {
    sidebar.set(tab);
    sidebarVisible.set(true);
    if (tab === "git") void runGit(() => loadGitStatus());
    if (tab === "search") searchFocusSeq.set(searchFocusSeq() + 1);
  }

  function openSearchSidebar(withReplace = false) {
    searchWithReplace.set(withReplace);
    switchSidebar("search");
  }

  function activeWorkspaceName(): string {
    const current = workspace();
    if (!current) return "outpost";
    const matched = workspaces().find((item) => isActiveWorkspaceItem(item, current));
    if (matched) return matched.name;
    return current.root.split("/").filter(Boolean).pop() || current.root;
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
    worktreeForm.set(false);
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
      error.set(t("error.workspaceNameTarget"));
      return;
    }
    const items = [...workspaces()];
    const index = editingWorkspace();
    const normalized = normalizeTargetString(target);
    if (items.some((entry, idx) => idx !== index && normalizeTargetString(entry.target) === normalized)) {
      error.set(t("error.workspaceExists"));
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
    projectMenuOpen.set(false);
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
        initialTerminalScrollback = [];
        terminalScrollback.set([]);
        terminalCapture.set(false);
        terminalFocused.set(false);
        editorFocused.set(false);
        explorerSelectMode.set(false);
        explorerSelection.set([]);
        selectionAnchor = "";
        selectionCursor = "";
        renaming.set(false);
        cutPaths.set([]);
        terminalOpen.set(false);
        activeTour.set(null);
        shownTourStep = "";
        recentFiles.set([]);
        dashboardPinned.set(false);
        workspaceGeneration.set(workspaceGeneration() + 1);
        searchReplacePreview.set(null);
        diffTabs.set([]);
        activeDiffId.set(null);
        historyOpen.set(false);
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

  function stepWorkspace(direction: 1 | -1) {
    const items = workspaces();
    if (items.length < 2 || switchingWorkspace() || busy()) return;
    const current = workspace();
    const index = current ? items.findIndex((item) => isActiveWorkspaceItem(item, current)) : -1;
    const next = items[adjacentWorkspaceIndex(index, items.length, direction)];
    if (!next || isActiveWorkspaceItem(next)) return;
    void switchWorkspace(next);
  }

  async function rememberWorkspace(item: NamedWorkspace) {
    const key = normalizeTargetString(item.target);
    const items = [...workspaces()];
    if (!items.some((entry) => normalizeTargetString(entry.target) === key)) items.push(item);
    workspaces.set(items);
    const write = stateSaveChain.catch(() => {}).then(async () => {
      if (disposed) return;
      cachedClientState = updateWorkspaceRailDoc(cachedClientState, workspaces());
      await WorkspaceHost.clientStateUpdate(cachedClientState);
    });
    stateSaveChain = write.catch(() => {});
    await write;
  }

  /** Lists the open workspace's agent sessions or every workspace's, and keeps the choice. */
  function setAgentScope(scope: AgentListScope) {
    structuredAgents.setScope(scope);
    const saved = structuredAgents.scope();
    stateSaveChain = stateSaveChain.catch(() => {}).then(async () => {
      if (disposed) return;
      cachedClientState = updateAgentScopeDoc(cachedClientState, saved);
      await WorkspaceHost.clientStateUpdate(cachedClientState);
    }).catch(() => {});
  }

  /**
   * Opens an agent session that belongs to another workspace on this host:
   * the window switches to that workspace, then shows the session.
   */
  async function openAgentInWorkspace(root: string, id: string) {
    const current = workspace();
    if (!current || busy() || switchingWorkspace()) return;
    const target = workspaceTargetString(root, current.host);
    const known = workspaces().find((entry) => normalizeTargetString(entry.target) === normalizeTargetString(target));
    const item = known ?? { name: workspaceRootName(root), target };
    structuredAgents.openAfterSwitch(root, id);
    if (!known) await rememberWorkspace(item);
    await switchWorkspace(item);
    if (normalizeTargetString(workspace()?.root ?? "") !== normalizeTargetString(root)) {
      structuredAgents.cancelOpenAfterSwitch();
      return;
    }
    switchSidebar("agents");
  }

  function railEntryForPath(path: string, host: string | null, label: string): NamedWorkspace {
    const target = workspaceTargetString(path, host);
    const existing = workspaces().find((entry) => normalizeTargetString(entry.target) === normalizeTargetString(target));
    return existing ?? { name: worktreeRailName(workspace()?.root ?? path, label), target };
  }

  function openWorktreeForm() {
    worktreeBranch.set("");
    worktreeCreateBranch.set(true);
    worktreeBase.set("");
    worktreePath.set("");
    worktreePathCustom = false;
    workspaceForm.set(false);
    worktreeForm.set(true);
    projectMenuOpen.set(true);
  }

  function onWorktreeBranch(value: string) {
    worktreeBranch.set(value);
    const root = workspace()?.root;
    if (!worktreePathCustom && root) {
      const branch = value.trim();
      worktreePath.set(branch ? defaultWorktreePath(root, branch) : "");
    }
  }

  async function submitWorktreeForm() {
    const current = workspace();
    if (!current) return;
    const branch = worktreeBranch().trim();
    const path = (worktreePath().trim() || defaultWorktreePath(current.root, branch)).trim();
    if (!branch) {
      error.set(t("error.branchName"));
      return;
    }
    if (!path) {
      error.set(t("error.worktreePath"));
      return;
    }
    const createBranch = worktreeCreateBranch();
    const baseText = worktreeBase().trim();
    const base = createBranch && baseText ? baseText : null;
    let dest = path;
    let label = branch;
    let ready = false;
    await run(async () => {
      const listed = parseGitWorktrees(await WorkspaceHost.gitWorktreeAdd(path, branch, createBranch, base));
      gitWorktrees.set(listed);
      const found = listed.find((item) => item.branch === branch)
        ?? listed.find((item) => normalizeTargetString(item.path) === normalizeTargetString(path));
      dest = found?.path ?? path;
      label = found ? worktreeBranchLabel(found.branch, found.head) : branch;
      ready = true;
    });
    if (!ready) return;
    const item = railEntryForPath(dest, current.host, label);
    const known = workspaces().some((entry) => normalizeTargetString(entry.target) === normalizeTargetString(item.target));
    if (!known) await rememberWorkspace(item);
    worktreeForm.set(false);
    await switchWorkspace(item);
  }

  async function visitWorktree(tree: GitWorktree) {
    const current = workspace();
    if (!current) return;
    const label = worktreeBranchLabel(tree.branch, tree.head);
    const item = railEntryForPath(tree.path, current.host, label);
    const known = workspaces().some((entry) => normalizeTargetString(entry.target) === normalizeTargetString(item.target));
    if (!known) await rememberWorkspace(item);
    await switchWorkspace(item);
  }

  function worktreeIsActive(tree: GitWorktree): boolean {
    const root = workspace()?.root;
    return Boolean(root && normalizeTargetString(root) === normalizeTargetString(tree.path));
  }

  async function removeWorktree(tree: GitWorktree) {
    if (!canRemoveWorktree(tree, worktreeIsActive(tree))) return;
    const name = worktreeFolderName(tree.path);
    const result = await AlertDialog.show({
      title: t("dialog.removeWorktree", { name }),
      description: t("dialog.removeWorktreeDescription", { path: tree.path }),
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "confirm", label: t("dialog.remove"), role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    const host = workspace()?.host ?? null;
    await run(async () => {
      const listed = parseGitWorktrees(await WorkspaceHost.gitWorktreeRemove(tree.path));
      gitWorktrees.set(listed);
      const key = normalizeTargetString(workspaceTargetString(tree.path, host));
      workspaces.set(workspaces().filter((entry) => normalizeTargetString(entry.target) !== key));
    });
  }

  const agents = createAgentSessions({
    connected: () => connectionState() === "connected",
    listVisible: () => sidebar() === "agents",
    reportError,
  });
  const structuredAgents = createStructuredAgents({
    connected: () => connectionState() === "connected",
    listVisible: () => sidebar() === "agents" || askOpen(),
    backgroundSessionId: () => askOpen() ? askSessionId() : null,
    workspaceRoot: () => {
      const current = workspace();
      return current ? workspaceTargetString(current.root, current.host) : "";
    },
    workspacePath: () => workspace()?.root ?? "",
    workspaceTrust: () => workspaceTrust()?.choice,
    configJson: () => daemonConfig().json,
    reportError,
  });
  const askView = () => structuredAgents.views()[askSessionId() ?? ""];
  const structuredAskNames = () => structuredAgents.picker().map((agent) => agent.name);
  const agentChatOpen = () => structuredAgentsAvailable()
    && sidebar() === "agents"
    && structuredAgents.screen() !== "list"
    && !settingsOpen()
    && !historyOpen()
    && !activeDiffItem()
    && !searchReplacePreview()
    && !switchingWorkspace();

  function currentAskContext() {
    const path = editor.selected();
    const file = path ? editor.files().find((item) => item.path === path) : undefined;
    return editorAskContext({
      path,
      text: file?.value ?? "",
      caret: path ? editor.cursors()[path] ?? null : null,
      selection: path ? editor.selections(path).at(-1) ?? null : null,
    });
  }

  function insertAgentAnswer() {
    const id = askSessionId();
    const answer = id ? askAnswer(askView()?.transcript.items ?? []) : agents.answer();
    const path = editor.selected();
    if (!answer.trim() || !path || editor.large()?.path === path) return;
    const file = editor.files().find((item) => item.path === path);
    if (!file || file.readOnly || editor.viewReadOnly(path)) return;
    const selection = editor.selections(path).at(-1) ?? null;
    const cursor = editor.cursors()[path];
    const caret = cursor
      ? { line: Math.max(0, cursor.line - 1), column: Math.max(0, cursor.column - 1) }
      : null;
    const next = insertAnswer(file.value, answer, caret, selection);
    if (!next) return;
    editor.refs.get(path)?.edit([{ range: next.range, text: answer }]);
    editor.edit(path, next.text);
  }

  async function askAgent(name: string, question: string) {
    if (!structuredAgentsAvailable()) return askTerminalAgent(name, question);
    askSessionId.set(null);
    const id = await structuredAgents.start({ agent: name, prompt: askMessage(currentAskContext(), question) }, false);
    if (id) askSessionId.set(id);
  }

  function askTerminalAgent(name: string, question: string) {
    askSessionId.set(null);
    structuredAgents.closeView();
    const message = `${askMessage(currentAskContext(), question)}\r`;
    askOpen.set(false);
    return agents.ask(name, message, () => switchSidebar("agents"));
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

  /** Lists one folder into the tree cache, without changing the current folder. */
  async function loadFolder(path: string): Promise<Entry[]> {
    const listed: Entry[] = JSON.parse(await WorkspaceHost.list(path || "."));
    tree.set({ ...tree(), [path]: listed });
    return listed;
  }

  /** Lists `path` again if the tree shows it. */
  async function refreshFolder(path: string) {
    const listed = await loadFolder(path);
    if (path === folder()) entries.set(listed);
  }

  /** Makes `path` the current folder and opens it, and its parents, in the tree. */
  async function listFolder(path: string) {
    const request = ++navigation;
    const ancestors = folderAncestors(path);
    for (const ancestor of ancestors) {
      if (!tree()[ancestor]) await loadFolder(ancestor);
    }
    const listed = await loadFolder(path);
    if (request === navigation) batch(() => {
      entries.set(listed);
      folder.set(path);
      const open = new Set(expanded());
      for (const ancestor of [...ancestors, path]) if (ancestor) open.add(ancestor);
      expanded.set([...open]);
    });
  }

  /**
   * Lists folders in one daemon round trip. A host without the batched request
   * lists them one at a time. Folders that cannot be listed land in `failed`.
   */
  async function listFolders(paths: string[]): Promise<{ listed: Record<string, Entry[]>; failed: Record<string, unknown> }> {
    const listed: Record<string, Entry[]> = {};
    const failed: Record<string, unknown> = {};
    if (!paths.length) return { listed, failed };
    let listings: { path: string; entries?: Entry[]; error?: string }[] | undefined;
    try {
      listings = JSON.parse(await WorkspaceHost.listMany(paths.map((path) => path || ".")));
    } catch {
      listings = undefined;
    }
    if (listings && listings.length === paths.length) {
      listings.forEach((listing, index) => {
        const path = paths[index]!;
        if (listing.entries) listed[path] = listing.entries;
        else failed[path] = new Error(listing.error ?? "Cannot list folder");
      });
      return { listed, failed };
    }
    for (const path of paths) {
      try {
        listed[path] = JSON.parse(await WorkspaceHost.list(path || "."));
      } catch (error) {
        failed[path] = error;
      }
    }
    return { listed, failed };
  }

  /** Lists the root and every open folder again; drops open folders that are gone. */
  async function refreshExplorer() {
    await relistFolders(["", ...expanded()]);
  }

  async function relistFolders(paths: string[]) {
    // List every folder first, then update the tree once: one render, not one per folder.
    const { listed, failed } = await listFolders(paths);
    if ("" in failed) throw failed[""];
    const gone = Object.keys(failed);
    batch(() => {
      tree.set({ ...tree(), ...listed });
      if (gone.length) {
        const stale = (path: string) => gone.some((dead) => path === dead || path.startsWith(`${dead}/`));
        expanded.set(expanded().filter((path) => !stale(path)));
        tree.set(Object.fromEntries(Object.entries(tree()).filter(([path]) => !stale(path))));
        if (stale(folder())) folder.set("");
      }
      entries.set(tree()[folder()] ?? []);
    });
  }

  /** Sets the current folder to one the tree has listed, without listing it again. */
  function setCurrentFolder(path: string) {
    if (path === folder() || !tree()[path]) return;
    batch(() => {
      folder.set(path);
      entries.set(tree()[path]);
    });
  }

  /** Opens a closed folder in the tree, or closes an open one. */
  async function toggleFolder(path: string) {
    if (expanded().includes(path)) {
      batch(() => {
        expanded.set(expanded().filter((open) => open !== path));
        if (folder() === path || folder().startsWith(`${path}/`)) setCurrentFolder(parentFolder(path));
      });
      return;
    }
    await listFolder(path);
  }

  function collapseExplorer() {
    batch(() => {
      expanded.set([]);
      setCurrentFolder("");
    });
  }

  const explorerOptions = () => ({
    patterns: effective().hiddenPatterns,
    query: "",
    showHidden: showHidden(),
    showIgnored: showIgnored(),
    foldersFirst: foldersFirst(),
  });

  const treeRows = () => explorerTreeRows(tree(), expanded(), appliedExplorerFilter(), explorerOptions(), isHiddenEntry);
  const unhiddenEntries = () => visibleExplorerEntries(tree()[""] ?? [], {
    patterns: effective().hiddenPatterns,
    query: "",
    showHidden: showHidden(),
    showIgnored: showIgnored(),
    foldersFirst: foldersFirst(),
  }, isHiddenEntry);

  function toggleExplorerSelectMode() {
    if (multiSelecting()) {
      explorerSelectMode.set(false);
      explorerSelection.set([]);
      selectionAnchor = "";
      selectionCursor = "";
      renaming.set(false);
    } else {
      explorerSelectMode.set(true);
    }
  }

  function toggleExplorerSelection(path: string) {
    explorerSelection.set(explorerSelection().includes(path)
      ? explorerSelection().filter((item) => item !== path)
      : [...explorerSelection(), path]);
    selectionAnchor = path;
    selectionCursor = path;
    renaming.set(false);
  }

  function selectExplorerRange(path: string) {
    const paths = treeRows().map((row) => row.path);
    const target = paths.indexOf(path);
    if (target < 0) return;
    const anchor = selectionAnchor ? paths.indexOf(selectionAnchor) : -1;
    if (anchor < 0) {
      selectionAnchor = path;
      selectionCursor = path;
      explorerSelection.set([path]);
    } else {
      selectionCursor = path;
      explorerSelection.set(paths.slice(Math.min(anchor, target), Math.max(anchor, target) + 1));
    }
    renaming.set(false);
  }

  function extendExplorerSelection(direction: number) {
    const paths = treeRows().map((row) => row.path);
    const anchor = paths.indexOf(selectionAnchor);
    const cursor = paths.indexOf(selectionCursor);
    if (anchor < 0 || cursor < 0) return;
    const next = Math.max(0, Math.min(paths.length - 1, cursor + direction));
    selectionCursor = paths[next];
    explorerSelection.set(paths.slice(Math.min(anchor, next), Math.max(anchor, next) + 1));
  }

  function selectExplorerPath(path: string) {
    explorerSelection.set([path]);
    selectionAnchor = path;
    selectionCursor = path;
    renaming.set(false);
  }

  /** Up and Down: the row above or below the cursor, or the first row when none is selected. */
  function moveExplorerCursor(direction: number) {
    const paths = treeRows().map((row) => row.path);
    if (!paths.length) return;
    const cursor = paths.indexOf(selectionCursor);
    const next = cursor < 0
      ? (direction > 0 ? 0 : paths.length - 1)
      : Math.max(0, Math.min(paths.length - 1, cursor + direction));
    selectExplorerPath(paths[next]);
  }

  /** Right opens a closed folder, then steps into it; Left closes an open folder, then steps out to its parent. */
  function stepExplorerTree(into: boolean) {
    const rows = treeRows();
    const at = rows.findIndex((row) => row.path === selectionCursor);
    if (at < 0) {
      moveExplorerCursor(1);
      return;
    }
    const row = rows[at];
    const folder = row.entry.kind === "directory";
    if (into) {
      if (!folder) return;
      if (!row.open) void run(() => toggleFolder(row.path));
      else if (rows[at + 1]?.depth > row.depth) selectExplorerPath(rows[at + 1].path);
      return;
    }
    if (folder && row.open) {
      void run(() => toggleFolder(row.path));
      return;
    }
    const parent = parentFolder(row.path);
    if (parent) selectExplorerPath(parent);
  }

  /** Where a new entry goes: the selected folder, else the folder of the selected file, else the root. */
  function creationFolder(): string {
    const path = explorerSelection()[0] || selectionCursor;
    if (!path) return "";
    const row = treeRows().find((item) => item.path === path);
    if (!row) return "";
    return row.entry.kind === "directory" ? path : parentFolder(path);
  }

  function startCreating(directory: boolean, parent = creationFolder()) {
    renaming.set(false);
    createName.set("");
    creating.set({ directory, parent });
  }

  async function createExplorerEntry() {
    const target = creating();
    const name = createName().trim().replace(/^\/+|\/+$/g, "");
    if (!target || !name) return;
    if (name.split("/").some((part) => !part || part === "." || part === "..")) {
      reportError(new Error("Enter a name without empty, . or .. parts"));
      return;
    }
    const path = target.parent ? `${target.parent}/${name}` : name;
    let made = false;
    await run(async () => {
      await WorkspaceHost.explorerCreate(path, target.directory);
      made = true;
      creating.set(null);
      const opened = folderAncestors(path).filter(Boolean);
      if (target.directory) opened.push(path);
      expanded.set([...new Set([...expanded(), ...opened])]);
      await refreshExplorer();
      selectExplorerPath(path);
    });
    // openFile runs on its own: it does nothing while another action is busy.
    if (made && !target.directory) await openFile(path);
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
    const parent = parentFolder(from);
    const to = parent ? `${parent}/${name}` : name;
    if (to === from) {
      renaming.set(false);
      return;
    }
    await run(async () => {
      await WorkspaceHost.explorerRename(from, to, false);
      editor.moveTree(from, to);
      // Keep a renamed folder open under its new name.
      expanded.set(expanded().map((path) => remapMovedPath(path, from, to) ?? path));
      explorerSelection.set([]);
      renaming.set(false);
      await refreshExplorer();
    });
  }

  async function deleteExplorerSelection(paths: string[] = explorerSelection().slice()) {
    if (!paths.length) return;
    const result = await AlertDialog.show({
      title: t("dialog.deleteEntries", { count: paths.length }),
      description: `${paths.join("\n")}\n${t("dialog.cannotUndo")}`,
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "confirm", label: t("dialog.delete"), role: "destructive" },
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
        await refreshExplorer();
      }
    });
  }

  function cutExplorerSelection(paths: string[] = explorerSelection().slice()) {
    if (!paths.length) return;
    cutPaths.set(paths);
    renaming.set(false);
  }

  async function pasteCutEntries(target = folder()) {
    const items = cutPaths();
    if (!items.length) return;
    await moveEntries(items, target);
    cutPaths.set([]);
  }

  /** Moves entries into `target`, asking before it replaces one there. */
  async function moveEntries(items: string[], target: string) {
    let overwriteAll = false;
    let skipAll = false;
    await run(async () => {
      const present = tree()[target] ?? await loadFolder(target);
      for (const from of items) {
        const name = from.split("/").pop() ?? "";
        if (!name || name === "." || name === "..") continue;
        const to = target ? `${target}/${name}` : name;
        if (to === from || to.startsWith(`${from}/`)) continue;
        const exists = present.some((entry) => entry.name === name);
        let overwrite = overwriteAll;
        if (exists && !overwriteAll && !skipAll) {
          const result = await AlertDialog.show({
            title: t("dialog.replace", { name }),
            description: t("dialog.alreadyExists", { path: to }),
            actions: [
              { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
              { id: "skip", label: t("dialog.skip") },
              { id: "overwrite", label: t("dialog.overwrite"), role: "destructive" },
              { id: "skip-all", label: t("dialog.skipRemaining") },
              { id: "overwrite-all", label: t("dialog.overwriteRemaining"), role: "destructive" },
            ],
          });
          if (result.action === "cancel") break;
          if (result.action === "skip" || result.action === "skip-all") {
            if (result.action === "skip-all") skipAll = true;
            continue;
          }
          if (result.action === "overwrite-all") overwriteAll = true;
          overwrite = true;
        } else if (exists && skipAll) {
          continue;
        }
        await WorkspaceHost.explorerRename(from, to, overwrite);
        editor.moveTree(from, to);
        expanded.set(expanded().map((path) => remapMovedPath(path, from, to) ?? path));
      }
      explorerSelection.set([]);
      // Show where the entries went.
      if (target && !expanded().includes(target)) expanded.set([...expanded(), target]);
      await refreshExplorer();
    });
  }

  /** The folder a drop on tree row `index` lands in: the folder itself, a file's folder, or the root below the last row. */
  function dropFolderAt(index: number): string {
    const row = treeRows()[index];
    if (!row) return "";
    return row.entry.kind === "directory" ? row.path : parentFolder(row.path);
  }

  function startEntryDrag(path: string) {
    if (busy() || renaming() || creating()) return;
    draggedPaths.set(explorerSelection().includes(path) ? explorerSelection().slice() : [path]);
    dropFolder.set(null);
  }

  function hoverEntryDrag(path: string) {
    if (!draggedPaths().length) return;
    dropFolder.set(dropFolderAt(treeRows().findIndex((row) => row.path === path)));
  }

  /** Drops what was dragged from row `path` on the row the pointer is over now. */
  async function endEntryDrag(path: string, event: PanEvent) {
    const items = draggedPaths();
    draggedPaths.set([]);
    dropFolder.set(null);
    if (!items.length || event.cancelled) return;
    const start = treeRows().findIndex((row) => row.path === path);
    if (start < 0) return;
    const grab = dragGrab.path === path ? dragGrab.offsetY : layout.treeRowHeight / 2;
    const target = dropFolderAt(start + Math.floor((grab + event.translation.y) / layout.treeRowHeight));
    const moving = items.filter((from) => parentFolder(from) !== target && target !== from && !target.startsWith(`${from}/`));
    if (!moving.length) return;
    await moveEntries(moving, target);
  }

  function setExplorerFilter(value: string) {
    explorerFilter.set(value);
    if (explorerFilterTimer) clearTimeout(explorerFilterTimer);
    explorerFilterTimer = undefined;
    if (!value) {
      appliedExplorerFilter.set("");
      return;
    }
    explorerFilterTimer = setTimeout(() => {
      explorerFilterTimer = undefined;
      appliedExplorerFilter.set(explorerFilter());
    }, EXPLORER_FILTER_DELAY_MS);
  }

  function cancelRenaming() {
    renaming.set(false);
    // Renaming selected the row; outside select mode, put it back.
    if (!explorerSelectMode()) explorerSelection.set([]);
  }

  /** "Open With…" for the active file, from the command palette. */
  function openActiveWithMenu() {
    const path = editor.selected();
    if (!path) return;
    void Menu.popup(editor.openersFor(path).map((opener, index) => ({
      label: index === 0 ? t("menu.openWithDefault", { name: opener.label }) : opener.label,
      onSelect: () => { void openFileWith(path, opener.id); },
    }))).catch(reportError);
  }

  /**
   * Opens the preview of a Markdown file through the preview role: the
   * built-in preview block, or the package kind `roles.preview` names,
   * started on the file. `side` opens the source and puts the preview to
   * its right.
   */
  async function openMarkdownPreview(path: string, side = false) {
    if (side && !editor.files().some((entry) => entry.path === path)) await editor.open(path);
    const chosen = effective().roles.preview;
    const kind = chosen && isPackageKind(chosen) ? packageKinds().find((item) => item.kind === chosen) : undefined;
    if (kind) {
      if (side) editor.select(path);
      await openPackageKind(kind.kind, kind.title, path);
      const shown = editor.selected();
      if (side && shown && shown !== path) editor.split("right", shown);
      return;
    }
    const id = previewBlockId(path);
    const shownAlready = editor.openBlocks().includes(id);
    if (side && !shownAlready) editor.select(path);
    editor.openBlock(id, { title: t("blocks.preview", { name: path.split("/").pop() ?? path }), icon: "eye", detail: path });
    if (side && !shownAlready) editor.split("right", id);
  }

  /** Mod+Shift+M: from a Markdown file to its preview, and from a preview back to its file. */
  function toggleMarkdownPreview() {
    const selected = editor.selected();
    if (!selected) return;
    const source = previewTarget(selected);
    if (source) {
      void editor.open(source).catch(reportError);
      return;
    }
    if (isMarkdownFile(selected)) void openMarkdownPreview(selected).catch(reportError);
  }

  editor.onMarkdownPreview((path) => { void openMarkdownPreview(path).catch(reportError); });

  // Format Document asks the formatter role first: a package kind that
  // formats the file's extension (roles.formatter picks among several),
  // on its running block or a new one. Its `format` answers `{"text"}`.
  editor.onFormat(async (path, text) => {
    const found = packageFormatterFor(packages(), workspaceTrust()?.choice === "trusted", path, effective().roles.formatter);
    if (!found) return null;
    const id = (await daemonBlocks()).find((item) => item.kind === found.kind)?.id ?? await newBlock(found.kind);
    const value = await callBlock(id, "format", { path, text }) as { text?: unknown } | null;
    if (typeof value?.text !== "string") throw new Error(`${found.title} returned no text`);
    return value.text;
  });

  /** Reveals a path in the sidebar's explorer. */
  async function revealInSidebar(path: string) {
    switchSidebar("explorer");
    await listFolder(parentFolder(path));
    explorerSelection.set([path]);
    selectionAnchor = path;
    selectionCursor = path;
  }

  /**
   * Reveal in Explorer goes through the explorer role: the sidebar's own
   * tree, unless `roles.explorer` names a package kind, whose block (the
   * running one, or a new one) is asked to `reveal` the path.
   */
  async function revealActiveFile() {
    const selected = editor.selected();
    const path = selected ? viewerTarget(selected) : null;
    if (!path || path.startsWith("untitled:")) return;
    const chosen = effective().roles.explorer;
    if (chosen && isPackageKind(chosen)) {
      const id = (await daemonBlocks()).find((item) => item.kind === chosen)?.id ?? await newBlock(chosen);
      await callBlock(id, "reveal", { path });
      // A dock kind's block comes to the front; a sidebar one shows in its section.
      const kind = packageKinds().find((item) => item.kind === chosen);
      if (kind) editor.openBlock(blockId("pkg", id), { title: kind.title, icon: "package" });
      return;
    }
    await revealInSidebar(path);
  }

  /** Opens the tree down to the active file, without switching the sidebar. */
  let revealedPath = "";
  effect(() => {
    const selectedPath = editor.selected();
    const path = selectedPath ? viewerTarget(selectedPath) : null;
    if (!path || path === revealedPath || path.startsWith("untitled:") || isVirtualBufferPath(path) || !workspace()) return;
    revealedPath = path;
    void Promise.resolve().then(async () => {
      if (restoring || editor.selected() !== path) return;
      const parent = parentFolder(path);
      const missing = folderAncestors(path).filter((dir) => dir && !expanded().includes(dir));
      if (missing.length || !tree()[parent]) {
        try {
          for (const dir of folderAncestors(path)) if (!tree()[dir]) await loadFolder(dir);
        } catch {
          return;
        }
        expanded.set([...new Set([...expanded(), ...missing])]);
      }
      // The row of the active file is highlighted already; arrow keys continue from it.
      if (!explorerSelection().length) {
        selectionAnchor = path;
        selectionCursor = path;
      }
    });
  });

  function startRenaming(path: string) {
    creating.set(null);
    explorerSelection.set([path]);
    renameName.set(path.split("/").pop() ?? "");
    renaming.set(true);
  }

  /** The explorer header's menu: what the tree shows and how it is ordered. */
  function openExplorerViewMenu() {
    void Menu.popup([
      { label: t("explorer.filterFiles"), onSelect: () => { explorerFilterOpen.set(true); setTimeout(() => explorerFilterInput?.focus(), 0); } },
      { label: t("ui.refresh"), onSelect: () => { void run(() => refreshExplorer()); } },
      { label: t("explorer.collapse"), disabled: !expanded().length, onSelect: collapseExplorer },
      { label: t("menu.paste"), disabled: !cutPaths().length, onSelect: () => { void pasteCutEntries(); } },
      { type: "separator" },
      { label: t("menu.showHidden"), checked: showHidden(), onSelect: () => showHidden.set(!showHidden()) },
      { label: t("menu.showIgnored"), checked: showIgnored(), onSelect: () => showIgnored.set(!showIgnored()) },
      { label: t("menu.foldersFirst"), checked: foldersFirst(), onSelect: () => foldersFirst.set(!foldersFirst()) },
      { type: "separator" },
      { label: t("menu.selectFiles"), checked: multiSelecting(), onSelect: toggleExplorerSelectMode },
    ]).catch(reportError);
  }

  /** A tree row's menu. It acts on the selection when the row is in it, else on the row. */
  function openEntryMenu(path: string, at?: { x: number; y: number }) {
    const row = treeRows().find((item) => item.path === path);
    if (!row || busy()) return;
    const isDirectory = row.entry.kind === "directory";
    const targets = explorerSelection().includes(path) ? explorerSelection().slice() : [path];
    const here = isDirectory ? path : parentFolder(path);
    selectionAnchor = path;
    selectionCursor = path;
    const openers = isDirectory ? [] : editor.openersFor(path);
    void Menu.popup([
      !isDirectory && openers.length > 0 && {
        label: t("menu.openWith"),
        submenu: openers.map((opener, index) => ({
          label: index === 0 ? t("menu.openWithDefault", { name: opener.label }) : opener.label,
          onSelect: () => { void openFileWith(path, opener.id); },
        })),
      },
      !isDirectory && openers.length > 0 && { type: "separator" as const },
      isDirectory && { label: t("menu.openInNewExplorer"), onSelect: () => { openExplorerBlock(path); } },
      ...openHosts().map((peer) => ({ label: t("hosts.copyTo", { name: peer.name }), onSelect: () => { void copyToHost({ host: "", path }, peer.target, ""); } })),
      isDirectory && { type: "separator" as const },
      { label: t("menu.newFile"), onSelect: () => startCreating(false, here) },
      { label: t("menu.newFolder"), onSelect: () => startCreating(true, here) },
      { type: "separator" },
      { label: t("menu.rename"), disabled: targets.length !== 1, onSelect: () => startRenaming(path) },
      { label: t("menu.cut"), onSelect: () => cutExplorerSelection(targets) },
      { label: t("menu.paste"), disabled: !cutPaths().length, onSelect: () => { void pasteCutEntries(here); } },
      { type: "separator" },
      mentionMenu(targets),
      { type: "separator" },
      { label: t("menu.copyPath"), onSelect: () => copyExplorerPaths(true, targets) },
      { label: t("menu.copyRelativePath"), onSelect: () => copyExplorerPaths(false, targets) },
      { type: "separator" },
      { label: targets.length > 1 ? t("menu.deleteItems", { count: targets.length }) : t("menu.delete"), onSelect: () => { void deleteExplorerSelection(targets); } },
    ], at).catch(reportError);
  }

  const activeText = () => editor.active()?.value ?? "";
  const indentationLabel = computed(() => {
    const found = detectIndentation(activeText());
    return !found ? "" : found.kind === "tabs" ? t("status.tabs") : t("status.spaces", { count: found.size });
  });
  /** Where the caret is, and how much is selected. */
  const cursorLabel = () => {
    const cursor = editorStatus().cursor;
    if (!cursor) return "";
    const at = t("status.cursor", { line: cursor.line, column: cursor.column });
    const selections = editor.selections(editor.selected() ?? "") ?? [];
    if (selections.length > 1) return `${selections.length} cursors`;
    const only = selections[0];
    if (!only || (only.anchor.line === only.head.line && only.anchor.column === only.head.column)) return at;
    return `${at} (${selectedLength(activeText(), only.anchor, only.head)} selected)`;
  };
  function goToTypedLine() {
    const [line, column] = goToLineText().split(/[:,]/).map((part) => Number.parseInt(part, 10));
    goToLineOpen.set(false);
    goToLineText.set("");
    const path = editor.selected();
    if (!path || !line || line < 1) return;
    editor.refs.get(path)?.goToLine(line - 1);
    if (column && column > 1) editor.refs.get(path)?.revealPosition({ line: line - 1, column: column - 1 }, true);
    editor.refs.get(path)?.focus();
  }
  function runCommandById(id: string) {
    void commandHandlers[id]?.();
  }
  function openSyncMenu() {
    void Menu.popup([
      { label: t("sc.pull"), onSelect: () => { void pullRepo(); } },
      { label: t("sc.push"), onSelect: () => { void pushRepo(); } },
      { type: "separator" },
      { label: t("sc.showHistory"), onSelect: () => runCommandById("git-history") },
    ]).catch(reportError);
  }
  function openEncodingMenu() {
    const names: [string, string][] = [["UTF-8", "utf8"], ["UTF-16 LE", "utf16le"], ["UTF-16 BE", "utf16be"], ["Latin-1", "latin1"]];
    void Menu.popup([
      { label: t("status.reopenWith"), submenu: names.map(([label, id]) => ({ label, onSelect: () => runCommandById(`editor-reload-${id}`) })) },
      { label: t("status.saveWith"), submenu: names.map(([label, id]) => ({ label, onSelect: () => runCommandById(`editor-save-${id}`) })) },
    ]).catch(reportError);
  }
  function openEolMenu() {
    const eol = editor.active()?.eol;
    void Menu.popup((["lf", "crlf", "cr"] as const).map((id) => ({
      label: id.toUpperCase(), checked: eol === id, onSelect: () => runCommandById(`editor-eol-${id}`),
    }))).catch(reportError);
  }

  function openTrustMenu() {
    const trust = workspaceTrust();
    if (!trust) return;
    const detected = trust.environment !== "none" ? t("trust.detected", { environment: trust.environment }) : "";
    const choose = (choice: "trusted" | "restricted" | "blocked") => { void setWorkspaceTrust(choice).catch(reportError); };
    void Menu.popup([
      { label: t(trust.choice === "blocked" ? "trust.terminalsOff" : "trust.toolsOff") + detected, disabled: true },
      { type: "separator" },
      { label: t("trust.trust"), onSelect: () => choose("trusted") },
      { label: t("trust.restrict"), checked: trust.choice === "restricted", onSelect: () => choose("restricted") },
      { label: t("trust.block"), checked: trust.choice === "blocked", onSelect: () => choose("blocked") },
    ]).catch(reportError);
  }

  function copyExplorerPaths(absolute: boolean, paths: string[] = explorerSelection()) {
    const root = workspace()?.root;
    if (!root || !paths.length) return;
    void Clipboard.writeText(paths.map((path) => absolute ? `${root.replace(/\/$/, "")}/${path}` : path).join("\n")).catch(reportError);
  }

  effect(() => {
    const active = sidebar() === "explorer" && !editorFocused() && !terminalFocused();
    if (!active) return;
    const disposers: Array<() => void> = [];
    disposers.push(keymap.bind({
      "shift+down": () => extendExplorerSelection(1),
      "shift+up": () => extendExplorerSelection(-1),
      "down": () => moveExplorerCursor(1),
      "up": () => moveExplorerCursor(-1),
      "right": () => stepExplorerTree(true),
      "left": () => stepExplorerTree(false),
      "enter": () => {
        const path = explorerSelection()[0] || selectionAnchor;
        if (!path) return;
        const entry = treeRows().find((row) => row.path === path)?.entry;
        if (!entry || entry.kind === "other") return;
        if (entry.kind === "directory") void run(() => toggleFolder(path));
        else void openFile(path);
      },
    }, { when: "notEditing", overFocused: true }));
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  effect(() => {
    if (!cutPaths().length || terminalCapture()) return;
    return keymap.bind("escape", () => cutPaths.set([]), { when: "always", overFocused: true });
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

  function outlineHeadings() {
    if (!markdownContents()) return [];
    const path = editor.selected();
    if (!path || !isMarkdownFile(path)) return [];
    const file = editor.files().find((entry) => entry.path === path);
    return file ? markdownHeadings(file.value) : [];
  }

  function jumpMarkdownHeading(line: number) {
    const path = editor.selected();
    if (!path) return;
    const source = previewTarget(path);
    if (source) {
      void editor.open(source).then(() => editor.refs.get(source)?.goToLine(Math.max(0, line - 1))).catch(reportError);
      return;
    }
    editor.refs.get(path)?.goToLine(Math.max(0, line - 1));
  }

  /** Opens `path` with the opener `openerId` names, as "Open With…" does. */
  function openFileWith(path: string, openerId: string) {
    return run(async () => {
      await editor.open(path, undefined, true, false, openerId);
      dashboardPinned.set(false);
    });
  }

  function openFile(path: string, location?: FileLocation, preview = false) {
    return run(async () => {
      await editor.open(path, location, true, preview);
      dashboardPinned.set(false);
    });
  }

  async function openTourStep(step: { file?: string; line?: number }) {
    if (!step.file) return;
    try {
      await editor.open(step.file, step.line ? { path: step.file, line: step.line } : undefined);
      dashboardPinned.set(false);
    } catch {
      // A missing file still shows the step description.
    }
  }

  async function readWorkspaceCommandList(): Promise<WorkspaceCommand[]> {
    try {
      return parseWorkspaceCommands(await WorkspaceHost.read(".outpost/commands.json"));
    } catch {
      return [];
    }
  }

  async function readCodeTourList(): Promise<CodeTour[]> {
    const tours: CodeTour[] = [];
    for (const dir of [".tours", ".outpost/tours"]) {
      let listed: Entry[];
      try {
        listed = JSON.parse(await WorkspaceHost.list(dir));
      } catch {
        continue;
      }
      const names = listed
        .filter((entry) => entry.kind === "file" && entry.name.endsWith(".json") && !entry.name.includes("/") && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .sort();
      for (const name of names) {
        const path = `${dir}/${name}`;
        try {
          const tour = parseCodeTour(await WorkspaceHost.read(path), path);
          if (tour) tours.push(tour);
        } catch {
          // Skip a tour file the daemon cannot read.
        }
      }
    }
    return tours;
  }

  let scriptsRoot = "";
  effect(() => {
    const root = workspace()?.root ?? "";
    const connected = connectionState() === "connected";
    scriptsReload();
    if (!root || !connected) return;
    if (scriptsRoot !== root) {
      scriptsRoot = root;
      workspaceCommands.set([]);
      codeTours.set([]);
    }
    let cancelled = false;
    void (async () => {
      const [commands, tours] = await Promise.all([readWorkspaceCommandList(), readCodeTourList()]);
      if (cancelled || disposed || workspace()?.root !== root) return;
      workspaceCommands.set(commands);
      codeTours.set(tours);
      const active = activeTour();
      if (!active) return;
      const tour = tours.find((item) => item.id === active.id);
      if (!tour) {
        activeTour.set(null);
        return;
      }
      if (active.step >= tour.steps.length) {
        activeTour.set({ id: active.id, step: Math.max(0, tour.steps.length - 1) });
      }
    })();
    return () => { cancelled = true; };
  });

  let packagesRoot = "";
  effect(() => {
    const root = workspace()?.root ?? "";
    const connected = connectionState() === "connected";
    // Workspace packages show only once the workspace is trusted, so a new
    // trust choice lists them again.
    void workspaceTrust()?.choice;
    if (!root || !connected) return;
    if (packagesRoot !== root) {
      packagesRoot = root;
      packages.set([]);
    }
    let cancelled = false;
    void (async () => {
      try {
        const next = await listPackages();
        if (cancelled || disposed || workspace()?.root !== root) return;
        packages.set(next);
      } catch (failure) {
        if (!cancelled && !disposed) reportError(failure);
      }
    })();
    return () => { cancelled = true; };
  });

  effect(() => {
    const active = activeTour();
    const tours = codeTours();
    const root = workspace()?.root ?? "";
    if (!active) {
      shownTourStep = "";
      return;
    }
    const tour = tours.find((item) => item.id === active.id);
    const step = tour?.steps[active.step];
    if (!root || !step?.file) return;
    const marker = `${root}|${active.id}|${active.step}|${step.file}|${step.line ?? ""}`;
    if (marker === shownTourStep) return;
    shownTourStep = marker;
    void openTourStep(step);
  });

  function startTour(id: string) {
    const tour = codeTours().find((item) => item.id === id);
    if (!tour?.steps.length) return;
    shownTourStep = "";
    activeTour.set({ id, step: 0 });
    switchSidebar("tours");
  }

  function moveTour(delta: number) {
    const active = activeTour();
    const tour = codeTours().find((item) => item.id === active?.id);
    if (!active || !tour) return;
    const step = Math.max(0, Math.min(tour.steps.length - 1, active.step + delta));
    if (step !== active.step) activeTour.set({ id: active.id, step });
  }

  async function reloadPackages() {
    packagesBusy.set(true);
    try {
      packages.set(await listPackages());
    } catch (failure) {
      reportError(failure);
    } finally {
      if (!disposed) packagesBusy.set(false);
    }
  }

  async function setPackageEnabled(id: string, enabled: boolean) {
    packagesBusy.set(true);
    try {
      packages.set(await savePackageEnabled(id, enabled));
    } catch (failure) {
      reportError(failure);
    } finally {
      if (!disposed) packagesBusy.set(false);
    }
  }

  function clearCenterOverlays() {
  }

  function revealEditorSurface() {
    clearCenterOverlays();
    dashboardPinned.set(false);
  }

  /**
   * Calls a package method from the palette or its key: on the kind's
   * running block, or a new one (shown in the dock when it is a view).
   * Text it returns opens in a buffer.
   */
  async function runPackageCommand(command: PackageCommand) {
    let id = (await daemonBlocks()).find((item) => item.kind === command.kind)?.id;
    if (!id) {
      id = await newBlock(command.kind);
      if (command.show === "view" && !command.sidebar) {
        editor.openBlock(blockId("pkg", id), { title: command.kindTitle, icon: "package" });
      }
    }
    const value = await callBlock(id, command.method);
    const text = methodResultText(value);
    if (text !== null) {
      revealEditorSurface();
      editor.showVirtual(command.label, text);
      return;
    }
    serverNotice.set(t("message.packageMethodDone", { label: command.label }));
  }

  async function runWorkspaceCommand(item: WorkspaceCommand) {
    if (workspaceTrust()?.choice !== "trusted") {
      throw new Error("Trust the workspace to run commands");
    }
    const runLine = terminalActions?.runLine;
    if (!runLine) throw new Error("Terminal is unavailable");
    panelHidden.set(false);
    await runLine(workspaceCommandInput(item));
  }

  function openDiff(path: string) {
    const entry = gitStatus()?.entries.find((item) => item.path === path);
    return runGit(() => showDiff(diffSpecFromEntry(path, entry)));
  }

  async function switchDiffMode(mode: DiffComparisonMode) {
    const item = activeDiffItem();
    if (!item || item.spec.mode === "commit" || item.spec.mode === mode) return;
    await showDiff({ ...item.spec, mode }, item.id);
  }

  async function toggleDiffEditable() {
    const item = activeDiffItem();
    if (!item) return;
    if (item.editable && item.layout === "split") {
      updateDiffTab(item.id, { editable: false });
      return;
    }
    if (!editor.files().some((file) => file.path === item.spec.path)) {
      // The working copy opens as a tab behind the diff, which stays in front.
      await editor.open(item.spec.path);
      editor.select(blockId("diff", item.id));
    }
    const file = editor.files().find((entry) => entry.path === item.spec.path);
    // Editing happens in the side by side layout.
    updateDiffTab(item.id, { layout: "split", editable: true, draft: file?.value ?? item.diff.new_text });
  }

  function changeDiffText(next: string) {
    const item = activeDiffItem();
    if (!item || item.draft === next) return;
    updateDiffTab(item.id, { draft: next });
    if (editor.files().some((file) => file.path === item.spec.path)) editor.edit(item.spec.path, next);
  }

  async function saveDiffWorkingCopy() {
    const item = activeDiffItem();
    if (!item) return;
    const text = item.draft ?? editor.files().find((file) => file.path === item.spec.path)?.value ?? item.diff.new_text;
    if (!editor.files().some((file) => file.path === item.spec.path)) {
      await editor.open(item.spec.path);
      editor.select(blockId("diff", item.id));
    }
    editor.edit(item.spec.path, text);
    await editor.save(item.spec.path);
    const diff = await fetchDiff(item.spec);
    updateDiffTab(item.id, { diff, draft: null });
    if (gitStatus() !== null || sidebar() === "git") await loadGitStatus();
  }

  async function applyDiffHunk(action: "stage" | "unstage" | "revert", patch: string) {
    const item = activeDiffItem();
    if (!item) return;
    await WorkspaceHost.gitApplyHunk(item.spec.path, patch, action);
    if (editor.files().some((file) => file.path === item.spec.path)) await editor.syncExternal([item.spec.path]);
    await loadGitStatus();
  }

  function closeActiveDiff() {
    const id = activeDiffId();
    if (!id) return;
    const tabs = diffTabs().filter((tab) => tab.id !== id);
    diffTabs.set(tabs);
    activeDiffId.set(tabs.length ? tabs[tabs.length - 1].id : null);
  }

  function diffWorkingText() {
    const item = activeDiffItem();
    if (!item) return null;
    if (item.draft !== null) return item.draft;
    return editor.files().find((file) => file.path === item.spec.path)?.value ?? null;
  }

  function diffWorkingDirty() {
    const item = activeDiffItem();
    if (!item) return false;
    if (item.draft !== null && item.draft !== item.diff.new_text) return true;
    const file = editor.files().find((entry) => entry.path === item.spec.path);
    return Boolean(file && (file.dirty || file.value !== file.text));
  }

  function openHistoryFile(file: GitCommitFile) {
    const sha = historySelected();
    if (!sha) return;
    return runGit(() => showDiff({
      path: file.path,
      mode: "commit",
      rev: sha,
      contextPath: file.original_path ?? null,
    }));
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
      title: t("dialog.revertPath", { path: entry.path }),
      description: hasStaged ? t("dialog.revertStaged") : t("dialog.revertWorking"),
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "confirm", label: t("dialog.revert"), role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    await runGit(async () => {
      await WorkspaceHost.gitRevert(entry.path);
      const syncPaths = entry.original_path ? [entry.path, entry.original_path] : [entry.path];
      await editor.syncExternal(syncPaths);
      await refreshExplorer();
      await loadGitStatus();
    });
  }

  async function removeUntrackedEntry(entry: GitEntry) {
    const result = await AlertDialog.show({
      title: t("dialog.deletePath", { path: entry.path }),
      description: t("dialog.deleteUntracked"),
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "confirm", label: t("dialog.delete"), role: "destructive" },
      ],
    });
    if (result.action !== "confirm") return;
    await runGit(async () => {
      await WorkspaceHost.gitRemoveUntracked(entry.path);
      await editor.syncExternal([entry.path]);
      await refreshExplorer();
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
      await refreshExplorer();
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
        openSearchSidebar(false);
        break;
      case "replaceInFiles":
        openSearchSidebar(true);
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
        toggleMarkdownPreview();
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
        panelHidden.set(false);
        void terminalActions?.spawn();
        break;
      case "splitTerminal":
        panelHidden.set(false);
        void terminalActions?.splitRight();
        break;
      case "splitTerminalDown":
        panelHidden.set(false);
        void terminalActions?.splitDown();
        break;
      case "refreshExplorer":
        if (workspace()) void run(() => refreshExplorer());
        break;
      case "gitRefresh":
        if (workspace()) void runGit(() => loadGitStatus());
        break;
      case "workspaceNext":
        stepWorkspace(1);
        break;
      case "workspacePrevious":
        stepWorkspace(-1);
        break;
      case "signatureHelp":
        void editorToolActions?.showSignatureHelp();
        break;
      case "rename":
        void editorToolActions?.renameSymbol();
        break;
      case "references":
        void editorToolActions?.findReferences();
        break;
      case "implementation":
        void editorToolActions?.findImplementations();
        break;
      case "documentSymbols":
        showPalette("documentSymbols");
        break;
      case "workspaceSymbols":
        showPalette("workspaceSymbols");
        break;
      case "navigateBack":
        void run(async () => {
          await editor.goBack();
        });
        break;
      case "navigateForward":
        void run(async () => {
          await editor.goForward();
        });
        break;
      case "find":
        void editor.openFind("find");
        break;
      case "replace":
        void editor.openFind("replace");
        break;
      case "queryReplace":
        void editor.openFind("queryReplace");
        break;
      case "findNext":
        editor.findNext();
        break;
      case "findPrevious":
        editor.findPrevious();
        break;
    }
  }

  function refreshDevcontainerLink(host: string | null) {
    const id = containerIdFromHost(host);
    devcontainerLink.set(id ? readDevcontainerLink(cachedClientState, id) : null);
  }

  function wait(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function revealDevcontainerLog(focus: boolean) {
    const path = `${VIRTUAL_BUFFER_PREFIX}${DEVCONTAINER_LOG_TITLE}`;
    const open = editor.files().some((file) => file.path === path);
    if (!focus && !open) return;
    if (focus) {
      dashboardPinned.set(false);
    }
    editor.showVirtual(DEVCONTAINER_LOG_TITLE, devcontainerLogDocument(devcontainerLog), focus);
  }

  function failDevcontainer(action: DevcontainerLifecycle, root: string, reopen: boolean, message: string) {
    devcontainerLog = { ...devcontainerLog, error: message, done: true };
    devcontainerFailure.set({ action, root, reopen, message });
    error.set(message);
    revealDevcontainerLog(false);
  }

  function showDevcontainerLog() {
    revealDevcontainerLog(true);
  }

  async function rememberDevcontainerHost(containerId: string, hostRoot: string, name: string) {
    await stateSaveChain.catch(() => {});
    cachedClientState = writeDevcontainerLink(cachedClientState, containerId, hostRoot, name);
    try {
      cachedClientState = await WorkspaceHost.clientStateUpdate(cachedClientState);
    } catch {
      // Keep the in-memory link when the state file cannot be written.
    }
    devcontainerLink.set({ hostRoot, name });
  }

  async function runDevcontainerJob(action: DevcontainerLifecycle, root: string, reopen: boolean) {
    if (devcontainerJobRunning) {
      error.set(t("error.devcontainerBusy"));
      return;
    }
    if (typeof WorkspaceHost.devcontainerStart !== "function" || typeof WorkspaceHost.devcontainerPoll !== "function") {
      failDevcontainer(action, root, reopen, "Dev container support is unavailable");
      return;
    }
    devcontainerJobRunning = true;
    const epoch = ++devcontainerJobEpoch;
    devcontainerFailure.set(null);
    error.set("");
    devcontainerLog = emptyDevcontainerLog();
    revealDevcontainerLog(true);
    try {
      const started = parseDevcontainerJob(await WorkspaceHost.devcontainerStart(root, action));
      while (!disposed && epoch === devcontainerJobEpoch) {
        const poll = parseDevcontainerPoll(await WorkspaceHost.devcontainerPoll(started.jobId, devcontainerLogOffset(devcontainerLog)));
        devcontainerLog = mergeDevcontainerLog(devcontainerLog, poll);
        if (poll.lines.length || poll.done) revealDevcontainerLog(false);
        if (!devcontainerLog.done) {
          await wait(200);
          continue;
        }
        if (devcontainerLog.error) {
          failDevcontainer(action, root, reopen, devcontainerLog.error);
          return;
        }
        if (!reopen) return;
        const target = containerWorkspaceTarget(devcontainerLog.containerId, devcontainerLog.workspaceFolder);
        const name = devcontainerDetection()?.name || devcontainerLink()?.name || root.split("/").filter(Boolean).pop() || "Dev Container";
        await rememberDevcontainerHost(devcontainerLog.containerId, root, name);
        const before = workspace() ? workspaceTargetString(workspace()!.root, workspace()!.host) : "";
        await switchWorkspace({ name, target });
        if (disposed || epoch !== devcontainerJobEpoch) return;
        const after = workspace() ? workspaceTargetString(workspace()!.root, workspace()!.host) : "";
        if (error() || normalizeTargetString(after) === normalizeTargetString(before)) {
          failDevcontainer(action, root, true, error() || "Could not open the dev container workspace");
        }
        return;
      }
    } catch (failure) {
      if (disposed || epoch !== devcontainerJobEpoch) return;
      const message = failure instanceof Error ? failure.message : String(failure);
      failDevcontainer(action, root, reopen, message);
    } finally {
      if (epoch === devcontainerJobEpoch) devcontainerJobRunning = false;
    }
  }

  function retryDevcontainer() {
    const failure = devcontainerFailure();
    if (!failure || devcontainerJobRunning) return;
    void runDevcontainerJob(failure.action, failure.root, failure.reopen);
  }

  async function runDevcontainerCommand(action: DevcontainerCommandAction) {
    if (action === "log") {
      showDevcontainerLog();
      return;
    }
    if (action === "local") {
      const id = containerIdFromHost(workspace()?.host);
      const link = devcontainerLink() ?? readDevcontainerLink(cachedClientState, id);
      try {
        const target = localWorkspaceTarget(link?.hostRoot ?? "");
        const name = target.split("/").filter(Boolean).pop() || "local";
        await switchWorkspace({ name, target });
      } catch (failure) {
        reportError(failure);
      }
      return;
    }
    const lifecycle = devcontainerLifecycle(action);
    if (!lifecycle) return;
    const current = workspace();
    const kind = devcontainerWorkspaceKind(current?.host, current !== null);
    const saved = devcontainerLink()?.hostRoot ?? readDevcontainerLink(cachedClientState, containerIdFromHost(current?.host))?.hostRoot ?? null;
    let root: string;
    try {
      root = devcontainerOperationRoot(kind, current?.root ?? "", saved);
    } catch (failure) {
      reportError(failure);
      return;
    }
    await runDevcontainerJob(lifecycle, root, devcontainerOpensContainer(lifecycle, kind));
  }

  effect(() => {
    const current = workspace();
    const connected = connectionState() === "connected";
    workspaceGeneration();
    if (!current || !connected) {
      devcontainerDetection.set(null);
      return;
    }
    const kind = devcontainerWorkspaceKind(current.host, true);
    if (kind === "container") {
      devcontainerDetection.set(null);
      refreshDevcontainerLink(current.host);
      return;
    }
    devcontainerLink.set(null);
    if (kind !== "local" || typeof WorkspaceHost.devcontainerDetect !== "function") {
      devcontainerDetection.set(null);
      return;
    }
    const root = current.root;
    let cancelled = false;
    void (async () => {
      try {
        const detected = parseDevcontainerDetection(await WorkspaceHost.devcontainerDetect(root));
        if (cancelled || disposed || workspace()?.root !== root) return;
        devcontainerDetection.set(detected.found ? detected : null);
      } catch (failure) {
        if (cancelled || disposed || workspace()?.root !== root) return;
        devcontainerDetection.set(null);
        reportError(failure);
      }
    })();
    return () => { cancelled = true; };
  });

  const shortcut = (action: KeyAction) =>
    shortcutForAction(effective().keybindings, action, focusContext());

  function themeCommands(): Command[] {
    let files: ReturnType<typeof readThemeSources> = [];
    try {
      files = readThemeSources(WorkspaceHost.themeFiles());
    } catch {
      files = [];
    }
    return listThemes(files, lightColors).map((entry) => ({
      id: `theme-${entry.key.replace(/[^A-Za-z0-9._-]+/g, "-")}`,
      label: entry.name,
      detail: entry.error ?? (entry.file ?? "Built-in"),
      icon: "sparkles" as const,
      disabled: entry.error !== null,
      run: () => selectTheme(entry.name),
    }));
  }

  async function selectTheme(name: string) {
    const loaded: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfig());
    const document = tryParseJsonObject(loaded.json);
    document.theme = name;
    const saved: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfigUpdate(JSON.stringify(document)));
    clientConfig.set(saved);
    error.set("");
    serverNotice.set(t("message.restartTheme"));
  }

  const displayLanguageChoices = [
    ["auto", "language.auto"],
    ["en", "language.en"],
    ["de", "language.de"],
    ["fa", "language.fa"],
  ] as const;

  function displayLanguageCommands(): Command[] {
    return displayLanguageChoices.map(([id, key]) => ({
      id: `display-language-${id}`,
      label: t(key),
      icon: "map" as const,
      run: () => selectDisplayLanguage(id),
    }));
  }

  async function selectDisplayLanguage(locale: string) {
    const loaded: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfig());
    const document = tryParseJsonObject(loaded.json);
    document.locale = locale;
    const saved: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfigUpdate(JSON.stringify(document)));
    clientConfig.set(saved);
    error.set("");
    serverNotice.set(t("message.restartLanguage"));
  }

  function languageModeCommands(): Command[] {
    const path = editor.selected();
    const trusted = workspaceTrust()?.choice === "trusted";
    void trusted;
    return languageChoices(packageLanguages(packages())).map((choice) => ({
      id: `language-mode-${choice.id}`,
      label: choice.label,
      detail: choice.detail,
      icon: "code" as const,
      disabled: !path,
      run: () => {
        if (!path) return;
        languageModes.set({ ...languageModes(), [path]: choice.id });
      },
    }));
  }

  const commandHandlers: Record<string, CommandHandler> = {
    "quick-open": () => showPalette("files"),
    "search": () => showPalette("search"),
    "workspace-search": () => openSearchSidebar(false),
    "workspace-replace": () => openSearchSidebar(true),
    "editor-find": () => editor.openFind("find"),
    "editor-replace": () => editor.openFind("replace"),
    "editor-query-replace": () => editor.openFind("queryReplace"),
    "settings": () => openSettings("local"),
    "server-status": checkServerStatus,
    "server-stop": stopServer,
    "server-restart": restartServer,
    "daemon-reload": reloadDaemonConfig,
    "save": () => editor.save(),
    "save-all": editor.saveAll,
    "new-untitled": () => editor.newUntitled(),
    "format": () => editor.format(),
    "organize-imports": async () => {
        organizeImportsStatus.set("");
        const message = await editorToolActions?.organizeImports();
        if (message) organizeImportsStatus.set(message);
      },
    "editor-bookmark": () => editor.toggleBookmarkAtCaret(),
    "editor-bookmark-next": () => editor.jumpBookmark(1),
    "editor-bookmark-previous": () => editor.jumpBookmark(-1),
    "editor-macro-start": () => editor.startMacro(),
    "editor-macro-stop": () => editor.stopMacro(),
    "editor-macro-play": () => editor.playMacro(),
    "editor-toggle-whitespace": () => editor.toggleWhitespace(),
    "editor-toggle-guides": () => editor.toggleIndentGuides(),
    "editor-toggle-active-line": () => editor.toggleActiveLine(),
    "editor-toggle-ruler": () => editor.toggleRuler(),
    "editor-toggle-readonly": () => editor.toggleViewReadOnly(),
    "editor-reload-utf8": () => { void editor.reloadAs("utf-8").catch(reportError); },
    "editor-reload-utf16le": () => { void editor.reloadAs("utf-16le").catch(reportError); },
    "editor-reload-utf16be": () => { void editor.reloadAs("utf-16be").catch(reportError); },
    "editor-reload-latin1": () => { void editor.reloadAs("latin1").catch(reportError); },
    "editor-save-utf8": () => { void editor.saveWithFormat("utf-8", false, null).catch(reportError); },
    "editor-save-utf8-bom": () => { void editor.saveWithFormat("utf-8", true, null).catch(reportError); },
    "editor-save-utf16le": () => { void editor.saveWithFormat("utf-16le", true, null).catch(reportError); },
    "editor-save-utf16be": () => { void editor.saveWithFormat("utf-16be", true, null).catch(reportError); },
    "editor-save-latin1": () => { void editor.saveWithFormat("latin1", false, null).catch(reportError); },
    "editor-eol-lf": () => { void editor.saveWithFormat(null, null, "lf").catch(reportError); },
    "editor-eol-crlf": () => { void editor.saveWithFormat(null, null, "crlf").catch(reportError); },
    "editor-eol-cr": () => { void editor.saveWithFormat(null, null, "cr").catch(reportError); },
    "rename": () => editorToolActions?.renameSymbol(),
    "code-actions": () => editorToolActions?.showCodeActions(),
    "signature-help": () => editorToolActions?.showSignatureHelp(),
    "references": () => editorToolActions?.findReferences(),
    "definition": () => editorToolActions?.goToDefinition(),
    "implementation": () => editorToolActions?.findImplementations(),
    "document-symbols": () => showPalette("documentSymbols"),
    "workspace-symbols": () => showPalette("workspaceSymbols"),
    "navigate-back": () => {
        return editor.goBack();
      },
    "navigate-forward": () => {
        return editor.goForward();
      },
    "problems": () => editorToolActions?.toggleProblems(),
    "lsp-servers": () => editorToolActions?.toggleServers(),
    "lsp-restart": () => editorToolActions?.restartLanguageServers(),
    "wrap": editor.toggleWrap,
    "markdown-preview": () => toggleMarkdownPreview(),
    "markdown-split": () => {
      const path = editor.selected();
      if (path && isMarkdownFile(path)) void openMarkdownPreview(path, true).catch(reportError);
    },
    "markdown-contents": () => { markdownContents.set(!markdownContents()); switchSidebar("explorer"); },
    "zoom-content-in": () => { void bumpZoom("contentZoom", 10).catch(reportError); },
    "zoom-content-out": () => { void bumpZoom("contentZoom", -10).catch(reportError); },
    "zoom-ui-in": () => { void bumpZoom("uiZoom", 10).catch(reportError); },
    "zoom-ui-out": () => { void bumpZoom("uiZoom", -10).catch(reportError); },
    "zoom-reset": () => { void bumpZoom("contentZoom", 100 - effective().contentZoom).then(() => bumpZoom("uiZoom", 100 - effective().uiZoom)).catch(reportError); },
    "select-theme": () => { palette.set("themes"); },
    "select-display-language": () => { palette.set("displayLanguages"); },
    "change-language-mode": () => { palette.set("languages"); },
    "pin-tab": () => editor.togglePin(),
    "editor-split-right": () => editor.split("right"),
    "editor-split-down": () => editor.split("bottom"),
    "close-other-tabs": () => editor.closeBulk("others"),
    "close-tabs-right": () => editor.closeBulk("right"),
    "close-saved-tabs": () => editor.closeBulk("saved"),
    "close-all-tabs": () => editor.closeBulk("all"),
    "packages": () => openSettings("local", "packages"),
    "terminal": () => { panelHidden.set(false); return terminalActions?.spawn(); },
    "terminal-split-right": () => { panelHidden.set(false); return terminalActions?.splitRight(); },
    "terminal-split-down": () => { panelHidden.set(false); return terminalActions?.splitDown(); },
    "terminal-find": () => { panelHidden.set(false); return terminalActions?.findScrollback(); },
    "terminal-capture": () => terminalActions?.toggleCapture(),
    "terminal-send": () => terminalActions?.sendSelection(),
    "terminal-follow": () => terminalActions?.toggleFollow(),
    "terminal-restart": () => terminalActions?.restartFocused(),
    "refresh": () => run(() => refreshExplorer()),
    "explorer-cut": cutExplorerSelection,
    "explorer-paste": () => { void pasteCutEntries(); },
    "open-host": () => chooseHostToOpen(),
    "new-explorer": () => { const path = editor.lastFile(); openExplorerBlock(folder(), path ? viewerTarget(path) : undefined); },
    "reveal-active-file": () => { void revealActiveFile(); },
    "open-with": () => openActiveWithMenu(),
    "filter-explorer": () => { switchSidebar("explorer"); explorerFilterOpen.set(true); setTimeout(() => explorerFilterInput?.focus(), 0); },
    "explorer": () => switchSidebar("explorer"),
    "source-control": () => switchSidebar("git"),
    "agents": () => switchSidebar("agents"),
    "tours-open": () => switchSidebar("tours"),
    "dashboard-open": () => openDashboard(),
    "ask-agent": () => askOpen.set(true),
    "insert-answer": () => insertAgentAnswer(),
    "git-refresh": () => runGit(() => loadGitStatus()),
    "git-new-worktree": openWorktreeForm,
    "workspace-next": () => stepWorkspace(1),
    "workspace-previous": () => stepWorkspace(-1),
    "git-pull": pullRepo,
    "git-push": pushRepo,
    "git-history": () => openHistory(null),
    "git-file-history": () => openHistory(activeDiffItem()?.spec.path ?? editor.selected()),
  };

  const commands = (): Command[] => palette() === "themes" ? themeCommands() : palette() === "languages" ? languageModeCommands() : palette() === "displayLanguages" ? displayLanguageCommands() : buildCommands({
    shortcut,
    handlers: commandHandlers,
    detail: { "change-language-mode": editor.selected() ? "Editor" : "Open a file first" },
    disabled: { "change-language-mode": !editor.selected(), "open-with": !editor.selected() },
    slots: {
      devcontainer: devcontainerCommandSpecs(
          devcontainerWorkspaceKind(workspace()?.host, workspace() !== null),
          devcontainerDetection()?.found === true,
        ).map((spec) => ({
          id: spec.id,
          label: spec.label,
          detail: "Dev Container",
          icon: devcontainerIcon[spec.action],
          run: () => runDevcontainerCommand(spec.action),
        })),
      editorActions: editorActions.map((action) => ({
          id: action.id,
          label: action.label,
          detail: "Editor",
          icon: "code" as const,
          run: () => editor.runCommand(action.command),
        })),
      emacs: emacsBindings.map((item) => ({
          id: "emacs-" + item.command,
          label: item.label,
          detail: "Emacs",
          icon: "code" as const,
          run: () => editor.runCommand(item.command),
        })),
      vim: vimNormalBindings.map((item) => ({
          id: "vim-" + item.command,
          label: item.label,
          detail: "Vim",
          icon: "code" as const,
          run: () => editor.runCommand(item.command),
        })),
      packages: [...packageKinds().map((item) => ({
          id: `package-block:${item.kind}`,
          label: t("blocks.open", { title: item.title }),
          detail: item.packageName,
          icon: "package" as const,
          run: () => { void openPackageKind(item.kind, item.title).catch(reportError); },
        })),
      ...packageCommands(packages(), workspaceTrust()?.choice === "trusted").map((item) => ({
          id: item.id,
          label: item.label,
          detail: item.detail,
          icon: "command" as const,
          run: () => runPackageCommand(item),
        }))],
      workspaceCommands: workspaceCommands().map((item) => {
          const trusted = workspaceTrust()?.choice === "trusted";
          return {
            id: workspaceCommandActionId(item.id),
            label: t("command.runWorkspace", { title: item.title }),
            english: `Run: ${item.title}`,
            detail: trusted ? "Workspace command" : "Trust the workspace to run commands",
            icon: "terminal" as const,
            disabled: !trusted,
            run: () => runWorkspaceCommand(item),
          };
        }),
    },
  });

  /** A web link a terminal asked to open (`outpost open https://…`, `$BROWSER`), waiting for a choice. */
  const urlOffer = signal<{ url: string; answer: (result: string) => void } | null>(null);

  // What agent sessions did to the workspace's files lately (protocol 49):
  // marks in the explorer that fade over 15 minutes, and a badge on folders
  // where a busy session works.
  const touches = signal<AgentTouches>({ now_ms: 0, touches: [], sessions: [] });
  const touchesReadAt = signal(0);
  const touchClock = signal(Date.now());
  // The session list loads only while the Agents view is open, so the touch
  // list brings the status of the sessions it names.
  const touchSessions = () => mergeTouchSessions(
    Object.values(structuredAgents.views()).map((view) => ({ id: view.info.id, title: view.info.title, status: view.info.status })),
    touches().sessions,
  );
  const agentMarks = (): Map<string, FileMark> => fileMarks(touches(), touchSessions(), touchClock() - touchesReadAt());
  const agentBadges = (): Map<string, FolderBadge> => folderBadges(touches(), touchSessions(), touchClock() - touchesReadAt());
  // Computed, so that the effect below runs again when this changes and not on
  // every read of the touch list, which would read it again without end.
  const agentsBusy = computed(() => touchSessions().some((session) => ["running", "starting", "resuming", "waiting_approval"].includes(session.status)));

  async function refreshTouches() {
    if (!agentTouchesAvailable() || connectionState() !== "connected" || !workspace()) return;
    try {
      const next = await agentTouches();
      batch(() => {
        touches.set(next);
        touchesReadAt.set(Date.now());
        touchClock.set(Date.now());
      });
    } catch {
      // An older daemon has no touch list; the explorer shows no marks.
    }
  }

  // Read the touches every 4 seconds while a session works, else every 30,
  // which also lets the marks fade.
  effect(() => {
    if (connectionState() !== "connected" || !workspace()) {
      touches.set({ now_ms: 0, touches: [], sessions: [] });
      return;
    }
    const busy = agentsBusy();
    void refreshTouches();
    const timer = setInterval(() => { void refreshTouches(); }, busy ? 4000 : 30_000);
    return () => clearInterval(timer);
  });

  // Agents can ask which files are selected (`outpost block call files selection`).
  effect(() => {
    // The rows picked with Ctrl or Shift, else the file the explorer highlights.
    const picked = explorerSelection().slice();
    const active = editor.selected();
    const paths = picked.length ? picked : active && !active.startsWith("block:") && !isVirtualBufferPath(active) ? [active] : [];
    if (connectionState() !== "connected" || !workspace()) return;
    const timer = setTimeout(() => { void reportSelection(paths).catch(() => {}); }, 300);
    return () => clearTimeout(timer);
  });

  /** The explorer menu's "Mention in agent": adds @paths to a session's prompt and shows it. */
  function mentionMenu(targets: string[]) {
    const views = Object.values(structuredAgents.views())
      .filter((view) => !view.info.side_of)
      .sort((left, right) => right.info.updated_ms - left.info.updated_ms)
      .map((view) => ({ id: view.info.id, label: sessionTitle(view) }));
    const sessions = [
      ...views,
      ...touches().sessions
        .filter((session) => !views.some((view) => view.id === session.id))
        .map((session) => ({ id: session.id, label: session.title || "Agent session" })),
    ].slice(0, 12);
    return {
      label: t("menu.mentionInAgent"),
      disabled: sessions.length === 0,
      submenu: sessions.map((session) => ({
        label: session.label,
        onSelect: () => {
          const id = session.id;
          structuredAgents.setDraft(id, mentionText(structuredAgents.drafts()[id] ?? "", targets));
          void showDaemonBlock(`agent:${id}`, null).catch(reportError);
        },
      })),
    };
  }

  /**
   * `outpost block new … --show` or `--beside`: shows a terminal or agent
   * session in the dock. Beside a block the dock shows, it opens in a group to
   * the right of that block's group; else in the dock's own group.
   */
  async function showDaemonBlock(id: string, beside: string | null): Promise<string> {
    const colon = id.indexOf(":");
    const kind = id.slice(0, colon);
    const key = id.slice(colon + 1);
    const besideDock = beside ? `block:${beside}` : null;
    if (besideDock && editor.openBlocks().includes(besideDock)) editor.select(besideDock);
    let dockId: string;
    if (isPackageKind(kind)) {
      const block = (await daemonBlocks()).find((item) => item.id === id);
      if (!block) return "no such block";
      dockId = blockId("pkg", id);
      editor.openBlock(dockId, { title: block.title, icon: "package" });
    } else if (kind === "terminal") {
      const sessions: PtySession[] = JSON.parse(await WorkspaceHost.ptyList());
      const session = sessions.find((item) => item.id === key);
      if (!session) return "no such terminal";
      const title = session.agent ?? (session.command.split("/").pop() || "Terminal");
      if (!terminalBlocks()[key]) moveTerminalToDock(session, title, "");
      else editor.openBlock(blockId("terminal", key), { title: terminalBlocks()[key].title, icon: "terminal" });
      dockId = blockId("terminal", key);
    } else {
      clearCenterOverlays();
      await structuredAgents.refresh();
      if (!structuredAgents.views()[key]) return "no such session";
      structuredAgents.openSession(key);
      dockId = blockId("agent", key);
    }
    if (besideDock && besideDock !== dockId && editor.openBlocks().includes(besideDock)) editor.split("right", dockId);
    else if (editor.openBlocks().includes(dockId)) editor.select(dockId);
    return "shown";
  }

  function offerUrl(url: string): Promise<string> {
    urlOffer()?.answer("dismissed");
    return new Promise((resolve) => urlOffer.set({ url, answer: resolve }));
  }

  function answerUrl(choice: "open" | "copy" | "dismiss") {
    const offer = urlOffer();
    if (!offer) return;
    urlOffer.set(null);
    if (choice === "open") {
      void openUrl(offer.url).then(
        (result) => offer.answer(result.opened ? "opened" : "no browser"),
        (failure) => { reportError(failure); offer.answer("open failed"); },
      );
    } else if (choice === "copy") {
      void Clipboard.writeText(offer.url).catch(reportError);
      offer.answer("copied");
    } else {
      offer.answer("dismissed");
    }
  }

  /** What a call on one of this window's blocks may do (blocks/windowBlocks.ts). */
  const windowBlockHost: WindowBlockHost = {
    isOpen: (dockId) => isBlockPath(dockId)
      ? editor.openBlocks().includes(dockId)
      : editor.files().some((file) => file.path === dockId),
    title: (dockId) => isBlockPath(dockId) ? editor.blockInfo(dockId)?.title ?? dockId : tabLabel(dockId),
    selected: () => editor.selected(),
    focus: (dockId) => editor.select(dockId),
    close: (dockId) => {
      if (isBlockPath(dockId)) editor.closeBlock(dockId);
      else editor.close(dockId);
      return !windowBlockHost.isOpen(dockId);
    },
    buffer: (path) => {
      const file = editor.files().find((item) => item.path === path);
      return file ? { text: file.value, dirty: file.dirty || file.value !== file.text, revision: file.revision } : null;
    },
    selections: (path) => editor.selections(path),
    goto: (path, line, column) => editor.select(path, { path, line, column }),
    save: async (path) => {
      await editor.save(path);
      const file = editor.files().find((item) => item.path === path);
      return Boolean(file && !file.dirty && file.value === file.text);
    },
    tabs: () => editor.files().flatMap((file) => {
      const id = publicIdOfDock(file.path, editor.viewerOf(file.path)?.opener ?? null);
      return id ? [{ id, title: isBlockPath(file.path) ? editor.blockInfo(file.path)?.title ?? id : tabLabel(file.path) }] : [];
    }),
    hidden: () => [...hiddenBlocks.entries()].map(([dockId, info]) => ({ id: publicIdOfDock(dockId) ?? dockId, title: info.title })),
    open: (id, place, beside) => showAnyBlock(id, place, beside),
    reveal: async (dockId, path) => {
      if (!dockId) return revealInSidebar(path);
      const tree = explorerBlocks.get(dockId);
      if (!tree) throw new Error(`${dockId} is not an explorer`);
      editor.select(dockId);
      await tree.reveal(path);
    },
    explorerSelection: (dockId) => {
      if (!dockId) return explorerSelection();
      const picked = explorerBlocks.get(dockId)?.selected();
      return picked ? [picked] : [];
    },
    swap: async (id, into) => {
      const intoDock = dockIdOfAny(into);
      if (!intoDock || !windowBlockHost.isOpen(intoDock)) throw new Error(`the dock shows no block ${into}`);
      const intoInfo = isBlockPath(intoDock) ? editor.blockInfo(intoDock) : null;
      await showAnyBlock(id, "tab", null);
      const idDock = dockIdOfAny(id)!;
      const info = isBlockPath(idDock) ? editor.blockInfo(idDock) ?? undefined : undefined;
      if (!editor.swapIn(intoDock, idDock, info)) throw new Error(`couldn't put ${id} in the place of ${into}`);
      // Out of sight, not closed: a terminal, agent or package block keeps running.
      if (intoInfo) hiddenBlocks.set(intoDock, intoInfo);
    },
  };

  /** Blocks a dock swap took out of sight, by dock id, so they can come back. */
  const hiddenBlocks = new Map<string, BlockInfo>();

  /**
   * Shows a block by its public id: a file (`editor:<path>` or a viewer's
   * id), a terminal, an agent session, a package block, or one a swap hid.
   */
  async function showAnyBlock(id: string, place: "tab" | "right" | "below", beside: string | null): Promise<string> {
    const dockId = dockIdOfAny(id);
    if (!dockId) throw new Error(`${id} isn't a block the dock can show`);
    const besideDock = beside ? dockIdOfAny(beside) : null;
    if (besideDock && windowBlockHost.isOpen(besideDock)) editor.select(besideDock);
    const hidden = hiddenBlocks.get(dockId);
    if (hidden) {
      hiddenBlocks.delete(dockId);
      editor.openBlock(dockId, hidden);
    } else if (!isBlockPath(dockId)) {
      const path = dockId.startsWith("view:") ? dockId.slice("view:".length) : dockId;
      await openFile(path);
      if (!windowBlockHost.isOpen(dockId) && !windowBlockHost.isOpen(path)) throw new Error(error() || `couldn't open ${path}`);
    } else if (windowBlockHost.isOpen(dockId)) {
      editor.select(dockId);
    } else if (previewTarget(dockId)) {
      await openMarkdownPreview(previewTarget(dockId)!);
    } else {
      const result = await showDaemonBlock(publicIdOfDock(dockId) ?? id, null);
      if (result !== "shown") throw new Error(`${id}: ${result}`);
    }
    const shown = windowBlockHost.isOpen(dockId) ? dockId : dockId.startsWith("view:") ? dockId.slice(5) : dockId;
    if (place !== "tab") editor.split(place === "below" ? "bottom" : "right", shown);
    return publicIdOfDock(shown, editor.viewerOf(shown)?.opener ?? null) ?? id;
  }

  // Tells the daemon what this window shows, so agents and `outpost block`
  // can list and call files in the editor, viewers, diffs and settings.
  // Each connection reports once, then again only when the tabs change.
  let windowBlocksSent = "";
  effect(() => {
    const connected = connectionState() === "connected";
    const root = workspace()?.root ?? null;
    void workspaceGeneration();
    if (!connected || !root) {
      windowBlocksSent = "";
      return;
    }
    const blocks = windowBlockInstances([
      ...editor.files().map((file) => ({ dockId: file.path, title: editor.blockInfo(file.path)?.title ?? tabLabel(file.path), viewerOpener: editor.viewerOf(file.path)?.opener ?? null })),
      ...editor.openBlocks().map((id) => ({ dockId: id, title: editor.blockInfo(id)?.title ?? id })),
    ]);
    const json = JSON.stringify(blocks);
    if (json === windowBlocksSent) return;
    windowBlocksSent = json;
    void reportWindowBlocks(blocks).catch(() => {
      // An older daemon, or a dropped connection that reconnects and reports again.
      windowBlocksSent = "";
    });
  });

  const clientCommands = createClientCommandRunner({
    connected: () => connectionState() === "connected",
    generation: () => workspaceGeneration(),
    root: () => workspace()?.root ?? null,
    openFile: (path, location) => openFile(path, location),
    isFileOpen: (path) => editor.files().some((file) => file.path === path),
    lastError: () => error(),
    actions: () => commands(),
    showText: (title, text) => {
      editor.showVirtual(title, text);
    },
    offerUrl,
    showBlock: showDaemonBlock,
    callBlock: (id, method, args) => windowCallResult(windowBlockHost, id, method, args),
    focusWindow: () => {
      try {
        Window.get("main")?.focus();
      } catch {
        // The desktop window API is unavailable in this host.
      }
    },
    reportError,
  });

  effect(() => {
    if (terminalCapture()) return;
    const activeBindings = resolveBindingsForContext(effective().keybindings, focusContext());
    const disposers: Array<() => void> = [];
    for (const { key, action } of activeBindings) {
      try {
        disposers.push(keymap.bind(
          key,
          () => runKeyAction(action),
          usesModifierOrFunctionKey(key) ? { when: "always", overFocused: true } : { when: "notEditing" },
        ));
      } catch (failure) {
        reportError(failure);
      }
    }
    // Package keys come last, so they never take a key outpost or the user binds.
    const taken = new Set(activeBindings.map((binding) => keystrokeId(binding.key)));
    for (const { key, command } of packageKeyBindings(packages(), workspaceTrust()?.choice === "trusted", taken, normalizeKeystroke, keystrokeId)) {
      try {
        disposers.push(keymap.bind(
          key,
          () => { void runPackageCommand(command).catch(reportError); },
          usesModifierOrFunctionKey(key) ? { when: "always", overFocused: true } : { when: "notEditing" },
        ));
      } catch (failure) {
        reportError(failure);
      }
    }
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  void loadClientConfig();
  void connect();

  const connectionLabel = () => {
    switch (connectionState()) {
      case "connected":
        return t("status.connected");
      case "connecting":
        return t("status.connecting");
      case "reconnecting": {
        const secs = Math.round((reconnectDelay() / 1000) * 10) / 10;
        return reconnectAttempt() > 0
          ? t("status.reconnectingAttempt", { attempt: reconnectAttempt(), secs })
          : t("status.reconnecting");
      }
      case "stopped":
        return t("status.serverStopped");
      case "upgrade":
        return t("status.upgradeRequired");
    }
  };

  const connectionColor = () => {
    switch (connectionState()) {
      case "connected":
        return colors.success;
      case "stopped":
        return colors.destructive;
      case "reconnecting":
      case "upgrade":
        return colors.warning;
      default:
        return colors.muted;
    }
  };

  // The centre dock's block tabs follow the state that opens them, and closing
  // a tab ends that state (src/blocks/registry.ts).
  const SETTINGS_BLOCK = blockId("settings");
  const HISTORY_BLOCK = blockId("history");
  const REPLACE_BLOCK = blockId("replace");
  const AGENT_BLOCK = blockId("agent");
  effect(() => {
    const scope = settingsOpen();
    untracked(() => scope ? editor.openBlock(SETTINGS_BLOCK, { title: t("settings.title"), icon: "settings" }) : editor.closeBlock(SETTINGS_BLOCK));
  });
  effect(() => {
    const open = historyOpen();
    const path = historyPath();
    untracked(() => open
      ? editor.openBlock(HISTORY_BLOCK, { title: path ? `History: ${path.split("/").pop()}` : "Git history", icon: "history", detail: path ?? undefined })
      : editor.closeBlock(HISTORY_BLOCK));
  });
  effect(() => {
    const preview = searchReplacePreview();
    untracked(() => preview ? editor.openBlock(REPLACE_BLOCK, { title: "Replace preview", icon: "search" }) : editor.closeBlock(REPLACE_BLOCK));
  });
  let shownDiffs = new Set<string>();
  let lastActiveDiff: string | null = null;
  effect(() => {
    const tabs = diffTabs();
    const active = activeDiffId();
    untracked(() => {
      const ids = new Set<string>();
      for (const tab of tabs) {
        const id = blockId("diff", tab.id);
        ids.add(id);
        // A diff comes forward when it becomes the active one (shown, restored or picked).
        const focus = tab.id === active && active !== lastActiveDiff;
        editor.openBlock(id, { title: diffTabLabel(tab.spec), icon: "file-diff", detail: tab.spec.path }, focus);
      }
      for (const id of shownDiffs) if (!ids.has(id)) editor.closeBlock(id);
      shownDiffs = ids;
      lastActiveDiff = active;
    });
  });
  effect(() => {
    const selected = editor.selected();
    const parsed = selected ? parseBlockId(selected) : null;
    if (parsed?.kind === "diff" && parsed.key && untracked(() => activeDiffId()) !== parsed.key) activeDiffId.set(parsed.key);
  });
  // The new-session form is one block; every session, side question and fork
  // opened from the list or a transcript gets a block of its own
  // (block:agent:<id>), so two sessions can sit side by side.
  effect(() => {
    const available = structuredAgentsAvailable() && !switchingWorkspace();
    const screen = structuredAgents.screen();
    const id = structuredAgents.selectedId();
    untracked(() => {
      if (available && screen === "new") editor.openBlock(AGENT_BLOCK, { title: t("agent.newSession"), icon: "bot" });
      else editor.closeBlock(AGENT_BLOCK);
      if (available && screen === "session" && id) {
        const view = structuredAgents.views()[id];
        editor.openBlock(blockId("agent", id), { title: view ? sessionTitle(view) : t("agent.untitled"), icon: "bot" });
      }
    });
  });
  /** Opens session `id` in its own block, in a group to the right of the dock. */
  function openAgentToSide(id: string) {
    clearCenterOverlays();
    structuredAgents.openSession(id);
    // The effect above opens the session's tab only once this handler returns
    // (nsh 0.10 and later), and split moves a tab that is already there.
    const view = structuredAgents.views()[id];
    editor.openBlock(blockId("agent", id), { title: view ? sessionTitle(view) : t("agent.untitled"), icon: "bot" });
    editor.split("right", blockId("agent", id));
  }

  // A session block's title follows the session, and closes when the session does.
  effect(() => {
    const views = structuredAgents.views();
    untracked(() => {
      for (const id of editor.openBlocks()) {
        const parsed = parseBlockId(id);
        if (parsed?.kind !== "agent" || !parsed.key) continue;
        const view = views[parsed.key];
        if (!view) editor.closeBlock(id);
        else editor.openBlock(id, { title: sessionTitle(view), icon: "bot" }, false);
      }
    });
  });
  // Choosing a session's tab selects it in the session list.
  effect(() => {
    const selected = editor.selected();
    const parsed = selected ? parseBlockId(selected) : null;
    if (parsed?.kind !== "agent" || !parsed.key) return;
    const key = parsed.key;
    untracked(() => {
      if (structuredAgents.selectedId() !== key || structuredAgents.screen() !== "session") structuredAgents.openSession(key);
    });
  });
  // Shells moved from the terminal panel into the dock, by PTY id.
  /** Shells in the dock. `startupLine` runs once when the shell starts; a
   * shell the window started for a tab, or a package's terminal block
   * (`ownsShell`), ends when its tab closes. */
  const terminalBlocks = signal<Record<string, { session: PtySession; title: string; scrollback: string; startupLine?: string; ownsShell?: boolean }>>({});
  const panelTerminals = signal<Array<{ id: string; title: string }>>([]);
  const terminalActivity = signal<Record<string, { activity: Activity; message?: string; updatedMs: number }>>({});

  function moveTerminalToDock(session: PtySession, title: string, scrollback: string, startupLine?: string, owns = startupLine !== undefined) {
    const entry: { session: PtySession; title: string; scrollback: string; startupLine?: string; ownsShell?: boolean } = { session, title, scrollback };
    if (startupLine !== undefined) entry.startupLine = startupLine;
    if (owns) entry.ownsShell = true;
    terminalBlocks.set({ ...terminalBlocks(), [session.id]: entry });
    editor.openBlock(blockId("terminal", session.id), { title, icon: "terminal" });
  }

  /** Package kinds that open as tabs (views and terminals), for the palette. */
  const packageKinds = () => {
    if (workspaceTrust()?.choice !== "trusted") return [];
    return packages().filter(usablePackage).flatMap((entry) =>
      entry.kinds
        .filter((kind) => kind.place === "dock" && kind.show !== "none")
        .map((kind) => ({ kind: `${entry.id}/${kind.kind}`, title: kind.title, packageName: entry.name })));
  };

  /**
   * Starts a block of a package kind and shows it in the dock, on `path`
   * when an opener opened it. A terminal kind's block is a terminal that
   * runs the kind's program, and closing its tab ends it.
   */
  async function openPackageKind(kind: string, title: string, path?: string) {
    // A file a block already shows comes back to that tab.
    const shown = path === undefined ? undefined : packageFileTabs.get(`${kind}\n${path}`);
    if (shown && editor.openBlocks().includes(shown)) {
      editor.select(shown);
      return;
    }
    const id = await newBlock(kind, path === undefined ? {} : { params: { path } });
    const label = path === undefined ? title : `${title}: ${path.split("/").pop() ?? path}`;
    if (id.startsWith("terminal:")) {
      const key = id.slice("terminal:".length);
      const sessions: PtySession[] = JSON.parse(await WorkspaceHost.ptyList());
      const session = sessions.find((item) => item.id === key);
      if (!session) throw new Error(`${title} didn't start`);
      moveTerminalToDock(session, label, "", undefined, true);
      if (path !== undefined) packageFileTabs.set(`${kind}\n${path}`, blockId("terminal", key));
      return;
    }
    editor.openBlock(blockId("pkg", id), { title: label, icon: "package" });
    if (path !== undefined) packageFileTabs.set(`${kind}\n${path}`, blockId("pkg", id));
  }
  /** The tab of each file a package block opened, by kind and path. */
  const packageFileTabs = new Map<string, string>();

  editor.onPackageOpen((openerId, path) => {
    const kind = packageOpenerKind(openerId);
    const found = packageOpenerKinds(packages(), workspaceTrust()?.choice === "trusted").find((item) => item.kind === kind);
    if (found) void openPackageKind(found.kind, found.title, path).catch(reportError);
  });

  /** Puts a docked shell back in the terminal panel. */
  function moveTerminalToPanel(id: string) {
    const entry = terminalBlocks()[id];
    if (!entry) return;
    const next = { ...terminalBlocks() };
    delete next[id];
    terminalBlocks.set(next);
    editor.closeBlock(blockId("terminal", id));
    panelHidden.set(false);
    terminalActions?.adopt(entry.session);
  }

  function recordActivity(id: string, activity: Activity, message?: string) {
    terminalActivity.set({ ...terminalActivity(), [id]: { activity, message, updatedMs: Date.now() } });
  }

  /** Terminals that reported an activity and every structured agent session, waiting ones first. */
  const activityItems = (): ActivityItem[] => {
    const titles = new Map<string, string>(panelTerminals().map((item) => [item.id, item.title]));
    for (const [id, entry] of Object.entries(terminalBlocks())) titles.set(id, entry.title);
    const terminals: ActivityItem[] = Object.entries(terminalActivity())
      .filter(([id]) => titles.has(id))
      .map(([id, entry]) => ({ id, kind: "terminal", title: titles.get(id)!, activity: entry.activity, message: entry.message, updatedMs: entry.updatedMs }));
    const sessions: ActivityItem[] = Object.values(structuredAgents.views())
      .filter((view) => !view.info.side_of)
      .map((view) => ({ id: view.info.id, kind: "agent", title: sessionTitle(view), activity: agentActivity(view.info.status), updatedMs: view.info.updated_ms }));
    return sortActivity([...terminals, ...sessions]);
  };

  // The Activity list is a block too, so it shows above a terminal (whose
  // surface draws over anything floating) and can sit beside your work.
  const ACTIVITY_BLOCK = blockId("activity");
  const PORTS_BLOCK = blockId("ports");
  /** Ports that programs in this workspace's terminals listen on, and their tunnels. */
  const ports = signal<ListeningPort[]>([]);
  const tunnels = signal<Map<number, number>>(new Map());

  async function refreshPorts() {
    if (!portsAvailable() || connectionState() !== "connected") return;
    try {
      const next = await listeningPorts();
      const added = newPorts(ports(), next);
      ports.set(next);
      tunnels.set(await portTunnels());
      if (added.length && !editor.blockInfo(PORTS_BLOCK)) {
        const first = added[0]!;
        serverNotice.set(t("ports.listening", { command: first.command || "A program", port: String(first.port) }));
      }
    } catch {
      // An older daemon has no port list; the status bar shows none.
    }
  }

  // Look for new ports every 3 seconds. Any terminal of the workspace counts,
  // also one started from the CLI or another window; with none, the daemon
  // answers at once without scanning.
  effect(() => {
    if (connectionState() !== "connected" || !workspace()) return;
    void refreshPorts();
    const timer = setInterval(() => { void refreshPorts(); }, 3000);
    return () => clearInterval(timer);
  });

  /** Questions the workspace's agent sessions wait on, from any window or the CLI. */
  const prompts = signal<PendingPrompt[]>([]);
  const answering = signal<string | null>(null);

  async function refreshPrompts() {
    if (!promptsAvailable() || connectionState() !== "connected") return;
    try {
      const next = await listPrompts();
      const before = prompts().map(promptKey).join(",");
      if (next.map(promptKey).join(",") !== before) prompts.set(next);
    } catch {
      // An older daemon has no prompt list; sessions still ask in their own tab.
    }
  }

  effect(() => {
    if (connectionState() !== "connected" || !workspace()) return;
    void refreshPrompts();
    const timer = setInterval(() => { void refreshPrompts(); }, 1500);
    return () => clearInterval(timer);
  });

  /** The session the window shows in its selected tab, which asks there. */
  function shownAgentSession(): string | null {
    const selected = editor.selected();
    const parsed = selected ? parseBlockId(selected) : null;
    return parsed?.kind === "agent" && parsed.key ? parsed.key : null;
  }

  const promptBar = () => barPrompts(prompts(), shownAgentSession());

  async function answerPrompt(prompt: PendingPrompt, optionId: string | null) {
    const key = promptKey(prompt);
    if (answering()) return;
    answering.set(key);
    try {
      await answerAgentPermission(prompt.session, prompt.request_id, optionId ?? undefined);
    } catch (failure) {
      if (answeredElsewhere(failure)) serverNotice.set(t("prompts.answeredElsewhere", { title: prompt.title }));
      else reportError(failure);
    } finally {
      answering.set(null);
      prompts.set(prompts().filter((item) => promptKey(item) !== key));
      void refreshPrompts();
    }
  }

  function togglePorts() {
    if (editor.blockInfo(PORTS_BLOCK)) editor.closeBlock(PORTS_BLOCK);
    else {
      editor.openBlock(PORTS_BLOCK, { title: t("ports.title"), icon: "link" });
      void refreshPorts();
    }
  }

  const isRemoteWorkspace = () => Boolean(workspace()?.host);

  async function openPort(port: number) {
    try {
      const forwarded = await forwardPort(port);
      tunnels.set(await portTunnels());
      const result = await openUrl(forwarded.url);
      if (!result.opened) serverNotice.set(t("ports.noBrowser", { url: forwarded.url }));
    } catch (failure) {
      reportError(failure);
    }
  }

  async function copyPort(port: number) {
    try {
      const forwarded = await forwardPort(port);
      tunnels.set(await portTunnels());
      await Clipboard.writeText(forwarded.url);
      serverNotice.set(t("ports.copied", { url: forwarded.url }));
    } catch (failure) {
      reportError(failure);
    }
  }
  function toggleActivity() {
    if (editor.selected() === ACTIVITY_BLOCK) editor.closeBlock(ACTIVITY_BLOCK);
    else editor.openBlock(ACTIVITY_BLOCK, { title: t("activity.title"), icon: "list-checks" });
  }

  function openActivityItem(item: ActivityItem) {
    if (item.kind === "agent") {
      clearCenterOverlays();
      structuredAgents.openSession(item.id);
      return;
    }
    if (terminalBlocks()[item.id]) editor.select(blockId("terminal", item.id));
    else {
      panelHidden.set(false);
      terminalActions?.activate(item.id);
    }
  }

  // Explorer blocks in the dock (src/workspace/ExplorerBlock.tsx), by block id.
  const explorerBlocks = new Map<string, FileTree>();
  /** Bumped when an explorer block opens or closes, so effects over the map see new trees. */
  const explorerBlocksVersion = signal(0);
  let explorerBlockCount = 0;

  function folderTitle(path: string): string {
    if (path) return path.slice(path.lastIndexOf("/") + 1);
    const root = workspace()?.root ?? "";
    return root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || t("blocks.explorer");
  }

  /** Opens a new explorer in the dock, starting at `path` (a folder, "" for the workspace root). */
  function openExplorerBlock(path: string, reveal?: string) {
    explorerBlockCount += 1;
    const id = blockId("files", String(explorerBlockCount));
    const tree = createFileTree({
      list: async (folder) => JSON.parse(await WorkspaceHost.list(folder || ".")) as Entry[],
      view: explorerOptions,
      hidden: isHiddenEntry,
      root: path,
      onError: reportError,
    });
    explorerBlocks.set(id, tree);
    explorerBlocksVersion.set(explorerBlocksVersion() + 1);
    editor.openBlock(id, { title: folderTitle(path), icon: "folder-open", detail: path || undefined });
    if (reveal) void tree.reveal(reveal).catch(reportError);
    return id;
  }

  /** Explorer blocks that show another host's files, by block id. */
  const hostExplorers = new Map<string, { target: string; name: string }>();
  /** The other hosts open in this window, one entry each. */
  const openHosts = signal<Array<{ target: string; name: string }>>([]);
  /** An entry being dragged out of an explorer block, with its host. */
  const dragging = signal<HostResource | null>(null);

  function syncOpenHosts() {
    const seen = new Map<string, { target: string; name: string }>();
    for (const entry of hostExplorers.values()) seen.set(entry.target, entry);
    openHosts.set([...seen.values()]);
  }

  /** Opens another workspace's files beside this window's own, in an explorer block. */
  async function openHostExplorer(item: NamedWorkspace) {
    const opened = await openPeer(item.target);
    explorerBlockCount += 1;
    const id = blockId("files", `host-${explorerBlockCount}`);
    const target = opened.target;
    const tree = createFileTree({
      list: (folder) => listOn(target, folder) as Promise<Entry[]>,
      view: explorerOptions,
      hidden: isHiddenEntry,
      root: "",
      onError: reportError,
    });
    explorerBlocks.set(id, tree);
    explorerBlocksVersion.set(explorerBlocksVersion() + 1);
    hostExplorers.set(id, { target, name: item.name });
    syncOpenHosts();
    editor.openBlock(id, { title: item.name, icon: "server", detail: target });
    return id;
  }

  /** Lists the saved workspaces other than this window's, to open one beside it. */
  function chooseHostToOpen() {
    const others = workspaces().filter((item) => !isActiveWorkspaceItem(item));
    if (!others.length) {
      serverNotice.set(t("hosts.noneSaved"));
      return;
    }
    const names = others.map((item) => item.name);
    void Menu.popup(others.map((item) => ({
      // The name alone, unless two saved workspaces share it.
      label: names.filter((name) => name === item.name).length > 1 ? `${item.name} (${item.target})` : item.name,
      onSelect: () => { void openHostExplorer(item).catch(reportError); },
    }))).catch(reportError);
  }

  function hostName(host: string): string {
    if (!host) return workspace() ? folderTitle("") : "this workspace";
    return openHosts().find((entry) => entry.target === host)?.name ?? host;
  }

  /** Refreshes every tree that shows `host` after a copy landed there. */
  function refreshHost(host: string) {
    for (const [id, tree] of explorerBlocks) {
      if ((hostExplorers.get(id)?.target ?? "") === host) void tree.refresh().catch(reportError);
    }
    if (!host) void refreshExplorer().catch(reportError);
  }

  /** Copies `from` into `folder` on `host`, keeping its name. */
  async function copyToHost(from: HostResource, host: string, folder: string) {
    if (from.host === host) return;
    const to = { host, path: dropTarget(folder, baseName(from.path)) };
    try {
      const done = await copyBetween(from, to);
      serverNotice.set(t("hosts.copied", { count: String(done.files), size: formatBytes(done.bytes), path: to.path, name: hostName(host) }));
      refreshHost(host);
    } catch (failure) {
      reportError(failure);
    }
  }

  /** Copies files dropped from the file manager into `folder` on `host`. */
  async function copyDroppedFiles(uris: string[], host: string, folder: string) {
    let files = 0;
    let bytes = 0;
    for (const uri of uris) {
      const local = localPathFromUri(uri);
      try {
        const done = await copyLocal(local, { host, path: dropTarget(folder, baseName(local)) });
        files += done.files;
        bytes += done.bytes;
      } catch (failure) {
        reportError(failure);
      }
    }
    if (files) {
      serverNotice.set(t("hosts.copied", { count: String(files), size: formatBytes(bytes), path: folder || "/", name: hostName(host) }));
      refreshHost(host);
    }
  }

  /** Shows a text file of another host in a read-only tab. */
  async function previewHostFile(host: string, path: string) {
    const stat = await statOn(host, path);
    if (stat.content !== "text" && stat.content !== "empty") {
      serverNotice.set(t("hosts.notText", { name: baseName(path) }));
      return;
    }
    const read = await readTextOn(host, path);
    editor.showVirtual(`${baseName(path)} · ${hostName(host)}`, read.truncated ? `${read.text}\n…` : read.text);
  }

  function openHostEntryMenu(host: string, path: string, at?: { x: number; y: number }) {
    const destinations = [{ target: "", name: hostName("") }, ...openHosts()].filter((entry) => entry.target !== host);
    void Menu.popup([
      ...(host ? [{ label: t("agent.open"), onSelect: () => { void previewHostFile(host, path).catch(reportError); } }, { type: "separator" as const }] : []),
      ...destinations.map((entry) => ({ label: t("hosts.copyTo", { name: entry.name }), onSelect: () => { void copyToHost({ host, path }, entry.target, ""); } })),
    ], at).catch(reportError);
  }

  // An explorer block's tab follows the folder it shows.
  effect(() => {
    void explorerBlocksVersion();
    for (const [id, tree] of explorerBlocks) {
      const root = tree.root();
      if (hostExplorers.has(id)) continue;
      untracked(() => {
        if (editor.blockInfo(id)) editor.openBlock(id, { title: folderTitle(root), icon: "folder-open", detail: root || undefined }, false);
      });
    }
  });

  editor.onBlockClosed((id) => {
    const parsed = parseBlockId(id);
    if (!parsed) return;
    if (parsed.kind === "settings" && settingsOpen()) settingsOpen.set(null);
    else if (parsed.kind === "history" && historyOpen()) historyOpen.set(false);
    else if (parsed.kind === "replace" && searchReplacePreview()) searchReplacePreview.set(null);
    else if (parsed.kind === "agent" && !parsed.key && structuredAgents.screen() === "new") structuredAgents.closeView();
    else if (parsed.kind === "agent" && parsed.key && structuredAgents.screen() === "session" && structuredAgents.selectedId() === parsed.key) structuredAgents.closeView();
    else if (parsed.kind === "files") {
      explorerBlocks.delete(id);
      explorerBlocksVersion.set(explorerBlocksVersion() + 1);
      const host = hostExplorers.get(id);
      if (host) {
        hostExplorers.delete(id);
        syncOpenHosts();
        if (!openHosts().some((entry) => entry.target === host.target)) void closePeer(host.target).catch(() => {});
      }
    }
    else if (parsed.kind === "terminal" && parsed.key && terminalBlocks()[parsed.key]?.ownsShell) {
      const next = { ...terminalBlocks() };
      delete next[parsed.key];
      terminalBlocks.set(next);
      void WorkspaceHost.ptyClose(parsed.key).catch(() => {});
    } else if (parsed.kind === "terminal" && parsed.key && terminalBlocks()[parsed.key]) moveTerminalToPanel(parsed.key);
    // Closing a package block's tab stops its program.
    else if (parsed.kind === "pkg" && parsed.key) void callBlock(parsed.key, "close").catch(() => {});
    else if (parsed.kind === "diff" && parsed.key && diffTabs().some((tab) => tab.id === parsed.key)) {
      const remaining = diffTabs().filter((tab) => tab.id !== parsed.key);
      diffTabs.set(remaining);
      if (activeDiffId() === parsed.key) activeDiffId.set(remaining[remaining.length - 1]?.id ?? null);
    }
  });

  /** What a block tab in the centre dock shows (src/blocks/registry.ts). */
  function renderCenterBlock(id: string): JSX.Element {
    const parsed = parseBlockId(id);
    if (!parsed) return null;
    if (parsed.kind === "agent") {
      return (
        <View testID={parsed.key ? "block-agent-" + parsed.key : "block-agent"} style={{ flex: 1, minHeight: 0 }}>
                <AgentChat
                  sessionId={parsed.key ?? undefined}
                  onBack={parsed.key ? () => editor.closeBlock(id) : undefined}
                  store={structuredAgents}
                  root={workspace()?.root ?? ""}
                  connected={connectionState() === "connected"}
                  onOpenTerminal={(name) => { void agents.start(name); }}
                  onOpenFile={(path) => { void openFile(path); }}
                  onSettings={() => openSettings("daemon", "agents")}
                  onTrustWorkspace={() => { void setWorkspaceTrust("trusted").catch(reportError); }}
                />
        </View>
      );
    }
    if (parsed.kind === "preview" && parsed.key) {
      const path = parsed.key;
      return (
        <PreviewBlock
          path={path}
          source={() => editor.files().find((entry) => entry.path === path)?.value}
          shown={() => editor.selected() === id}
          fontSize={effective().editorFontSize}
          onEdit={(next) => {
            void (async () => {
              if (!editor.files().some((entry) => entry.path === path)) {
                await editor.open(path);
                editor.select(id);
              }
              editor.edit(path, next);
            })().catch(reportError);
          }}
          onOpenFile={(target, location) => editor.open(target, location)}
          onError={reportError}
        />
      );
    }
    if (parsed.kind === "ports") {
      return (
        <PortsList
          ports={ports()}
          tunnels={tunnels()}
          remote={isRemoteWorkspace()}
          terminalTitle={(pty) => terminalBlocks()[pty]?.title ?? panelTerminals().find((item) => item.id === pty)?.title ?? t("ports.terminal", { id: pty })}
          onOpen={(port) => { void openPort(port); }}
          onCopy={(port) => { void copyPort(port); }}
          onStop={(port) => { void stopForward(port).then(async () => tunnels.set(await portTunnels())).catch(reportError); }}
          onClose={() => editor.closeBlock(PORTS_BLOCK)}
        />
      );
    }
    if (parsed.kind === "activity") {
      return (
        <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
          <ActivityList items={activityItems()} onOpen={openActivityItem} onClose={() => editor.closeBlock(ACTIVITY_BLOCK)} />
        </View>
      );
    }
    if (parsed.kind === "terminal" && parsed.key) {
      const key = parsed.key;
      return (
        <View testID={"block-terminal-" + key} style={{ flex: 1, minHeight: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: 30, paddingHorizontal: space.base, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <Icon name="terminal" size={layout.iconSm} color={colors.muted} />
            <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>{terminalBlocks()[key]?.title ?? key}</Text>
            <If when={terminalActivity()[key]}>
              <StatusDot activity={terminalActivity()[key]!.activity} testID={"block-terminal-activity-" + key} />
            </If>
            <IconButton testID={"terminal-block-to-panel-" + key} icon="rows-2" label={t("terminal.moveToPanel")} tooltip={t("terminal.moveToPanel")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => moveTerminalToPanel(key)} />
          </View>
          <View style={{ flex: 1, minHeight: 0 }}>
            <TerminalSession
              id={key}
              startupLine={terminalBlocks()[key]?.startupLine}
              visible
              focused={editor.selected() === id}
              fontSize={() => effective().terminalFontSize}
              connected={() => connectionState() === "connected"}
              onTitle={(title) => {
                const entry = terminalBlocks()[key];
                // A package's terminal block keeps its own title.
                if (!entry || entry.ownsShell || !title || entry.title === title) return;
                terminalBlocks.set({ ...terminalBlocks(), [key]: { ...entry, title } });
                editor.openBlock(id, { title, icon: "terminal" }, false);
              }}
              onActivity={(activity, message) => recordActivity(key, activity, message)}
              onDirectory={followDirectory}
              onFile={(location) => openFile(location.path, location)}
              onError={reportError}
            />
          </View>
        </View>
      );
    }
    if (parsed.kind === "pkg" && parsed.key) {
      return (
        <PackageBlockView
          blockId={parsed.key}
          title={editor.blockInfo(id)?.title ?? parsed.key}
          testID={"pkg-block-" + blockTestId(parsed.key)}
        />
      );
    }
    if (parsed.kind === "files") {
      const tree = explorerBlocks.get(id);
      if (!tree) return null;
      return (
        <ExplorerBlock
          id={parsed.key ?? "0"}
          tree={tree}
          host={hostExplorers.get(id)?.target}
          workspaceName={hostExplorers.get(id)?.name ?? folderTitle("")}
          onEntryMenu={(path, _folder, at) => {
            const host = hostExplorers.get(id)?.target ?? "";
            if (host || openHosts().length) openHostEntryMenu(host, path, at);
          }}
          onDragEntry={(path) => dragging.set({ host: hostExplorers.get(id)?.target ?? "", path })}
          dragActive={() => Boolean(dragging() && dragging()!.host !== (hostExplorers.get(id)?.target ?? ""))}
          onDropOn={(folder) => {
            const from = dragging();
            dragging.set(null);
            const host = hostExplorers.get(id)?.target ?? "";
            if (from && from.host !== host) void copyToHost(from, host, folder);
          }}
          onFilesDropped={(uris, folder) => { void copyDroppedFiles(uris, hostExplorers.get(id)?.target ?? "", folder); }}
          activePath={() => {
            const path = editor.lastFile();
            return path ? viewerTarget(path) : null;
          }}
          gitStatus={(path, folder) => gitEntryStatus(gitStatus()?.entries ?? [], path, folder)}
          agentMark={(path) => (hostExplorers.get(id)?.target ? null : agentMarks().get(path) ?? null)}
          agentBadge={(path) => (hostExplorers.get(id)?.target ? null : agentBadges().get(path) ?? null)}
          onOpen={(path, preview) => {
            const host = hostExplorers.get(id)?.target;
            if (host) void previewHostFile(host, path).catch(reportError);
            else void openFile(path, undefined, preview);
          }}
          onError={reportError}
        />
      );
    }
    if (parsed.kind === "settings") {
      return (
        <>
            <Each of={settingsOpen() ? [settingsOpen()!] : []} key={(scope) => `${scope}:${settingsCategory() ?? ""}`}>
              {(scope) => (
                <SettingsView initialScope={scope()} initialCategory={settingsCategory()}
                  clientConfig={clientConfig()} daemonConfig={daemonConfig()} workspaceConfig={workspaceConfig()}
                  hasWorkspace={workspace() !== null}
                  packages={packages}
                  packagesBusy={packagesBusy}
                  onSetPackageEnabled={(id, enabled) => { void setPackageEnabled(id, enabled); }}
                  onReloadPackages={() => { void reloadPackages(); }}
                  onPackagesChanged={(entries) => packages.set(entries)}
                  daemonHost={workspace()?.host ?? "this computer"}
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
        </>
      );
    }
    if (parsed.kind === "diff") {
      return (
        <>
            <Each of={diffTabs().filter((tab) => tab.id === parsed.key)} key={(item) => item.id}>
              {(item) => (
                <View style={{ flex: 1, minHeight: 0 }} onPressDown={() => { if (activeDiffId() !== item().id) activeDiffId.set(item().id); }}>
                  <DiffPane
                    item={item}
                    fontSize={() => effective().editorFontSize}
                    workingText={diffWorkingText}
                    workingDirty={diffWorkingDirty}
                    onChangeEditableText={changeDiffText}
                    onSaveWorkingCopy={saveDiffWorkingCopy}
                    onSetLayout={(nextLayout) => updateDiffTab(item().id, { layout: nextLayout, editable: nextLayout === "split" ? item().editable : false })}
                    onToggleEditable={() => { void toggleDiffEditable().catch(reportError); }}
                    onSwitchMode={(mode) => { void switchDiffMode(mode).catch(reportError); }}
                    onSetCurrentHunk={(index) => updateDiffTab(item().id, { currentHunk: index })}
                    onHunkAction={applyDiffHunk}
                    onOpenFile={(path) => openFile(path)}
                    onShowFileHistory={() => openHistory(item().spec.path)}
                    onError={reportError}
                  />
                </View>
              )}
            </Each>
        </>
      );
    }
    if (parsed.kind === "history") {
      return (
        <>
            <Each of={historyOpen() ? [historyPath() ?? ""] : []} key={(path) => path}>
              {() => (
                <GitHistory
                  title={historyPath() ? `History of ${historyPath()}` : "Git history"}
                  entries={historyEntries()}
                  hasMore={historyHasMore()}
                  loading={historyLoading()}
                  selected={historySelected()}
                  message={historyMessage()}
                  files={historyFiles()}
                  onSelect={(sha) => { void selectHistoryCommit(sha).catch(reportError); }}
                  onOpenFile={(file) => { void openHistoryFile(file); }}
                  onLoadMore={() => { void loadHistory(historyPath(), Math.min(200, historyLimit() + 50)).catch(reportError); }}
                  onClose={() => historyOpen.set(false)}
                  onRefresh={() => { void loadHistory(historyPath(), historyLimit()).catch(reportError); }}
                />
              )}
            </Each>
        </>
      );
    }
    return (
      <>
            <Each of={searchReplacePreview() ? [searchReplacePreview()!.proposal_id] : []} key={(id) => id}>
              {() => (
                <WorkspaceReplacePreviewView
                  preview={() => searchReplacePreview()!}
                  knownRevisions={() => editor.knownRevisions()}
                  onUpdate={(next) => searchReplacePreview.set(next)}
                  onApplied={(_appliedFiles, buffers) => {
                    editor.applyBufferUpdates(buffers);
                    if (workspace()) void refreshExplorer().catch(reportError);
                    if (gitStatus() !== null || sidebar() === "git") void runGit(() => loadGitStatus());
                  }}
                />
              )}
            </Each>
      </>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{
        height: layout.topBarHeight, flexDirection: "row", alignItems: "center", paddingHorizontal: space.base, gap: space.base,
        backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border,
      }}>
        <If when={workspace()} else={
          <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>outpost</Text>
        }>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy }}>
            <IconButton
              testID="toggle-sidebar"
              icon="panel-left"
              label="Toggle sidebar"
              size={layout.controlSm}
              iconSize={layout.iconSm}
              selected={sidebarVisible()}
              onPress={() => sidebarVisible.set(!sidebarVisible())}
            />
            <Popover
              open={projectMenuOpen()}
              onOpenChange={({ open }) => projectMenuOpen.set(open)}
              placement="bottom"
              align="start"
              offset={4}
              popupStyle={popoverStyle({ width: 320, maxHeight: 640 })}
              trigger={
                <Button
                  testID="project-switcher"
                  accessibilityLabel="Switch project"
                  hasPopup
                  expanded={projectMenuOpen()}
                  selected={projectMenuOpen()}
                  selectedStyle={{ backgroundColor: colors.selected }}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{
                    height: layout.controlSm,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: space.cozy,
                    paddingHorizontal: space.cozy,
                    borderRadius: radius.base,
                    maxWidth: 240,
                  }}
                >
                  <Icon name={workspace()?.host ? "server" : "laptop"} size={layout.iconXs} color={colors.muted} />
                  <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
                    {activeWorkspaceName()}
                  </Text>
                  <Icon name="chevrons-up-down" size={layout.iconXs} color={colors.subtle} />
                </Button>
              }
            >
              <Appear testID="workspace-rail" style={{ minHeight: 0, maxHeight: 600 }}>
                <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.snug, paddingBottom: space.cozy, borderBottomWidth: 1, borderColor: colors.border }}>
                  <Text style={{ color: colors.muted, flex: 1, fontSize: fontSize.label, fontWeight: 600 }}>{t("workspaces.title")}</Text>
                  <IconButton
                    testID="workspace-add"
                    icon="plus"
                    label="Add workspace"
                    size={layout.controlXs}
                    iconSize={layout.iconXs}
                    onPress={() => editWorkspace(null)}
                  />
                </View>
                <Scroll style={{ maxHeight: 168, minHeight: 0 }}>
                  <View style={{ paddingVertical: space.snug, gap: space.tight }}>
                    <Each of={workspaces()} key={(item) => item.target}>
                      {(item) => {
                        const activeItem = () => isActiveWorkspaceItem(item());
                        return (
                          <View class="group" style={{
                            flexDirection: "row",
                            alignItems: "center",
                            borderRadius: radius.base,
                            backgroundColor: activeItem() ? colors.selected : "transparent",
                          }}>
                            <Button
                              testID={"workspace-select-" + item().name}
                              selected={activeItem()}
                              disabled={busy() || switchingWorkspace()}
                              onPress={() => switchWorkspace(item())}
                              hoverStyle={{ backgroundColor: colors.accent }}
                              style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, flex: 1, minWidth: 0 }}
                            >
                              <Text class="truncate" style={{ color: activeItem() ? colors.foreground : colors.muted, fontSize: fontSize.sm, fontWeight: activeItem() ? 600 : 400 }}>{item().name}</Text>
                              <Text class="truncate" style={{ color: colors.subtle, fontSize: fontSize.label }}>{formatWorkspaceTarget(item().target)}</Text>
                            </Button>
                            <IconButton
                              testID={"workspace-edit-" + item().name} onRowHover
                              icon="pencil"
                              label={"Edit " + item().name}
                              size={layout.controlXs}
                              iconSize={layout.iconXs}
                              onPress={() => editWorkspace(workspaces().indexOf(item()))}
                            />
                            <If when={!activeItem()}>
                              <IconButton
                                testID={"workspace-remove-" + item().name} onRowHover
                                icon="x"
                                label={"Remove " + item().name}
                                size={layout.controlXs}
                                iconSize={layout.iconXs}
                                onPress={() => removeWorkspace(workspaces().indexOf(item()))}
                              />
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </Scroll>
                <View testID="worktree-section" style={{ paddingTop: space.cozy, gap: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
                  <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.snug }}>
                    <Text style={{ color: colors.muted, flex: 1, fontSize: fontSize.label, fontWeight: 600 }}>{t("worktrees.title")}</Text>
                    <IconButton
                      testID="worktree-new"
                      icon="plus"
                      label="New worktree"
                      size={layout.controlXs}
                      iconSize={layout.iconXs}
                      onPress={openWorktreeForm}
                    />
                  </View>
                  <If when={worktreeListError()}>
                    <Text testID="worktree-list-error" style={{ color: colors.destructive, fontSize: fontSize.sm, paddingHorizontal: space.cozy }}>{worktreeListError()}</Text>
                  </If>
                  <If when={worktreeLoading() && gitWorktrees().length === 0 && !worktreeListError()}>
                    <Text style={{ color: colors.subtle, fontSize: fontSize.sm, paddingHorizontal: space.cozy }}>Loading worktrees…</Text>
                  </If>
                  <If when={!worktreeLoading() && gitWorktrees().length === 0 && !worktreeListError()}>
                    <Text style={{ color: colors.subtle, fontSize: fontSize.sm, paddingHorizontal: space.cozy }}>No worktrees</Text>
                  </If>
                  <If when={gitWorktrees().length > 0}>
                    <Scroll style={{ maxHeight: 168, minHeight: 0 }}>
                      <View style={{ gap: space.tight }}>
                        <Each of={gitWorktrees()} key={(item) => item.path}>
                          {(item) => {
                            const name = () => worktreeFolderName(item().path);
                            const removable = () => canRemoveWorktree(item(), worktreeIsActive(item()));
                            return (
                              <View class="group" style={{
                                flexDirection: "row",
                                alignItems: "center",
                                borderRadius: radius.base,
                                backgroundColor: item().is_current ? colors.selected : "transparent",
                              }}>
                                <Button
                                  testID={"worktree-select-" + name()}
                                  disabled={busy() || switchingWorkspace()}
                                  onPress={() => { void visitWorktree(item()); }}
                                  hoverStyle={{ backgroundColor: colors.accent }}
                                  style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, flex: 1, minWidth: 0, gap: space.tight }}
                                >
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, minWidth: 0 }}>
                                    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: item().is_current ? 600 : 400, flex: 1 }}>{name()}</Text>
                                    <If when={item().is_current}>
                                      <Icon testID={"worktree-current-" + name()} name="check" size={layout.iconXs} color={colors.primary} />
                                    </If>
                                    <If when={item().dirty > 0}>
                                      <View
                                        testID={"worktree-dirty-" + name()}
                                        style={{
                                          minWidth: 14,
                                          height: 14,
                                          paddingHorizontal: 3,
                                          borderRadius: 7,
                                          backgroundColor: colors.primary,
                                          alignItems: "center",
                                          justifyContent: "center",
                                        }}
                                      >
                                        <Text style={{ color: "#ffffff", fontSize: 9, fontWeight: 700 }}>{item().dirty > 99 ? "99+" : String(item().dirty)}</Text>
                                      </View>
                                    </If>
                                    <If when={item().ahead > 0}>
                                      <View testID={"worktree-ahead-" + name()} style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
                                        <Icon name="arrow-up" size={layout.iconXs} color={colors.success} />
                                        <Text style={{ color: colors.success, fontSize: fontSize.label }}>{String(item().ahead)}</Text>
                                      </View>
                                    </If>
                                    <If when={item().behind > 0}>
                                      <View testID={"worktree-behind-" + name()} style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
                                        <Icon name="arrow-down" size={layout.iconXs} color={colors.warning} />
                                        <Text style={{ color: colors.warning, fontSize: fontSize.label }}>{String(item().behind)}</Text>
                                      </View>
                                    </If>
                                  </View>
                                  <Text testID={"worktree-branch-" + name()} class="truncate" style={{ color: colors.subtle, fontSize: fontSize.label }}>{worktreeBranchLabel(item().branch, item().head)}</Text>
                                </Button>
                                <If when={removable()}>
                                  <IconButton
                                    testID={"worktree-remove-" + name()} onRowHover
                                    icon="trash-2"
                                    label={"Remove worktree " + name()}
                                    size={layout.controlXs}
                                    iconSize={layout.iconXs}
                                    onPress={() => { void removeWorktree(item()); }}
                                  />
                                </If>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </Scroll>
                  </If>
                  <If when={worktreeForm()}>
                    <View style={{ gap: space.cozy, paddingTop: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
                      <Input testID="worktree-branch" value={worktreeBranch()} placeholder="Branch name"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => onWorktreeBranch(value)}
                        onSubmit={() => { void submitWorktreeForm(); }}
                        style={styles.compactInput} />
                      <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy }}>
                        <Switch
                          testID="worktree-create-branch"
                          accessibilityLabel="Create new branch"
                          checked={worktreeCreateBranch()}
                          onChange={({ checked }) => worktreeCreateBranch.set(checked)}
                          trackStyle={{
                            width: 36,
                            height: 20,
                            borderRadius: 10,
                            padding: 2,
                            justifyContent: "center",
                            backgroundColor: worktreeCreateBranch() ? colors.primary : colors.selected,
                            borderWidth: 1,
                            borderColor: worktreeCreateBranch() ? colors.primary : colors.border,
                          }}
                          thumbStyle={{
                            width: 14,
                            height: 14,
                            borderRadius: 7,
                            backgroundColor: colors.foreground,
                            transform: [{ translateX: worktreeCreateBranch() ? 16 : 0 }],
                          }}
                        />
                        <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Create new branch</Text>
                      </View>
                      <Input testID="worktree-base" value={worktreeBase()} placeholder="Base (HEAD)"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => worktreeBase.set(value)}
                        onSubmit={() => { void submitWorktreeForm(); }}
                        style={styles.compactInput} />
                      <Input testID="worktree-path" value={worktreePath()} placeholder="Path"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => { worktreePathCustom = true; worktreePath.set(value); }}
                        onSubmit={() => { void submitWorktreeForm(); }}
                        style={styles.compactInput} />
                      <View style={{ flexDirection: "row", gap: space.cozy }}>
                        <Button testID="worktree-save" onPress={() => { void submitWorktreeForm(); }} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
                          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Create</Text>
                        </Button>
                        <Button testID="worktree-cancel" onPress={() => worktreeForm.set(false)} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}>
                          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
                        </Button>
                      </View>
                    </View>
                  </If>
                </View>
                <If when={workspaceForm()}>
                  <View style={{ paddingTop: space.cozy, gap: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
                    <Input testID="workspace-name" value={workspaceName()} placeholder="Name"
                      autoCorrect={false}
                      onChange={({ value }) => workspaceName.set(value)}
                      onSubmit={saveWorkspaceForm}
                      style={styles.compactInput} />
                    <Input testID="workspace-target" value={workspaceTargetInput()} placeholder="Path or user@host:path"
                      autoCorrect={false} autoCapitalize="none"
                      onChange={({ value }) => workspaceTargetInput.set(value)}
                      onSubmit={saveWorkspaceForm}
                      style={styles.compactInput} />
                    <View style={{ flexDirection: "row", gap: space.cozy }}>
                      <Button testID="workspace-save" onPress={saveWorkspaceForm} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
                        <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Save</Text>
                      </Button>
                      <Button testID="workspace-cancel" onPress={() => workspaceForm.set(false)} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
                      </Button>
                    </View>
                  </View>
                </If>
              </Appear>
            </Popover>
          </View>
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.tight, minWidth: 0 }}>
            <IconButton testID="nav-back" icon="chevron-left" label={t("nav.back")} tooltip={`${t("nav.back")} (${shortcut("navigateBack") || "Alt+Left"})`} disabled={!editor.nav.canGoBack()} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void editor.goBack().catch(reportError); }} />
            <IconButton testID="nav-forward" icon="chevron-right" label={t("nav.forward")} tooltip={`${t("nav.forward")} (${shortcut("navigateForward") || "Alt+Right"})`} disabled={!editor.nav.canGoForward()} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void editor.goForward().catch(reportError); }} />
            <Button
              testID="top-command-trigger"
              accessibilityLabel={t("command.searchOrRun")}
              onPress={() => showPalette("commands")}
              tooltip={
                <Tooltip placement="bottom" offset={4} style={styles.tooltip}>
                  <Text style={styles.tooltipText}>Command Palette ({shortcut("commands") || "Ctrl+Shift+P"})</Text>
                </Tooltip>
              }
              hoverStyle={{ backgroundColor: colors.accent }}
              style={{
                flexShrink: 1,
                width: 340,
                height: layout.controlSm,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: space.cozy,
                paddingHorizontal: space.base,
                borderRadius: radius.base,
                backgroundColor: colors.elevated,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Icon name="search" size={layout.iconXs} color={colors.subtle} />
              <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>
                {t("command.searchOrRun")}
              </Text>
            </Button>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy }}>
            <IconButton
              testID="toggle-panel"
              icon="panel-bottom"
              label={t("ui.toggleTerminal")}
              size={layout.controlSm}
              iconSize={layout.iconSm}
              selected={!panelHidden()}
              onPress={() => panelHidden.set(!panelHidden())}
            />
          </View>
        </If>
      </View>
      <Each of={askOpen() ? [currentAskContext()] : []} key={() => "ask"}>
        {(context) => (
          <AskOverlay
            context={context()}
            names={structuredAgentsAvailable() ? structuredAskNames() : configuredAgents(daemonConfig().json)}
            terminalNames={workspace()?.host ? structuredAskNames() : configuredAgents(daemonConfig().json)}
            structured={structuredAgentsAvailable()}
            busy={agents.busy() || structuredAgents.busy() || connectionState() !== "connected"}
            hasSession={askView() !== undefined}
            answer={askAnswer(askView()?.transcript.items ?? [])}
            status={agentStatusLabel(askView()?.info.status ?? "starting")}
            onAsk={(name, question) => { void askAgent(name, question); }}
            onAskTerminal={(name, question) => { void askTerminalAgent(name, question); }}
            onOpenSession={() => {
              const id = askSessionId();
              if (!id) return;
              clearCenterOverlays();
              structuredAgents.openSession(id);
              askOpen.set(false);
              switchSidebar("agents");
            }}
            onInsert={() => { insertAgentAnswer(); askOpen.set(false); }}
            onConfigure={() => { askOpen.set(false); openSettings("daemon", "agents"); }}
            onClose={() => askOpen.set(false)}
          />
        )}
      </Each>
      <Each of={palette() ? [palette()!] : []} key={(mode) => mode}>
        {(mode) => <CommandPalette mode={mode()} commands={commands} openPaths={editor.files().map((file) => file.path)}
          close={() => palette.set(null)} onError={reportError} onOpen={(location) => openFile(location.path, location)}
          onDocumentSymbols={() => editorToolActions?.documentSymbols() ?? Promise.resolve([])}
          onWorkspaceSymbols={(q) => editorToolActions?.workspaceSymbols(q) ?? Promise.resolve([])} />}
      </Each>
      <If when={urlOffer()}>
        <View testID="url-offer" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.cozy, gap: space.comfy, backgroundColor: colors.primaryBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Icon name="link" size={layout.iconSm} color={colors.muted} />
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("url.offer")}</Text>
          <Text testID="url-offer-url" class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{urlOffer()?.url}</Text>
          <UiButton testID="url-offer-open" size="sm" variant="primary" label={t("url.open")} onPress={() => answerUrl("open")} />
          <UiButton testID="url-offer-copy" size="sm" variant="secondary" label={t("url.copy")} onPress={() => answerUrl("copy")} />
          <IconButton testID="url-offer-dismiss" icon="x" label="Dismiss" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => answerUrl("dismiss")} />
        </View>
      </If>
      <Each of={promptBar().slice(0, 1)} key={(prompt) => promptKey(prompt)}>
        {(prompt) => (
          <View testID="prompt-bar" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.cozy, gap: space.comfy, backgroundColor: colors.primaryBg, borderBottomWidth: 1, borderColor: colors.border }}>
            <Icon name="bot" size={layout.iconSm} color={colors.muted} />
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("prompts.asks", { agent: prompt().agent || t("agent.untitled") })}</Text>
            <Text testID="prompt-title" class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{prompt().title}</Text>
            <If when={promptBar().length > 1}>
              <Text testID="prompt-count" style={{ color: colors.muted, fontSize: fontSize.label }}>{t("prompts.more", { count: String(promptBar().length - 1) })}</Text>
            </If>
            <Each of={prompt().options.slice(0, 4)} key={(option) => option.id}>
              {(option) => (
                <UiButton testID={"prompt-option-" + option().id} size="sm"
                  variant={option().kind.startsWith("allow") ? "primary" : "secondary"}
                  label={option().name} disabled={answering() !== null}
                  onPress={() => { void answerPrompt(prompt(), option().id); }} />
              )}
            </Each>
            <UiButton testID="prompt-open" size="sm" variant="ghost" label={t("prompts.open")}
              onPress={() => { clearCenterOverlays(); structuredAgents.openSession(prompt().session); }} />
          </View>
        )}
      </Each>
      <If when={serverNotice()}>
        <View testID="server-status-banner" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.cozy, gap: space.comfy, backgroundColor: colors.primaryBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{serverNotice()}</Text>
          <IconButton testID="close-server-banner" icon="x" label="Dismiss" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => serverNotice.set("")} />
        </View>
      </If>
      <If when={workspace() && upgrade()}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.base, gap: space.comfy, backgroundColor: colors.warningBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="remote-upgrade" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
            Replace running daemon on {upgrade()?.host} ({upgrade()?.version || "Unknown version"}, PID {upgrade()?.pid})?
          </Text>
          <UiButton testID="confirm-remote-upgrade" size="sm" variant="primary" label={t("bar.replaceAndConnect")} onPress={() => connect(true)} />
          <UiButton testID="cancel-remote-upgrade" size="sm" variant="ghost" label={t("dialog.cancel")} onPress={() => { pendingWorkspace = null; upgrade.set(null); }} />
        </View>
      </If>
      <If when={error()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.comfy, paddingHorizontal: space.group, paddingVertical: space.base, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="workspace-error" style={{ color: colors.destructive, fontSize: fontSize.base, flex: 1 }}>{error()}</Text>
          <If when={devcontainerFailure()}>
            <UiButton testID="devcontainer-retry" size="sm" variant="primary" label={t("bar.retry")} onPress={() => retryDevcontainer()} />
            <UiButton testID="devcontainer-show-log" size="sm" variant="ghost" label={t("bar.showLog")} onPress={() => showDevcontainerLog()} />
          </If>
        </View>
      </If>
      <If when={workspace()} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space.section }}>
          <If when={upgrade()} else={
            <Text style={{ color: colors.foreground, fontSize: fontSize.lg }}>{busy() ? "Opening workspace…" : "Workspace unavailable"}</Text>
          }>
            <Text testID="remote-upgrade" style={{ color: colors.foreground, fontSize: fontSize.lg }}>Replace the running daemon on {upgrade()?.host}?</Text>
            <Text style={{ color: colors.muted, fontSize: fontSize.base }}>
              {upgrade()?.version || "Unknown version"} (PID {upgrade()?.pid}). This will disconnect its clients and close running terminals.
            </Text>
            <View style={{ flexDirection: "row", gap: space.base }}>
              <Button testID="confirm-remote-upgrade" onPress={() => connect(true)} style={{ padding: space.comfy, backgroundColor: colors.selected, borderRadius: radius.md }}>
                <Text style={{ color: colors.primary }}>Replace and connect</Text>
              </Button>
              <Button testID="cancel-remote-upgrade" onPress={() => upgrade.set(null)} style={{ padding: space.comfy, backgroundColor: colors.accent, borderRadius: radius.md }}>
                <Text style={{ color: colors.foreground }}>Cancel</Text>
              </Button>
            </View>
          </If>
          <If when={!busy() && !upgrade()}>
            <Button testID="retry-connection" onPress={() => connect()} style={{ padding: space.comfy, backgroundColor: colors.accent, borderRadius: radius.md }}>
              <Text style={{ color: colors.primary }}>Retry connection</Text>
            </Button>
          </If>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <View
            testID="activity-bar"
            style={{
              width: layout.activityBarWidth,
              paddingVertical: space.base,
              alignItems: "center",
              justifyContent: "space-between",
              backgroundColor: colors.surface,
              borderRightWidth: 1,
              borderColor: colors.border,
            }}
          >
            <View style={{ alignItems: "center", gap: space.snug }}>
              <IconButton
                testID="tab-explorer"
                icon="files"
                label={t("activity.explorer")}
                role="tab"
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={sidebarVisible() && sidebar() === "explorer"}
                onPress={() => switchSidebar("explorer")}
              />
              <IconButton
                testID="tab-source-control"
                icon="git-branch"
                label={gitStatus()?.entries.length ? t("activity.sourceControlCount", { count: gitStatus()!.entries.length }) : t("activity.sourceControl")}
                role="tab"
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={sidebarVisible() && sidebar() === "git"}
                onPress={() => switchSidebar("git")}
              >
                <If when={(gitStatus()?.entries.length ?? 0) > 0}>
                  <View
                    style={{
                      position: "absolute",
                      right: 3,
                      top: 3,
                      minWidth: 14,
                      height: 14,
                      paddingHorizontal: 3,
                      borderRadius: 7,
                      backgroundColor: colors.primary,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text style={{ color: "#ffffff", fontSize: 9, fontWeight: 700 }}>
                      {gitStatus()!.entries.length > 99 ? "99+" : String(gitStatus()!.entries.length)}
                    </Text>
                  </View>
                </If>
              </IconButton>
              <IconButton
                testID="tab-agents"
                icon="bot"
                label={t("activity.agents")}
                role="tab"
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={sidebarVisible() && sidebar() === "agents"}
                onPress={() => switchSidebar("agents")}
              >
                <If when={structuredAgentsAvailable() && Object.values(structuredAgents.views()).some((view) => view.info.status === "waiting_approval")}>
                  <View
                    testID="agent-waiting-badge"
                    style={{
                      position: "absolute",
                      right: 6,
                      top: 6,
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: colors.warning,
                    }}
                  />
                </If>
              </IconButton>
              <IconButton
                testID="activity-search"
                icon="search"
                label={t("activity.search")}
                tooltip={`${t("activity.search")} (${shortcut("search") || "Ctrl+Shift+F"})`}
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={sidebarVisible() && sidebar() === "search"}
                onPress={() => openSearchSidebar(false)}
              />
<If when={codeTours().length > 0 || sidebar() === "tours"}>
              <IconButton
                testID="tab-tours"
                icon="map"
                label={t("activity.tours")}
                role="tab"
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={sidebarVisible() && sidebar() === "tours"}
                onPress={() => switchSidebar("tours")}
              />
</If>
            </View>
            <View style={{ alignItems: "center", gap: space.snug }}>
              <IconButton
                testID="open-settings"
                icon="settings"
                label={t("activity.settings")}
                tooltip={`${t("activity.settings")} (${shortcut("settings") || "Ctrl+,"})`}
                tooltipPlacement="right"
                size={layout.controlLg}
                iconSize={layout.activityIcon}
                selected={settingsOpen() !== null}
                onPress={() => openSettings("local")}
              />
            </View>
          </View>
          <ResizablePanelGroup
            axis="horizontal"
            handleAccessibilityLabel="Resize sidebar"
            handleClass={RESIZE_HANDLE_CLASS}
            style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          >
            <ResizablePanel
              size={sidebarWidth()}
              minSize={SIDEBAR_MIN}
              maxSize={SIDEBAR_MAX}
              fixed
              visible={sidebarVisible()}
              onResize={(event) => {
                const size = readResizeSize(event);
                if (size !== null) sidebarWidth.set(clampSize(size, SIDEBAR_MIN, SIDEBAR_MAX));
              }}
            >
          <View testID="sidebar-panel" style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            backgroundColor: colors.surface,
            borderRightWidth: 1,
            borderColor: colors.border,
          }}>
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column", display: sidebar() === "explorer" ? "flex" : "none" }}>
              <PanelHeader title={t("activity.explorer")}>
                <IconButton testID="explorer-new-file" icon="file-plus" label={t("menu.newFile")} size={layout.controlXs} iconSize={layout.iconSm} disabled={busy()} onPress={() => startCreating(false)} />
                <IconButton testID="explorer-new-folder" icon="folder-plus" label={t("menu.newFolder")} size={layout.controlXs} iconSize={layout.iconSm} disabled={busy()} onPress={() => startCreating(true)} />
                <IconButton testID="explorer-view-options" icon="ellipsis" label={t("ui.more")} selected={multiSelecting()} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={openExplorerViewMenu} />
              </PanelHeader>
              <If when={explorerFilterOpen() || explorerFilter()}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingBottom: space.cozy }}>
                  <Input testID="explorer-filter" ref={(ref) => { explorerFilterInput = ref; }}
                    value={explorerFilter()} placeholder="Filter files" autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => setExplorerFilter(value)}
                    onKeyDown={(event) => { if (event.key === "Escape") { setExplorerFilter(""); explorerFilterOpen.set(false); } }}
                    style={[styles.compactInput, { flex: 1, height: 26 }]} />
                  <IconButton testID="clear-explorer-filter" icon="x" label={t("explorer.closeFilter")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { setExplorerFilter(""); explorerFilterOpen.set(false); }} />
                </View>
              </If>
              <If when={cutPaths().length > 0}>
                <Text testID="explorer-cut-status" style={{ color: colors.muted, fontSize: fontSize.label, paddingHorizontal: space.section, paddingBottom: space.cozy }}>
                  {`${cutPaths().length} cut. Paste here. Escape cancels.`}
                </Text>
              </If>
              <If when={explorerSelection().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.base, paddingVertical: space.cozy, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{explorerSelection().length} selected</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                    <IconButton testID="explorer-cut" icon="arrow-left-right" label="Cut" size={layout.controlXs} iconSize={layout.iconXs} onPress={cutExplorerSelection} />
                    <IconButton testID="explorer-copy-path" icon="copy" label="Copy path" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => copyExplorerPaths(true)} />
                    <IconButton testID="explorer-copy-relative" icon="file-text" label="Copy relative path" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => copyExplorerPaths(false)} />
                    <IconButton testID="explorer-rename" icon="pencil" label="Rename" disabled={explorerSelection().length !== 1} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => startRenaming(explorerSelection()[0])} />
                    <IconButton testID="explorer-delete" icon="trash-2" label="Delete" color={colors.destructive} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void deleteExplorerSelection(); }} />
                  </View>
                </View>
              </If>
              <If when={renaming()}>
                <View style={{ width: 232, maxWidth: "100%", padding: space.cozy, gap: space.snug }}>
                  <Input testID="explorer-rename-input" value={renameName()} autoCorrect={false} autoCapitalize="none" onChange={({ value }) => renameName.set(value)} onSubmit={() => { void renameExplorerEntry(); }} onKeyDown={(event) => { if (event.key === "Escape") cancelRenaming(); }} style={{ width: "100%", minWidth: 0, color: colors.foreground, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }} />
                  <View style={{ flexDirection: "row", gap: space.cozy }}>
                    <Button testID="explorer-rename-save" onPress={() => { void renameExplorerEntry(); }} style={{ alignSelf: "flex-start", padding: space.snug }}><Text style={{ color: colors.primary, fontSize: fontSize.sm }}>{t("menu.save")}</Text></Button>
                    <Button testID="explorer-rename-cancel" onPress={cancelRenaming} style={{ alignSelf: "flex-start", padding: space.snug }}><Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("dialog.cancel")}</Text></Button>
                  </View>
                </View>
              </If>
              <If when={creating()}>
                <View testID="explorer-create" style={{ paddingHorizontal: space.base, paddingVertical: space.cozy, gap: space.snug, borderBottomWidth: 1, borderColor: colors.border }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                    {`${creating()?.directory ? "New folder" : "New file"} in ${creating()?.parent || "the workspace root"}`}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
                    <Input
                      testID="explorer-create-input"
                      value={createName()}
                      placeholder={creating()?.directory ? "name or a/b" : "name.ext or dir/name.ext"}
                      autoCorrect={false}
                      autoCapitalize="none"
                      onChange={({ value }) => createName.set(value)}
                      onSubmit={() => { void createExplorerEntry(); }}
                      style={[styles.compactInput, { flex: 1, height: 26 }]}
                    />
                    <IconButton testID="explorer-create-save" icon="check" label="Create" disabled={!createName().trim() || busy()} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void createExplorerEntry(); }} />
                    <IconButton testID="explorer-create-cancel" icon="x" label="Cancel" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => creating.set(null)} />
                  </View>
                </View>
              </If>
              <If when={markdownContents() && isMarkdownFile(editor.selected())}>
                <View testID="markdown-contents" style={{ maxHeight: 180, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.base, paddingTop: space.cozy }}>{t("explorer.contents")}</Text>
                  <Scroll style={{ maxHeight: 152 }}>
                    <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.cozy, gap: 1 }}>
                      <If when={outlineHeadings().length === 0}>
                        <Text testID="markdown-contents-empty" style={{ color: colors.subtle, fontSize: fontSize.sm, paddingHorizontal: space.snug, paddingVertical: space.snug }}>No headings</Text>
                      </If>
                      <Each of={outlineHeadings()} key={(heading) => `${heading.line}:${heading.text}`}>
                        {(heading, index) => {
                          const active = () => index() === activeHeadingIndex(outlineHeadings(), editor.cursors()[editor.selected() ?? ""]?.line ?? 1);
                          return (
                            <Button
                              testID={"markdown-heading-" + heading().line}
                              accessibilityLabel={heading().text || "Untitled heading"}
                              onPress={() => jumpMarkdownHeading(heading().line)}
                              hoverStyle={{ backgroundColor: colors.accent }}
                              style={{
                                height: layout.treeRowHeight,
                                justifyContent: "center",
                                paddingLeft: space.snug + Math.max(0, heading().level - 1) * space.base,
                                paddingRight: space.snug,
                                borderRadius: radius.base,
                                backgroundColor: active() ? colors.selected : "transparent",
                              }}
                            >
                              <Text testID={active() ? "markdown-heading-active" : undefined} class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>
                                {heading().text || "Untitled heading"}
                              </Text>
                            </Button>
                          );
                        }}
                      </Each>
                    </View>
                  </Scroll>
                </View>
              </If>
              <Scroll style={{ flex: 1, minHeight: 0 }}>
                <View testID="explorer-tree" role="tree" style={{ paddingHorizontal: space.snug, paddingVertical: space.snug, borderRadius: radius.base, ...(dropFolder() === "" ? { backgroundColor: colors.accent } : {}) }}>
                  <Each of={treeRows()} key={(row) => row.path}>
                    {(row) => {
                      const entry = () => row().entry;
                      const path = () => row().path;
                      const depth = () => row().depth;
                      const isFolder = () => entry().kind === "directory";
                      const gitMatch = () => gitEntryStatus(gitStatus()?.entries ?? [], path(), isFolder());
                      const nameColor = () => {
                        const match = gitMatch();
                        if (match) return gitStatusColor(match.code, match.staged);
                        if (isFolder() && isMutedDirectory(entry().name)) return colors.subtle;
                        return entry().kind === "other" ? colors.muted : colors.foreground;
                      };
                      const isEntrySelected = () => explorerSelection().includes(path());
                      const isRowHighlighted = () => editor.selected() === path() || isEntrySelected();
                      return (
                        <View style={{ flexDirection: "row", alignItems: "center", height: layout.treeRowHeight, opacity: cutPaths().includes(path()) ? 0.45 : 1 }}>
                          <If when={multiSelecting()}>
                            <View
                              testID={"select-entry-" + path()}
                              role="checkbox"
                              focusable
                              accessibilityLabel={"Select " + entry().name}
                              accessibilityState={{ checked: isEntrySelected(), selected: isEntrySelected() }}
                              onPress={(event) => {
                                if (event.modifiers.shift) selectExplorerRange(path());
                                else toggleExplorerSelection(path());
                              }}
                              hoverStyle={{ backgroundColor: colors.accent }}
                              style={{ width: 20, height: layout.treeRowHeight, alignItems: "center", justifyContent: "center", borderRadius: radius.sm }}
                            >
                              <View style={{
                                width: 14,
                                height: 14,
                                borderRadius: 3,
                                borderWidth: 1,
                                borderColor: isEntrySelected() ? colors.primary : colors.subtle,
                                backgroundColor: isEntrySelected() ? colors.primary : "transparent",
                                alignItems: "center",
                                justifyContent: "center",
                              }}>
                                <If when={isEntrySelected()}>
                                  <Icon name="check" size={10} color={colors.foreground} />
                                </If>
                              </View>
                            </View>
                          </If>
                          <View
                            testID={"entry-" + path()}
                            role="treeitem"
                            onContextMenu={(event) => openEntryMenu(path(), event.pagePosition)}
                            onPressDown={(event) => { dragGrab = { path: path(), offsetY: event.position.y }; }}
                            onPanStart={() => startEntryDrag(path())}
                            onPanEnd={(event) => { void endEntryDrag(path(), event).catch(reportError); }}
                            onMouseMove={() => hoverEntryDrag(path())}
                            accessibilityLabel={entry().name}
                            accessibilityLevel={depth() + 1}
                            focusable={!busy() && entry().kind !== "other"}
                            disabled={busy() || entry().kind === "other"}
                            accessibilityState={{ selected: isRowHighlighted(), expanded: isFolder() ? row().open : undefined }}
                            onPress={(event) => {
                              if (event.modifiers.control || event.modifiers.platform) {
                                toggleExplorerSelection(path());
                                return;
                              }
                              if (event.modifiers.shift) {
                                selectExplorerRange(path());
                                return;
                              }
                              selectionAnchor = path();
                              selectionCursor = path();
                              const now = Date.now();
                              const double = lastEntryPress.path === path() && now - lastEntryPress.time < 1000;
                              lastEntryPress = { path: path(), time: now };
                              if (isFolder()) {
                                void run(() => toggleFolder(path()));
                              } else {
                                setCurrentFolder(parentFolder(path()));
                                void openFile(path(), undefined, !double);
                              }
                            }}
                            style={{ flex: 1, minWidth: 0, height: layout.treeRowHeight, flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: space.snug + depth() * TREE_INDENT, paddingRight: space.snug, borderRadius: radius.base, ...(dropFolder() !== null && dropFolder() === path() ? { backgroundColor: colors.selected, borderWidth: 1, borderColor: colors.primary } : {}) }}
                            hoverStyle={{ backgroundColor: colors.accent }}
                            selectedStyle={{ backgroundColor: colors.selected }}
                          >
                            <TreeRowContent row={row()} nameColor={nameColor()} git={gitMatch()?.code ?? null} testID={path()}
                              agent={isFolder() ? null : agentMarks().get(path()) ?? null}
                              badge={isFolder() ? agentBadges().get(path()) ?? null : null} />
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={!treeRows().length}>
                    <Text testID="explorer-empty" style={{ color: colors.muted, padding: space.base, fontSize: fontSize.base }}>
                      {unhiddenEntries().length ? "No matching files or folders" : "This folder is empty"}
                    </Text>
                  </If>
                </View>
              </Scroll>
              <Each of={packageSidebarKinds(packages(), workspaceTrust()?.choice === "trusted")} key={(section) => section.kind}>
                {(section) => (
                  <PackageSidebarSection kind={section().kind} title={section().title} testID={"pkg-sidebar-" + blockTestId(section().kind)} />
                )}
              </Each>
            </View>
            <View style={{ flex: 1, minHeight: 0, display: sidebar() === "git" ? "flex" : "none" }}>
              <SourceControl status={gitStatus()} loading={gitLoading()} selectedDiffPath={activeDiffItem()?.spec.path ?? null}
                onRefresh={() => runGit(() => loadGitStatus())} onSelectDiff={openDiff}
                onStage={stageEntry} onUnstage={unstageEntry}
                onRevert={revertEntry} onRemoveUntracked={removeUntrackedEntry}
                onCommit={commitChanges} onPull={pullRepo} onPush={pushRepo}
                onShowHistory={() => openHistory(null)}
                graphRows={graphRows()} graphHasMore={graphHasMore()} graphLoading={graphLoading()}
                graphSelected={graphSelected()} graphCollapsed={graphCollapsed()} graphHeight={graphHeight()}
                onGraphToggle={() => graphCollapsed.set(!graphCollapsed())}
                onGraphSelect={(sha) => { void selectGraphCommit(sha).catch(reportError); }}
                onGraphLoadMore={() => { void loadGraph(Math.min(500, graphLimit() + 100)).catch(reportError); }}
                onGraphRefresh={() => { void loadGraph(graphLimit()).catch(reportError); }}
                onGraphResize={(height) => graphHeight.set(clampSize(height, GRAPH_MIN, GRAPH_MAX))} />
            </View>
            <If when={sidebar() === "agents"}>
              {structuredAgentsAvailable() ? (
                <AgentSidebar
                  store={structuredAgents}
                  root={workspace()?.root ?? ""}
                  connected={connectionState() === "connected"}
                  onScope={setAgentScope}
                  onOpenInWorkspace={(root, id) => { void openAgentInWorkspace(root, id); }}
                  onSessionMenu={(id, at) => {
                    void Menu.popup([
                      { label: t("agent.open"), onSelect: () => { clearCenterOverlays(); structuredAgents.openSession(id); } },
                      { label: t("agent.openToSide"), onSelect: () => openAgentToSide(id) },
                    ], at).catch(reportError);
                  }}
                  onSettings={() => openSettings("daemon", "agents")}
                  onShowChat={clearCenterOverlays}
                  terminal={(menu) => (
                    <AgentsPanel menu={menu} names={configuredAgents(daemonConfig().json)} sessions={agents.sessions()}
                      selected={agents.selected()?.id ?? null} busy={agents.busy() || connectionState() !== "connected"}
                      notice={agents.notice()}
                      onStart={agents.start} onSelect={agents.show} onClose={agents.close}
                      onRefresh={agents.load} onSettings={() => openSettings("daemon", "agents")} />
                  )}
                />
              ) : (
                <AgentsPanel names={configuredAgents(daemonConfig().json)} sessions={agents.sessions()}
                  selected={agents.selected()?.id ?? null} busy={agents.busy() || connectionState() !== "connected"}
                  notice={agents.notice()}
                  onStart={agents.start} onSelect={agents.show} onClose={agents.close}
                  onRefresh={agents.load} onSettings={() => openSettings("daemon", "agents")} />
              )}
            </If>
            <View style={{ flex: 1, minHeight: 0, display: sidebar() === "tours" ? "flex" : "none" }}>
              <ToursPanel
                tours={codeTours()}
                activeId={activeTour()?.id ?? null}
                activeStep={activeTour()?.step ?? 0}
                onStart={startTour}
                onPrevious={() => moveTour(-1)}
                onNext={() => moveTour(1)}
                onStop={() => activeTour.set(null)}
                onOpenFile={(path, location) => openFile(path, location).then(() => {})}
                onError={reportError}
              />
            </View>
            <View style={{ flex: 1, minHeight: 0, display: sidebar() === "search" ? "flex" : "none" }}>
              <Each of={[workspaceGeneration()]} key={(generation) => generation}>
                {() => (
                  <SearchPanel
                    connected={() => connectionState() === "connected"}
                    focusSeq={searchFocusSeq}
                    openWithReplace={searchWithReplace}
                    knownRevisions={() => editor.knownRevisions()}
                    onOpenMatch={(location) => openFile(location.path, location)}
                    onPreviewReplace={(next) => {
                      searchReplacePreview.set(next);
                    }}
                    onError={reportError}
                  />
                )}
              </Each>
            </View>
          </View>
            </ResizablePanel>
            <ResizablePanel>
              <ResizablePanelGroup
                axis="vertical"
                handleAccessibilityLabel="Resize terminal"
                handleClass={RESIZE_HANDLE_CLASS}
                style={{ flex: 1, minWidth: 0, minHeight: 0 }}
              >
                <ResizablePanel>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <If when={workspaceTrust()?.choice === "blocked"}>
              <View testID="workspace-trust" style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.warningBg, borderBottomWidth: 1, borderColor: colors.border }}>
                <Text testID="workspace-trust-status" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
                  {workspaceTrust()!.choice === "blocked"
                    ? "This workspace is blocked. Terminals and project tools stay off."
                    : "This workspace is restricted. Project tools stay off."}
                  {workspaceTrust()!.environment !== "none" ? ` Detected ${workspaceTrust()!.environment}.` : ""}
                </Text>
                <Button testID="workspace-trust-trust" accessibilityLabel="Trust workspace" onPress={() => { void setWorkspaceTrust("trusted").catch(reportError); }} style={{ paddingHorizontal: space.cozy, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}>
                  <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Trust</Text>
                </Button>
                <Button testID="workspace-trust-restrict" accessibilityLabel="Restrict workspace" onPress={() => { void setWorkspaceTrust("restricted").catch(reportError); }} style={{ paddingHorizontal: space.cozy, paddingVertical: space.tight, borderRadius: radius.base }}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Restrict</Text>
                </Button>
                <Button testID="workspace-trust-block" accessibilityLabel="Block workspace" onPress={() => { void setWorkspaceTrust("blocked").catch(reportError); }} style={{ paddingHorizontal: space.cozy, paddingVertical: space.tight, borderRadius: radius.base }}>
                  <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>Block</Text>
                </Button>
              </View>
            </If>
            <View style={{ flex: 1, minHeight: 0, display: switchingWorkspace() ? "none" : "flex" }}>
              <Each of={[workspaceGeneration()]} key={(generation) => generation}>
                {() => (
                  <FileEditor editor={editor} folder={folder()} fontSize={() => effective().editorFontSize}
                    onFileAdded={() => { void refreshExplorer().catch(reportError); }}
                    languageToolsEnabled={() => !workspaceTrust() || workspaceTrust()!.choice === "trusted"}
                    liveBaseText={(path) => {
                      const bases = liveBases();
                      return Object.prototype.hasOwnProperty.call(bases, path) ? bases[path] : undefined;
                    }}
                    mergeStages={(path) => {
                      const entry = gitStatus()?.entries.find((item) => item.path === path);
                      if (!entry || !isConflictedGitEntry(entry)) return null;
                      return conflictStages()[path] ?? { base: null, current: null, incoming: null };
                    }}
                    onRevealFolder={(targetFolder) => {
                      switchSidebar("explorer");
                      void navigate(targetFolder);
                    }}
                    onFocusChange={(focused) => editorFocused.set(focused)}
                    onToolsReady={(actions) => { editorToolActions = actions; }}
                    onWorkspaceFilesMutated={() => {
                      if (workspace()) void refreshExplorer().catch(reportError);
                      if (gitStatus() !== null || sidebar() === "git") void runGit(() => loadGitStatus());
                    }}
                    onOpenPalette={(mode) => showPalette(mode)}
                    onStatusChange={(next) => editorStatus.set(next)}
                    clientWaitPaths={clientCommands.waitPaths}
                    packageDecorations={(path, value) => highlighterDecorations(path, value, compileHighlighters(packages(), flattenColorTokens(colors)))}
                    dashboardOpen={() => dashboardPinned() && editor.files().length > 0 && !editor.large()}
                    renderBlock={renderCenterBlock}
                    onOpenPreview={(path) => { void openMarkdownPreview(path, true).catch(reportError); }}
                    paneStyle={() => effective().panes}
                    dashboard={
                      <Dashboard
                        name={activeWorkspaceName()}
                        recent={recentFiles()}
                        commands={workspaceCommands()}
                        tours={codeTours()}
                        trusted={workspaceTrust()?.choice === "trusted"}
                        closable={editor.files().length > 0}
                        onOpenFile={(path) => { void openFile(path); }}
                        onRunCommand={(command) => { void runWorkspaceCommand(command).catch(reportError); }}
                        onStartTour={startTour}
                        onShortcut={openDashboardShortcut}
                        onClose={() => dashboardPinned.set(false)}
                      />
                    }
                    onError={reportError} />
                )}
              </Each>
            </View>
          </View>
                </ResizablePanel>
                <ResizablePanel
                  visible={!panelHidden()}
                  size={terminalOpen() ? terminalHeight() : TERMINAL_COLLAPSED}
                  minSize={terminalOpen() ? TERMINAL_MIN : TERMINAL_COLLAPSED}
                  maxSize={terminalOpen() ? TERMINAL_MAX : TERMINAL_COLLAPSED}
                  fixed
                  onResize={(event) => {
                    if (!terminalOpen()) return;
                    const size = readResizeSize(event);
                    if (size !== null) terminalHeight.set(clampSize(size, TERMINAL_MIN, TERMINAL_MAX));
                  }}
                >
            <Each of={[workspaceGeneration()]} key={(generation) => generation}>
              {() => (
                <TerminalPane fontSize={() => effective().terminalFontSize}
                  connected={() => connectionState() === "connected"}
                  restored={restored} savedTerminals={savedTerminals} onLayout={terminalLayout.set}
                  savedScrollback={() => initialTerminalScrollback}
                  onScrollback={terminalScrollback.set}
                  onCaptureChange={terminalCapture.set}
                  onOpenChange={(open) => terminalOpen.set(open)}
                  agent={agents.selected()} agentAnswer={agents.answer()}
                  onAgentTranscript={agents.rememberAnswer} onInsertAnswer={insertAgentAnswer}
                  onHideAgent={() => agents.selected.set(null)}
                  onFocusChange={(focused) => terminalFocused.set(focused)}
                  onActivity={recordActivity}
                  onSessions={panelTerminals.set}
                  onMoveToDock={moveTerminalToDock}
                  onDirectory={followDirectory} onError={reportError} onActionsReady={(actions) => { terminalActions = actions; }}
                  onFile={(location) => openFile(location.path, location)} />
              )}
            </Each>
                </ResizablePanel>
              </ResizablePanelGroup>
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
        <View
          testID="status-bar"
          style={{
            height: layout.statusBarHeight,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: space.snug,
            backgroundColor: colors.surface,
            borderTopWidth: 1,
            borderColor: colors.border,
          }}
        >
          {/* The left side is about the workspace. */}
          <View style={{ flexDirection: "row", alignItems: "center", height: "100%" }}>
            <StatusItem
              testID="status-host"
              label={`${workspace()?.host || t("status.local")} · ${connectionLabel()}`}
              icon={workspace()?.host ? "server" : "laptop"}
              color={connectionState() === "connected" ? colors.muted : connectionColor()}
              textID="connection-status"
              background={connectionState() === "connected" ? undefined : connectionState() === "stopped" ? colors.destructiveBg : colors.warningBg}
              text={connectionState() === "connected" ? workspace()?.host ?? "" : [workspace()?.host, connectionLabel()].filter(Boolean).join(": ")}
              onPress={() => projectMenuOpen.set(true)}
            />
            <If when={connectionState() === "reconnecting" || connectionState() === "stopped"}>
              <StatusItem testID="reconnect-now" icon="refresh-cw" color={colors.primary}
                label={connectionState() === "stopped" ? t("status.startServer") : t("status.reconnectNow")}
                onPress={() => void triggerManualReconnect()} />
            </If>
            <If when={devcontainerWorkspaceKind(workspace()?.host, workspace() !== null) === "container" || devcontainerDetection()?.found === true}>
              <StatusItem testID="status-devcontainer" icon="package"
                label={devcontainerWorkspaceKind(workspace()?.host, workspace() !== null) === "container"
                  ? t("status.container", { name: devcontainerLink()?.name || containerIdFromHost(workspace()?.host) || "" })
                  : t("status.devContainer")}
                text={devcontainerLink()?.name ?? ""}
                onPress={devcontainerWorkspaceKind(workspace()?.host, workspace() !== null) === "container" ? undefined : () => { void runDevcontainerCommand("reopen"); }} />
            </If>
            <If when={workspaceTrust() && workspaceTrust()!.choice !== "trusted"}>
              <StatusItem testID="status-trust" icon="shield-alert" color={colors.warning} background={colors.warningBg} hasPopup
                label={t(workspaceTrust()!.choice === "blocked" ? "trust.blockedLabel" : "trust.restrictedLabel")}
                text={t(workspaceTrust()!.choice === "blocked" ? "trust.blocked" : "trust.restricted")}
                onPress={openTrustMenu} />
            </If>
            <If when={gitStatus()?.repo}>
              <StatusItem testID="status-branch" icon="git-branch"
                label={`${t("status.gitBranch", { branch: gitStatus()!.branch || "HEAD" })}${gitStatus()!.entries.length ? `, ${gitStatus()!.entries.length} changed` : ""}`}
                text={(gitStatus()!.branch || "HEAD") + (gitStatus()!.entries.length ? "*" : "")}
                onPress={() => switchSidebar("git")} />
              <StatusItem testID="status-sync" hasPopup icon="refresh-cw"
                label={t("status.sync", { behind: workspaceDashboardGit().behind ?? 0, ahead: workspaceDashboardGit().ahead ?? 0 })}
                text={workspaceDashboardGit().ahead || workspaceDashboardGit().behind ? `${workspaceDashboardGit().behind ?? 0}↓ ${workspaceDashboardGit().ahead ?? 0}↑` : ""}
                onPress={openSyncMenu} />
            </If>
            <StatusItem testID="status-problems"
              label={t("status.problemsAccessible", { counts: problemSummary() })}
              more={[
                { icon: "circle-x", text: String(editorStatus().errorCount), color: editorStatus().errorCount ? colors.destructive : undefined },
                { icon: "triangle-alert", text: String(editorStatus().warningCount), color: editorStatus().warningCount ? colors.warning : undefined },
              ]}
              onPress={() => editorToolActions?.toggleProblems()} />
            <If when={ports().length}>
              <StatusItem testID="status-ports" icon="link" textID="status-ports-text" text={String(ports().length)}
                label={ports().length === 1 ? t("ports.one", { port: String(ports()[0]!.port) }) : t("ports.many", { count: String(ports().length) })}
                onPress={togglePorts} />
            </If>
            <If when={effective().uiZoom !== 100 || effective().contentZoom !== 100}>
              <StatusItem testID="status-zoom" icon="search" label={t("status.resetZoom")}
                text={effective().contentZoom !== 100 ? `${effective().contentZoom}%` : t("status.uiZoom", { percent: effective().uiZoom })}
                onPress={() => runCommandById("zoom-reset")} />
            </If>
            <If when={organizeImportsStatus()}>
              <Text testID="status-organize-imports" accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: fontSize.sm, paddingHorizontal: space.cozy, ...rtlLabel }}>
                {organizeImportsStatus()}
              </Text>
            </If>
          </View>
          {/* The right side is about the file on screen. */}
          <View style={{ flexDirection: "row", alignItems: "center", height: "100%" }}>
            <If when={extrasStatus("default", (editor.bookmarks()[editor.selected() ?? ""] ?? []).length > 0, editor.recording(), editor.macro().length) !== ""}>
              <StatusItem testID="editor-extras-status" label={t("status.extras")}
                text={extrasStatus("default", (editor.bookmarks()[editor.selected() ?? ""] ?? []).length > 0, editor.recording(), editor.macro().length)} />
            </If>
            <If when={editor.foldCount() > 0}>
              <StatusItem testID="status-folds" label="Folded regions" text={t("status.folded", { count: editor.foldCount() })} />
            </If>
            <If when={editor.viewReadOnly()}>
              <StatusItem testID="status-view-readonly" label={t("status.readOnlyView")} text={t("status.readOnlyView")} onPress={() => runCommandById("editor-toggle-readonly")} />
            </If>
            <If when={editor.active() && editorStatus().cursor && !isBlockPath(editor.selected() ?? "")}>
              <Popover
                open={goToLineOpen()}
                onOpenChange={({ open }) => goToLineOpen.set(open)}
                placement="top"
                align="end"
                offset={4}
                popupStyle={popoverStyle({ width: 180 })}
                trigger={<StatusItem testID="status-cursor" label={t("status.goToLine")} text={cursorLabel()} onPress={() => goToLineOpen.set(true)} />}
              >
                <Input testID="go-to-line" autoFocus value={goToLineText()} placeholder={t("status.goToLineHint")}
                  autoCorrect={false} autoCapitalize="none"
                  onChange={({ value }) => goToLineText.set(value)} onSubmit={goToTypedLine} style={styles.compactInput} />
              </Popover>
              <If when={indentationLabel()}>
                <StatusItem testID="status-indentation" label={t("status.indentation")} text={indentationLabel()} />
              </If>
              <StatusItem testID="status-encoding" hasPopup label={t("status.encoding")} text={encodingLabel(editor.active()!.encoding, editor.active()!.bom)} onPress={openEncodingMenu} />
              <StatusItem testID="status-eol" hasPopup label={t("status.lineEnding")} text={eolLabel(editor.active()!.eol)} onPress={openEolMenu} />
            </If>
            <If when={workspaceTrust()?.environment && workspaceTrust()!.environment !== "none" && workspaceTrust()!.choice === "trusted"}>
              <StatusItem testID="workspace-env" label={t("status.environment")} text={workspaceTrust()!.environment} />
            </If>
            <StatusItem testID="status-lsp" icon="braces" textID="status-lsp-summary"
              label={`${t("status.languageServers")}: ${lspSummary()}`}
              iconColor={editorStatus().lspErrorCount || editorStatus().lspInstallErrorCount ? colors.destructive
                : editorStatus().lspInstallingCount || editorStatus().lspRestartingCount ? colors.warning : colors.muted}
              text={editorStatus().lspErrorCount || editorStatus().lspInstallErrorCount || editorStatus().lspInstallingCount || editorStatus().lspRestartingCount ? lspSummary() : ""}
              onPress={() => editorToolActions?.toggleServers()} />
            <If when={editor.active() && editorStatus().language && !isBlockPath(editor.selected() ?? "")}>
              <StatusItem testID="status-language" label={t("status.language")} text={editorStatus().language ?? ""} onPress={() => showPalette("languages")} />
            </If>
            <StatusItem testID="status-activity" textID="status-activity-count" icon="bell"
              label={attentionCount(activityItems()) ? t("activity.waiting", { count: attentionCount(activityItems()) }) : t("activity.title")}
              color={attentionCount(activityItems()) ? colors.warning : colors.muted}
              text={attentionCount(activityItems()) ? String(attentionCount(activityItems())) : ""}
              onPress={toggleActivity} />
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
