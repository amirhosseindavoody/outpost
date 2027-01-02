import { keymap } from "nsh";
import type { KeybindingContext, KeybindingRule } from "./settings";

export type KeyAction =
  | "quickOpen"
  | "commands"
  | "search"
  | "replaceInFiles"
  | "settings"
  | "save"
  | "saveAll"
  | "newUntitled"
  | "format"
  | "rename"
  | "signatureHelp"
  | "references"
  | "implementation"
  | "documentSymbols"
  | "workspaceSymbols"
  | "navigateBack"
  | "navigateForward"
  | "find"
  | "replace"
  | "queryReplace"
  | "findNext"
  | "findPrevious"
  | "explorer"
  | "sourceControl"
  | "toggleSecondSidebar"
  | "toggleWrap"
  | "toggleMarkdownPreview"
  | "pinTab"
  | "splitEditorRight"
  | "splitEditorDown"
  | "closeOtherTabs"
  | "closeTabsToRight"
  | "closeSavedTabs"
  | "closeAllTabs"
  | "newTerminal"
  | "splitTerminal"
  | "splitTerminalDown"
  | "refreshExplorer"
  | "gitRefresh"
  | "openFolder"
  | "workspaceNext"
  | "workspacePrevious"
  | "zoomIn"
  | "zoomOut"
  | "zoomWindowIn"
  | "zoomWindowOut"
  | "zoomReset";

export const ACTION_META: Array<{ id: KeyAction; label: string }> = [
  { id: "quickOpen", label: "Quick open" },
  { id: "commands", label: "Command palette" },
  { id: "search", label: "Search in files" },
  { id: "replaceInFiles", label: "Replace in files" },
  { id: "settings", label: "Open settings" },
  { id: "save", label: "Save file" },
  { id: "saveAll", label: "Save all files" },
  { id: "newUntitled", label: "New untitled file" },
  { id: "format", label: "Format document" },
  { id: "rename", label: "Rename symbol" },
  { id: "signatureHelp", label: "Show signature help" },
  { id: "references", label: "Find references" },
  { id: "implementation", label: "Go to implementation" },
  { id: "documentSymbols", label: "Go to symbol in editor" },
  { id: "workspaceSymbols", label: "Go to symbol in workspace" },
  { id: "navigateBack", label: "Navigate back" },
  { id: "navigateForward", label: "Navigate forward" },
  { id: "find", label: "Find in file" },
  { id: "replace", label: "Replace in file" },
  { id: "queryReplace", label: "Query replace in file" },
  { id: "findNext", label: "Find next match" },
  { id: "findPrevious", label: "Find previous match" },
  { id: "explorer", label: "Show Explorer" },
  { id: "sourceControl", label: "Show Source Control" },
  { id: "toggleSecondSidebar", label: "Toggle second sidebar" },
  { id: "toggleWrap", label: "Toggle word wrap" },
  { id: "toggleMarkdownPreview", label: "Toggle Markdown preview" },
  { id: "pinTab", label: "Pin or unpin tab" },
  { id: "splitEditorRight", label: "Split editor right" },
  { id: "splitEditorDown", label: "Split editor down" },
  { id: "closeOtherTabs", label: "Close other tabs" },
  { id: "closeTabsToRight", label: "Close tabs to the right" },
  { id: "closeSavedTabs", label: "Close saved tabs" },
  { id: "closeAllTabs", label: "Close all tabs" },
  { id: "newTerminal", label: "New terminal" },
  { id: "splitTerminal", label: "Split terminal right" },
  { id: "splitTerminalDown", label: "Split terminal down" },
  { id: "refreshExplorer", label: "Refresh explorer" },
  { id: "gitRefresh", label: "Refresh Source Control" },
  { id: "openFolder", label: "Workspace: Open a folder" },
  { id: "workspaceNext", label: "Workspace: Next" },
  { id: "workspacePrevious", label: "Workspace: Previous" },
  { id: "zoomIn", label: "Zoom in: editor and preview" },
  { id: "zoomOut", label: "Zoom out: editor and preview" },
  { id: "zoomWindowIn", label: "Zoom in: whole window" },
  { id: "zoomWindowOut", label: "Zoom out: whole window" },
  { id: "zoomReset", label: "Reset zoom" },
];

