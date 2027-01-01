/** What the palette's and the shortcuts' commands about the open file do. */
import type { FileEditorState } from "../FileEditor";
import type { SymbolPaletteItem } from "../CommandPalette";
import type { CommandHandler } from "./commands";

/** What the open editor's language tools can do. */
export type EditorTools = {
  toggleProblems: () => void;
  toggleServers: () => void;
  problems: (path: string) => { message: string; severity?: string; source?: string | null; range: { start: { line: number } } }[];
  showHover: () => Promise<void>;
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
};

export function editorCommands(
  editor: FileEditorState,
  tools: () => EditorTools | undefined,
  reportError: (error: unknown) => void,
): Record<string, CommandHandler> {
  return {
    "editor-find": () => editor.openFind("find"),
    "editor-replace": () => editor.openFind("replace"),
    "editor-query-replace": () => editor.openFind("queryReplace"),
    "save": () => editor.save(),
    "save-all": editor.saveAll,
    "new-untitled": () => editor.newUntitled(),
    "format": () => editor.format(),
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
    "rename": () => tools()?.renameSymbol(),
    "code-actions": () => tools()?.showCodeActions(),
    "signature-help": () => tools()?.showSignatureHelp(),
    "references": () => tools()?.findReferences(),
    "definition": () => tools()?.goToDefinition(),
    "implementation": () => tools()?.findImplementations(),
    "navigate-back": () => editor.goBack(),
    "navigate-forward": () => editor.goForward(),
    "problems": () => tools()?.toggleProblems(),
    "lsp-servers": () => tools()?.toggleServers(),
    "lsp-restart": () => tools()?.restartLanguageServers(),
    "wrap": editor.toggleWrap,
    "pin-tab": () => editor.togglePin(),
    "editor-split-right": () => editor.split("right"),
    "editor-split-down": () => editor.split("bottom"),
    "close-other-tabs": () => editor.closeBulk("others"),
    "close-tabs-right": () => editor.closeBulk("right"),
    "close-saved-tabs": () => editor.closeBulk("saved"),
    "close-all-tabs": () => editor.closeBulk("all"),
  };
}
