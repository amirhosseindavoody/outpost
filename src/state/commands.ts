// Every built-in action, in one table: the palette lists it, a shortcut finds
// its key here, and an agent or extension can name it by id. App.tsx supplies
// what each one does (`handlers`); the lists that come from elsewhere (editor
// commands, packages, workspace commands) go in at their `slot`.
import type { Command } from "../CommandPalette";
import type { IconName } from "../Icon";
import { localizeCommand, t } from "../i18n";
import type { KeyAction } from "../keybindings";

export interface CommandSpec {
  id: string;
  /** English title: the palette matches it in every display language. */
  label: string;
  /** Translation key, for a title i18n does not find by its English text. */
  labelKey?: string;
  /** The palette's grouping, shown beside the title. */
  group: string;
  icon: IconName;
  /** The keybinding that runs it, from the user's keybindings. */
  key?: KeyAction;
  /** A fixed shortcut to show, for keys the keybindings table does not own. */
  keyText?: string;
}

export interface CommandSlot {
  slot: CommandSlotName;
}

export type CommandSlotName = "devcontainer" | "editorActions" | "emacs" | "packages" | "workspaceCommands";

export type CommandHandler = () => void | Promise<void>;

export const COMMANDS: ReadonlyArray<CommandSpec | CommandSlot> = [
  { id: "quick-open", label: "Quick open", group: "Navigation", icon: "folder-open", key: "quickOpen" },
  { id: "search", label: "Search in files", group: "Search", icon: "search" },
  { id: "workspace-search", label: "Search in workspace", group: "Search", icon: "search", key: "search" },
  { id: "workspace-replace", label: "Replace in files", group: "Search", icon: "search", key: "replaceInFiles" },
  { id: "search-place", label: "Search: Move between the sidebar and a dialog", labelKey: "command.searchPlace", group: "Search", icon: "search" },
  { id: "editor-find", label: "Find in file", group: "Search", icon: "search", key: "find" },
  { id: "editor-replace", label: "Replace in file", group: "Search", icon: "search", key: "replace" },
  { id: "editor-query-replace", label: "Query replace in file", group: "Search", icon: "search", key: "queryReplace" },
  { id: "settings", label: "Open Settings", group: "Preferences", icon: "settings", key: "settings" },
  { slot: "devcontainer" },
  { id: "server-status", label: "Server status", group: "Daemon", icon: "server" },
  { id: "server-stop", label: "Stop server", group: "Daemon", icon: "server" },
  { id: "server-restart", label: "Restart server", group: "Daemon", icon: "refresh-cw" },
  { id: "daemon-reload", label: "Reload daemon config", group: "Daemon", icon: "refresh-cw" },
  { id: "save", label: "Save file", group: "File", icon: "save", key: "save" },
  { id: "save-all", label: "Save all files", group: "File", icon: "save", key: "saveAll" },
  { id: "new-untitled", label: "New untitled file", group: "File", icon: "file-plus", key: "newUntitled" },
  { id: "format", label: "Format Document", group: "Editor", icon: "sparkles", key: "format" },
  { id: "organize-imports", label: "Organize Imports", group: "Editor", icon: "sparkles" },
  { slot: "editorActions" },
  { id: "editor-bookmark", label: "Toggle bookmark", group: "Editor", icon: "pin" },
  { id: "editor-bookmark-next", label: "Next bookmark", group: "Editor", icon: "chevron-down" },
  { id: "editor-bookmark-previous", label: "Previous bookmark", group: "Editor", icon: "chevron-up" },
  { id: "editor-macro-start", label: "Start macro recording", group: "Editor", icon: "code" },
  { id: "editor-macro-stop", label: "Stop macro recording", group: "Editor", icon: "code" },
  { id: "editor-macro-play", label: "Play macro", group: "Editor", icon: "code" },
  { slot: "emacs" },
  { id: "toggle-vim", label: "Vim: Turn Vim keys on or off", labelKey: "command.vim", group: "Editor", icon: "code" },
  { id: "editor-toggle-whitespace", label: "Toggle whitespace", group: "Editor", icon: "eye" },
  { id: "editor-toggle-guides", label: "Toggle indent guides", group: "Editor", icon: "code" },
  { id: "editor-toggle-active-line", label: "Toggle current line highlight", group: "Editor", icon: "code" },
  { id: "editor-toggle-ruler", label: "Toggle ruler at column 80", group: "Editor", icon: "columns-2" },
  { id: "editor-toggle-readonly", label: "Toggle read-only view", group: "Editor", icon: "eye" },
  { id: "editor-reload-utf8", label: "Reload as UTF-8", group: "Encoding", icon: "file-text" },
  { id: "editor-reload-utf16le", label: "Reload as UTF-16 LE", group: "Encoding", icon: "file-text" },
  { id: "editor-reload-utf16be", label: "Reload as UTF-16 BE", group: "Encoding", icon: "file-text" },
  { id: "editor-reload-latin1", label: "Reload as Latin-1", group: "Encoding", icon: "file-text" },
  { id: "editor-save-utf8", label: "Save as UTF-8", group: "Encoding", icon: "save" },
  { id: "editor-save-utf8-bom", label: "Save as UTF-8 with BOM", group: "Encoding", icon: "save" },
  { id: "editor-save-utf16le", label: "Save as UTF-16 LE", group: "Encoding", icon: "save" },
  { id: "editor-save-utf16be", label: "Save as UTF-16 BE", group: "Encoding", icon: "save" },
  { id: "editor-save-latin1", label: "Save as Latin-1", group: "Encoding", icon: "save" },
  { id: "editor-eol-lf", label: "Set line ending to LF", group: "Encoding", icon: "file-text" },
  { id: "editor-eol-crlf", label: "Set line ending to CRLF", group: "Encoding", icon: "file-text" },
  { id: "editor-eol-cr", label: "Set line ending to CR", group: "Encoding", icon: "file-text" },
  { id: "rename", label: "Rename symbol", group: "Editor", icon: "pencil", key: "rename" },
  { id: "code-actions", label: "Show code actions", group: "Editor", icon: "sparkles", keyText: "Ctrl+." },
  { id: "signature-help", label: "Show signature help", group: "Editor", icon: "info", key: "signatureHelp" },
  { id: "references", label: "Find references", group: "Navigation", icon: "search", key: "references" },
  { id: "definition", label: "Go to Definition", group: "Navigation", icon: "code", keyText: "F12" },
  { id: "implementation", label: "Go to implementation", group: "Navigation", icon: "code", key: "implementation" },
  { id: "document-symbols", label: "Go to symbol in editor", group: "Navigation", icon: "code", key: "documentSymbols" },
  { id: "workspace-symbols", label: "Go to symbol in workspace", group: "Navigation", icon: "search", key: "workspaceSymbols" },
  { id: "navigate-back", label: "Navigate back", group: "Navigation", icon: "chevron-left", key: "navigateBack" },
  { id: "navigate-forward", label: "Navigate forward", group: "Navigation", icon: "chevron-right", key: "navigateForward" },
  { id: "problems", label: "Toggle Problems", group: "Diagnostics", icon: "circle-alert" },
  { id: "lsp-servers", label: "Language servers", group: "LSP", icon: "server" },
  { id: "lsp-restart", label: "Restart language server", group: "LSP", icon: "refresh-cw" },
  { id: "wrap", label: "Toggle word wrap", group: "Editor", icon: "wrap-text", key: "toggleWrap" },
  { id: "markdown-preview", label: "Toggle Markdown preview", group: "Markdown", icon: "eye", key: "toggleMarkdownPreview" },
  { id: "markdown-split", label: "Open Markdown preview to the side", group: "Markdown", icon: "columns-2" },
  { id: "markdown-contents", label: "Toggle Markdown contents", group: "Markdown", icon: "list-checks" },
  { id: "zoom-content-in", label: "Increase content zoom", group: "Appearance", icon: "chevron-up", key: "zoomIn" },
  { id: "zoom-content-out", label: "Decrease content zoom", group: "Appearance", icon: "chevron-down", key: "zoomOut" },
  { id: "zoom-ui-in", label: "Increase UI zoom", group: "Appearance", icon: "chevron-up", key: "zoomWindowIn" },
  { id: "zoom-ui-out", label: "Decrease UI zoom", group: "Appearance", icon: "chevron-down", key: "zoomWindowOut" },
  { id: "zoom-reset", label: "Reset zoom", group: "Appearance", icon: "rotate-ccw", key: "zoomReset" },
  { id: "select-theme", label: "Select Theme", group: "Appearance", icon: "sparkles" },
  { id: "select-display-language", label: "Select Display Language", group: "Appearance", icon: "map" },
  { id: "change-language-mode", label: "Change Language Mode", group: "Editor", icon: "code" },
  { id: "pin-tab", label: "Pin or unpin tab", group: "Tabs", icon: "pin", key: "pinTab" },
  { id: "editor-split-right", label: "Split editor right", group: "Tabs", icon: "columns-2", key: "splitEditorRight" },
  { id: "editor-split-down", label: "Split editor down", group: "Tabs", icon: "rows-2", key: "splitEditorDown" },
  { id: "close-other-tabs", label: "Close other tabs", group: "Tabs", icon: "x", key: "closeOtherTabs" },
  { id: "close-tabs-right", label: "Close tabs to the right", group: "Tabs", icon: "x", key: "closeTabsToRight" },
  { id: "close-saved-tabs", label: "Close saved tabs", group: "Tabs", icon: "x", key: "closeSavedTabs" },
  { id: "close-all-tabs", label: "Close all tabs", group: "Tabs", icon: "x", key: "closeAllTabs" },
  { slot: "packages" },
  { id: "packages", label: "Show Packages", group: "Packages", icon: "package" },
  { id: "run-current-file", label: "Run: Current file", labelKey: "command.runFile", group: "Run", icon: "play" },
  { id: "new-run-configuration", label: "Run: New configuration", labelKey: "command.runNew", group: "Run", icon: "plus" },
  { id: "open-run-configurations", label: "Run: Open the configurations file", labelKey: "command.runOpen", group: "Run", icon: "file-text" },
  { slot: "workspaceCommands" },
  { id: "terminal", label: "New terminal", group: "Terminal", icon: "terminal", key: "newTerminal" },
  { id: "terminal-split-right", label: "Split terminal right", group: "Terminal", icon: "columns-2", key: "splitTerminal" },
  { id: "terminal-split-down", label: "Split terminal down", group: "Terminal", icon: "rows-2", key: "splitTerminalDown" },
  { id: "terminal-find", label: "Find in terminal scrollback", group: "Terminal", icon: "search" },
  { id: "terminal-capture", label: "Toggle terminal keyboard capture", group: "Terminal", icon: "terminal" },
  { id: "terminal-send", label: "Send terminal selection", group: "Terminal", icon: "terminal" },
  { id: "terminal-follow", label: "Toggle terminal output follow", group: "Terminal", icon: "chevrons-up-down" },
  { id: "terminal-restart", label: "Restart terminal", group: "Terminal", icon: "rotate-ccw" },
  { id: "refresh", label: "Refresh explorer", group: "Explorer", icon: "refresh-cw", key: "refreshExplorer" },
  { id: "explorer-cut", label: "Cut explorer selection", group: "Explorer", icon: "arrow-left-right" },
  { id: "explorer-paste", label: "Paste explorer cut", group: "Explorer", icon: "save" },
  { id: "new-explorer", label: "Open a new explorer", group: "Explorer", icon: "folder-open" },
  { id: "open-host", label: "Open another workspace beside this one", group: "Explorer", icon: "server" },
  { id: "reveal-active-file", label: "Reveal active file", group: "Explorer", icon: "folder-open" },
  { id: "open-with", label: "Open active file with…", labelKey: "command.openActiveWith", group: "Editor", icon: "files" },
  { id: "filter-explorer", label: "Filter explorer", group: "Explorer", icon: "filter" },
  { id: "explorer", label: "Show Explorer", group: "View", icon: "files", key: "explorer" },
  { id: "source-control", label: "Show Source Control", group: "View", icon: "git-branch", key: "sourceControl" },
  { id: "agents", label: "Show Agents", group: "View", icon: "bot" },
  { id: "workspaces", label: "Show Workspaces", labelKey: "command.showWorkspaces", group: "View", icon: "layers" },
  { id: "toggle-second-sidebar", label: "Toggle second sidebar", labelKey: "command.toggleSecondSidebar", group: "View", icon: "panel-right", key: "toggleSecondSidebar" },
  { id: "reset-views", label: "Reset the places of the views", labelKey: "command.resetViews", group: "View", icon: "rotate-ccw" },
  { id: "tours-open", label: "Tours: Open", group: "Tours", icon: "map" },
  { id: "dashboard-open", label: "Dashboard: Open", group: "View", icon: "command" },
  { id: "ask-agent", label: "Ask agent", group: "Agents", icon: "bot" },
  { id: "insert-answer", label: "Insert answer", group: "Agents", icon: "bot" },
  { id: "git-refresh", label: "Refresh Source Control", group: "Git", icon: "refresh-cw", key: "gitRefresh" },
  { id: "git-switch", label: "Git: Switch branch", labelKey: "command.switchBranch", group: "Git", icon: "git-branch" },
  { id: "git-changes", label: "Git: Open all changes", labelKey: "command.gitChanges", group: "Git", icon: "file-diff" },
  { id: "pick-color", label: "Change the color at the cursor", labelKey: "command.pickColor", group: "Editor", icon: "pencil" },
  { id: "toggle-inlay-hints", label: "LSP: Show or hide type and parameter hints", labelKey: "command.inlayHints", group: "LSP", icon: "text-select" },
  { id: "git-blame", label: "Git: Show or hide who wrote each line", labelKey: "command.blame", group: "Git", icon: "git-commit-horizontal" },
  { id: "git-new-worktree", label: "Git: New worktree", group: "Git", icon: "git-branch" },
  { id: "open-folder", label: "Workspace: Open a folder", group: "Workspaces", icon: "folder-open", key: "openFolder" },
  { id: "add-machine", label: "Workspace: Add a machine", group: "Workspaces", icon: "server" },
  { id: "workspace-next", label: "Workspace: Next", group: "Workspaces", icon: "chevron-down", key: "workspaceNext" },
  { id: "workspace-previous", label: "Workspace: Previous", group: "Workspaces", icon: "chevron-up", key: "workspacePrevious" },
  { id: "git-pull", label: "Git: Pull", group: "Git", icon: "download" },
  { id: "git-push", label: "Git: Push", group: "Git", icon: "upload" },
  { id: "git-history", label: "Git: Show history", group: "Git", icon: "history" },
  { id: "git-file-history", label: "Git: Show file history", group: "Git", icon: "history" },
  { id: "check-updates", label: "Updates: Look for a new version", labelKey: "command.checkUpdates", group: "Preferences", icon: "download" },
  { id: "install-command", label: "Terminal command: Install outpost", labelKey: "command.installCommand", group: "Preferences", icon: "terminal" },
  { id: "whats-new", label: "Updates: Show what's new in this version", labelKey: "command.whatsNew", group: "Preferences", icon: "info" },
  { id: "welcome", label: "Preferences: Set up theme, language and parts", labelKey: "command.welcome", group: "Preferences", icon: "sparkles" },
];