export const ACTION_LABELS: Record<string, string> = Object.fromEntries(
  ACTION_META.map((entry) => [entry.id, entry.label]),
);

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "mod+p", action: "quickOpen", context: "global" },
  { key: "mod+shift+p", action: "commands", context: "global" },
  { key: "mod+shift+f", action: "search", context: "global" },
  { key: "mod+shift+r", action: "replaceInFiles", context: "global" },
  { key: "mod+,", action: "settings", context: "global" },
  { key: "mod+s", action: "save", context: "global" },
  { key: "mod+shift+s", action: "saveAll", context: "global" },
  { key: "mod+n", action: "newUntitled", context: "global" },
  { key: "mod+b", action: "explorer", context: "global" },
  { key: "mod+shift+g", action: "sourceControl", context: "global" },
  { key: "mod+alt+b", action: "toggleSecondSidebar", context: "global" },
  { key: "mod+shift+m", action: "toggleMarkdownPreview", context: "global" },
  { key: "alt+z", action: "toggleWrap", context: "editor" },
  { key: "alt+shift+f", action: "format", context: "editor" },
  { key: "f2", action: "rename", context: "editor" },
  { key: "mod+shift+space", action: "signatureHelp", context: "editor" },
  { key: "shift+f12", action: "references", context: "editor" },
  { key: "mod+f12", action: "implementation", context: "editor" },
  { key: "mod+shift+o", action: "documentSymbols", context: "editor" },
  { key: "mod+t", action: "workspaceSymbols", context: "global" },
  { key: "alt+[", action: "navigateBack", context: "global" },
  { key: "alt+]", action: "navigateForward", context: "global" },
  { key: "mod+f", action: "find", context: "editor" },
  { key: "mod+alt+f", action: "replace", context: "editor" },
  { key: "mod+shift+h", action: "queryReplace", context: "editor" },
  { key: "f3", action: "findNext", context: "editor" },
  { key: "shift+f3", action: "findPrevious", context: "editor" },
  { key: "ctrl+shift+t", action: "newTerminal", context: "terminal" },
  { key: "mod+o", action: "openFolder", context: "global" },
  // Programs in a terminal use Ctrl+O themselves.
  { key: "ctrl+o", action: null, context: "terminal" },
  { key: "ctrl+alt+pagedown", action: "workspaceNext", context: "global" },
  { key: "ctrl+alt+pageup", action: "workspacePrevious", context: "global" },
  // The plus key is the one with `=`, so Shift tells the two zooms apart.
  { key: "mod+=", action: "zoomIn", context: "global" },
  { key: "mod+-", action: "zoomOut", context: "global" },
  { key: "mod+shift+=", action: "zoomWindowIn", context: "global" },
  { key: "mod+shift+-", action: "zoomWindowOut", context: "global" },
  { key: "mod+0", action: "zoomReset", context: "global" },
];

const MODIFIER_ORDER = ["mod", "cmd", "ctrl", "alt", "shift"];

