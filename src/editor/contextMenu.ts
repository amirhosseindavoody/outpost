// The menu a right-click in the text opens.
import type { Point } from "nsh";
import { Menu } from "nsh/desktop";
import type { FileEditorState } from "../FileEditor";
import { t } from "../i18n";
import type { createLanguageTools } from "../LanguageTools";
import type { ColorTools } from "./ColorPanel";

type Around = {
  editor: FileEditorState;
  tools: ReturnType<typeof createLanguageTools>;
  colorTools?: ColorTools;
  perform: (action: Promise<void>) => void;
  onOpenPalette?: (mode: "documentSymbols" | "workspaceSymbols") => void;
  onError: (error: unknown) => void;
};

export function openEditorMenu(around: Around, path: string, position: { line: number; column: number }, at: Point) {
  void Menu.popup([
    { label: "Fold", onSelect: () => around.editor.runCommand("fold", path) },
    { label: "Unfold", onSelect: () => around.editor.runCommand("unfold", path) },
    { label: "Toggle Line Comment", onSelect: () => around.editor.runCommand("toggleComment", path) },
    { label: "Add Cursor Above", onSelect: () => around.editor.runCommand("addCaretAbove", path) },
    { label: "Add Cursor Below", onSelect: () => around.editor.runCommand("addCaretBelow", path) },
    { label: "Select Next Occurrence", onSelect: () => around.editor.runCommand("selectNextOccurrence", path) },
    { type: "separator" },
    { label: "Find in File...", onSelect: () => { void around.editor.openFind("find"); } },
    { label: "Replace in File...", onSelect: () => { void around.editor.openFind("replace"); } },
    { label: "Query Replace...", onSelect: () => { void around.editor.openFind("queryReplace"); } },
    { type: "separator" },
    { label: t("command.goToDefinition"), onSelect: () => { void around.tools.goToDefinitionAt(path, position); } },
    { label: "Find References", onSelect: () => { void around.tools.findLocations("references", path, position); } },
    { label: "Go to Implementation", onSelect: () => { void around.tools.findLocations("implementation", path, position); } },
    { type: "separator" },
    ...(around.colorTools?.canChange(path, position) ? [{ label: t("color.change"), onSelect: () => around.perform(around.colorTools!.pick(path, position)) }] : []),
    { label: "Rename Symbol...", onSelect: () => { void around.tools.startRename(path, position); } },
    { label: t("lsp.codeActionsMenu"), onSelect: () => { void around.tools.requestCodeActionsAt(path, position, { origin: at, size: { width: 1, height: 1 } }); } },
    { type: "separator" },
    { label: "Go to Symbol in Editor...", onSelect: () => around.onOpenPalette?.("documentSymbols") },
    { label: "Go to Symbol in Workspace...", onSelect: () => around.onOpenPalette?.("workspaceSymbols") },
    { type: "separator" },
    { label: "Back", disabled: !around.editor.nav.canGoBack(), onSelect: () => around.perform(around.editor.goBack()) },
    { label: "Forward", disabled: !around.editor.nav.canGoForward(), onSelect: () => around.perform(around.editor.goForward()) },
  ], at).catch(around.onError);
}