export const COMMAND_SPECS: readonly CommandSpec[] = COMMANDS.filter((entry): entry is CommandSpec => "id" in entry);

const byId = new Map(COMMAND_SPECS.map((spec) => [spec.id, spec]));

export function commandSpec(id: string): CommandSpec | undefined {
  return byId.get(id);
}

/** The command a key runs. */
export function commandForKey(action: string): CommandSpec | undefined {
  return COMMAND_SPECS.find((spec) => spec.key === action);
}

export interface CommandContext {
  shortcut: (action: KeyAction) => string | undefined;
  handlers: Record<string, CommandHandler>;
  /** A group to show in place of the table's, for commands whose note depends on state. */
  detail?: Record<string, string>;
  disabled?: Record<string, boolean>;
  /** Whether a group shows, for the parts of outpost that are turned off. */
  groupOn?: (group: string) => boolean;
  slots: Partial<Record<CommandSlotName, Command[]>>;
}

/** The palette's commands, in the table's order, translated. A spec with no handler is left out. */
export function buildCommands(context: CommandContext): Command[] {
  const list: Command[] = [];
  for (const entry of COMMANDS) {
    if ("slot" in entry) {
      list.push(...(context.slots[entry.slot] ?? []));
      continue;
    }
    const run = context.handlers[entry.id];
    if (!run || context.groupOn?.(entry.group) === false) continue;
    const command: Command = {
      id: entry.id,
      label: entry.labelKey ? t(entry.labelKey) : entry.label,
      english: entry.labelKey ? entry.label : undefined,
      detail: context.detail?.[entry.id] ?? entry.group,
      icon: entry.icon,
      shortcut: entry.key ? context.shortcut(entry.key) : entry.keyText,
      disabled: context.disabled?.[entry.id],
      run,
    };
    list.push(command);
  }
  return list.map(localizeCommand);
}