export function normalizeKeystroke(key: string): string {
  const parts = key
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part === "cmdorctrl" ? "mod" : part));
  if (parts.length <= 1) return parts[0] ?? "";
  const main = parts[parts.length - 1]!;
  const mods = Array.from(new Set(parts.slice(0, -1))).sort((a, b) => {
    const ia = MODIFIER_ORDER.indexOf(a);
    const ib = MODIFIER_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return [...mods, main].join("+");
}

/** The keystroke as menus write it here (`Ctrl+K`, `⌘K`), or its text when it isn't one. */
export function keystrokeLabel(key: string): string {
  try {
    return keymap.label(normalizeKeystroke(key));
  } catch {
    return key;
  }
}

/**
 * What two rules for the same keys have in common: `mod+k` and `ctrl+k` are
 * one keystroke on Linux and Windows, `mod+k` and `cmd+k` on macOS.
 */
export function keystrokeId(key: string): string {
  const normalized = normalizeKeystroke(key);
  return normalized && keystrokeLabel(normalized).toLowerCase();
}

/** A recorded keystroke (`ctrl+k`) as outpost writes it: with `mod` where that is the same key. */
export function recordedKeystroke(recorded: string): string {
  const normalized = normalizeKeystroke(recorded);
  for (const modifier of ["ctrl", "cmd"]) {
    const parts = normalized.split("+");
    if (!parts.includes(modifier) || parts.length < 2) continue;
    const portable = normalizeKeystroke(parts.map((part) => (part === modifier ? "mod" : part)).join("+"));
    if (keystrokeId(portable) === keystrokeId(normalized)) return portable;
  }
  return normalized;
}

export function usesModifierOrFunctionKey(key: string): boolean {
  const parts = normalizeKeystroke(key).split("+").filter(Boolean);
  const main = parts[parts.length - 1] ?? "";
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(main)) return true;
  if (parts.length > 1) {
    return parts.slice(0, -1).some((mod) => mod !== "shift");
  }
  return false;
}

export type EffectiveBinding = {
  key: string;
  action: string;
};

export function resolveBindingsForContext(
  userRules: KeybindingRule[],
  focusContext: KeybindingContext,
): EffectiveBinding[] {
  type Slot = { key: string; global?: string | null; local?: string | null };
  const slots = (rules: ReadonlyArray<KeybindingRule>) => {
    const byKey = new Map<string, Slot>();
    for (const rule of rules) {
      const key = normalizeKeystroke(rule.key);
      if (!key) continue;
      const context = rule.context ?? "global";
      const slot: Slot = { ...byKey.get(keystrokeId(key)), key };
      if (context === "global") slot.global = rule.action;
      else if (context === focusContext) slot.local = rule.action;
      byKey.set(keystrokeId(key), slot);
    }
    return byKey;
  };
  const defaults = slots(DEFAULT_KEYBINDINGS);
  const users = slots(userRules);

  const bindings: EffectiveBinding[] = [];
  for (const id of new Set([...defaults.keys(), ...users.keys()])) {
    const userSlot = users.get(id);
    const defaultSlot = defaults.get(id);
    const key = (userSlot ?? defaultSlot)!.key;
    let action: string | null | undefined;
    if (focusContext !== "global" && userSlot && "local" in userSlot) {
      action = userSlot.local;
    } else if (userSlot && "global" in userSlot) {
      action = userSlot.global;
    } else if (focusContext !== "global" && defaultSlot && "local" in defaultSlot) {
      action = defaultSlot.local;
    } else if (defaultSlot && "global" in defaultSlot) {
      action = defaultSlot.global;
    }
    if (typeof action === "string" && action.length > 0) {
      bindings.push({ key, action });
    }
  }
  return bindings;
}

export function shortcutForAction(
  userRules: KeybindingRule[],
  action: KeyAction,
  focusContext: KeybindingContext,
): string | undefined {
  const active = resolveBindingsForContext(userRules, focusContext);
  const match = active.find((binding) => binding.action === action);
  if (match) return keymap.label(match.key);
  const contextual = DEFAULT_KEYBINDINGS.find(
    (rule) => rule.action === action && (!rule.context || rule.context === "global" || rule.context === focusContext),
  );
  if (!contextual) return undefined;
  const stillBound = resolveBindingsForContext(userRules, contextual.context ?? "global")
    .find((binding) => binding.action === action);
  return stillBound ? keymap.label(stillBound.key) : undefined;
}
