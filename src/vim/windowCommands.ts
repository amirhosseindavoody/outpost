// What Vim's window commands do in outpost: most run a command of the palette.
import type { FileEditorState } from "../FileEditor";
import { collectNodePanels, findGroupForPanel } from "../dockLayout";
import type { createLanguageTools } from "../LanguageTools";
import type { WindowCommand } from "./engine";

const PALETTE: Partial<Record<WindowCommand, string>> = {
  saveAll: "save-all", closeAll: "close-all-tabs", splitRight: "editor-split-right", splitDown: "editor-split-down", definition: "definition", usages: "references",
  rename: "rename", actions: "code-actions", format: "format", back: "navigate-back", forward: "navigate-forward",
};

export function runWindowCommand(command: WindowCommand, path: string, { editor, palette, problems, hover }: {
  editor: FileEditorState;
  palette: (id: string) => void;
  /** The lines with problems of a file, from 0. */
  problems: (path: string) => number[];
  hover: () => void;
}): void | Promise<void> {
  const id = PALETTE[command];
  if (id) {
    palette(id);
    return;
  }
  const ref = editor.refs.get(path);
  const line = (editor.cursors()[path]?.line ?? 1) - 1;
  const center = editor.dockLayout()?.center;
  switch (command) {
    case "save": return editor.save(path);
    case "saveClose": return editor.save(path).then(() => editor.close(path));
    case "close": editor.close(path); return;
    case "closeAnyway":
      editor.close(path);
      // Only a file with changes is still there, and asks.
      if (editor.closing() === path) return editor.closeDraft("discard");
      return;
    case "nextTab": case "previousTab": {
      const panels = (center && findGroupForPanel(center, path)?.panels) ?? [];
      const step = command === "nextTab" ? 1 : -1;
      const next = panels[(panels.indexOf(path) + step + panels.length) % panels.length];
      if (next && next !== path) editor.select(next);
      return;
    }
    case "nextPane": {
      const groups = new Map<string, string>();
      for (const panel of center ? collectNodePanels(center) : []) {
        const group = findGroupForPanel(center!, panel);
        if (group) groups.set(group.panels.join("\n"), group.panels[group.activeIndex] ?? panel);
      }
      const shown = [...groups.values()];
      const next = shown[(shown.indexOf(path) + 1) % shown.length];
      if (next && next !== path) editor.select(next);
      return;
    }
    case "nextProblem": case "previousProblem": {
      const lines = [...new Set(problems(path))].sort((a, b) => a - b);
      const next = command === "nextProblem" ? lines.find((item) => item > line) ?? lines[0] : lines.filter((item) => item < line).pop() ?? lines[lines.length - 1];
      if (next !== undefined) ref?.goToLine(next);
      return;
    }
    case "hover": hover(); return;
    case "fold": ref?.fold(line); return;
    case "unfold": ref?.unfold(line); return;
    case "toggleFold": {
      const folded = editor.savedFolds(path).some((fold) => fold.startLine === line);
      if (folded) ref?.unfold(line);
      else ref?.fold(line);
      return;
    }
    case "foldAll": ref?.run("foldAll"); return;
    case "unfoldAll": ref?.run("unfoldAll"); return;
  }
}

/** Shows what the language server says of the name at the caret, as resting the pointer on it does. */
export async function hoverAtCaret(editor: FileEditorState, tools: Pick<ReturnType<typeof createLanguageTools>, "items" | "hover">) {
  const path = editor.selected();
  const ref = path ? editor.refs.get(path) : undefined;
  const position = (await ref?.selections())?.slice(-1)[0]?.head;
  const caret = await ref?.caretBounds();
  if (!path || !position || !caret) return;
  const diagnostics = tools.items(path).filter(({ range }) => range.start.line === position.line && range.start.column <= position.column && range.end.column >= position.column);
  await tools.hover(path, { position, diagnostics, pageBounds: caret.pageBounds });
}
