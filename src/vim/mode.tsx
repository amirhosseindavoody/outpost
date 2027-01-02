// Vim keys in the editor. Outside insert mode an unseen view beside the editor
// has the keyboard, so that no key types; the engine works out what each key
// does, and what it did is put into the editor as one edit and one selection.
// In insert mode the editor has the keyboard itself, with completions and all.
import { Clipboard, effect, keymap, signal, Text, untracked, View, type KeyEvent, type ViewRef } from "nsh";
import type { EditorDecoration, EditorPosition, EditorSelection } from "nsh/base";
import type { FileEditorState } from "../FileEditor";
import { useHost } from "../host";
import { colors, font, fontSize, space } from "../theme";
import { createShared, createVim, difference, type Mode, type Vim, type VimAction, type WindowCommand } from "./engine";
import { lineOf } from "./text";
import { px } from "../uiScale";

const NAMES: Record<Mode, string> = { normal: "NORMAL", insert: "INSERT", replace: "REPLACE", visual: "VISUAL", visualLine: "V-LINE", visualBlock: "V-BLOCK" };
/** Matches of the last search that are marked. */
const MOST_MARKED = 1000;

export function positionOf(text: string, offset: number): EditorPosition {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  return { line: lineOf(text, offset), column: offset - start };
}

export function offsetOf(text: string, position: EditorPosition): number {
  let start = 0;
  for (let i = 0; i < position.line; i++) {
    const next = text.indexOf("\n", start);
    if (next < 0) return text.length;
    start = next + 1;
  }
  const end = text.indexOf("\n", start);
  return Math.min(start + position.column, end < 0 ? text.length : end);
}

/** The key as the engine names it, or null for one that is no command (a modifier alone, F5). */
export function keyName({ key, modifiers }: Pick<KeyEvent, "key" | "modifiers">): string | null {
  if (modifiers.platform || key === "Unidentified" || key === "Dead") return null;
  if ([...key].length === 1) {
    // AltGr can arrive as Control and Alt together, with the character it makes.
    if (modifiers.altGraph || (modifiers.control && modifiers.alt)) return key;
    return modifiers.control ? `C-${key.toLowerCase()}` : modifiers.alt ? null : key;
  }
  return /^(Escape|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Left|Right|Up|Down))$/.test(key) ? key : null;
}

const same = (a: readonly EditorSelection[], b: readonly EditorSelection[]) => a.length === b.length && a.every((item, index) => {
  const other = b[index]!;
  return item.anchor.line === other.anchor.line && item.anchor.column === other.anchor.column && item.head.line === other.head.line && item.head.column === other.head.column;
});

type Pane = {
  vim: Vim;
  view: ViewRef | undefined;
  /** The text the editor has, or will have once it took what was sent. */
  shown: string;
  /** The text the open file had when it was last looked at. */
  known: string;
  /** Texts sent to the editor that it hasn't answered with yet. */
  sent: string[];
  /** The selection last sent, until the editor answers with it or the time is up. */
  aimed: { selections: EditorSelection[]; until: number } | null;
  lines: { first: number; last: number };
  waiting: string[];
  busy: boolean;
};

export function createVimMode(options: {
  editor: FileEditorState;
  enabled: () => boolean;
  run: (command: WindowCommand, path: string) => void;
  open: (path: string) => void;
  onError: (failure: unknown) => void;
}) {
  const { editor } = options;
  const workspaceHost = useHost();
  const panes = new Map<string, Pane>();
  const shared = createShared();
  let clipboard = "";
  /** The file whose keys come here, outside insert mode. */
  const holding = signal<string | null>(null);
  /** The file whose editor has the keyboard. */
  const typing = signal<string | null>(null);
  const changes = signal(0);
  const touch = () => changes.set(untracked(changes) + 1);

  const valueOf = (path: string) => editor.files().find((file) => file.path === path)?.value ?? "";
  const refOf = (path: string) => editor.refs.get(path);

  function paneOf(path: string): Pane {
    const known = panes.get(path);
    if (known) return known;
    const pane: Pane = {
      vim: createVim({
        shared,
        clipboard: () => clipboard,
        view: () => pane.lines,
        indent: () => {
          const spaces = /\n( +)\S/.exec(pane.shown)?.[1]?.length;
          return /\n\t/.test(pane.shown) && !spaces ? "\t" : " ".repeat(spaces && spaces <= 8 ? spaces : 4);
        },
        readOnly: () => Boolean(editor.files().find((file) => file.path === path)?.readOnly) || editor.viewReadOnly(path),
      }),
      view: undefined, shown: untracked(() => valueOf(path)), known: untracked(() => valueOf(path)), sent: [], aimed: null, lines: { first: 0, last: 0 }, waiting: [], busy: false,
    };
    panes.set(path, pane);
    follow(pane, untracked(() => editor.selections(path)));
    pane.vim.reset();
    return pane;
  }

  /** Takes over a text and selection that come from the editor. */
  function follow(pane: Pane, selections: readonly EditorSelection[]) {
    const last = selections[selections.length - 1];
    const [anchor, caret] = last ? [offsetOf(pane.shown, last.anchor), offsetOf(pane.shown, last.head)] : [0, 0];
    pane.vim.sync({ text: pane.shown, anchor, caret });
    touch();
  }

  async function lookAtLines(path: string, pane: Pane) {
    const range = await refOf(path)?.visibleRange();
    if (range) pane.lines = { first: range.start.line, last: Math.max(range.start.line, range.end.line) };
  }

  /** Puts what the engine has into the editor. */
  function show(path: string, pane: Pane, was: Mode) {
    const ref = refOf(path);
    const state = pane.vim.state();
    if (!ref) return;
    if (state.text !== pane.shown) {
      const { start, removed, text } = difference(pane.shown, state.text);
      ref.edit([{ range: { start: positionOf(pane.shown, start), end: positionOf(pane.shown, start + removed) }, text }]);
      pane.shown = state.text;
      pane.sent.push(state.text);
    }
    const spans = state.block?.map((span) => ({ anchor: span.start, head: span.end })) ?? [state.selection];
    const selections = spans.map((span) => ({ anchor: positionOf(state.text, span.anchor), head: positionOf(state.text, span.head) }));
    pane.aimed = { selections, until: Date.now() + 250 };
    ref.setSelections(selections);
    for (const action of pane.vim.takeActions()) perform(path, pane, action);
    if (state.mode === "insert" && was !== "insert") ref.focus();
    touch();
  }

  function perform(path: string, pane: Pane, action: VimAction) {
    const ref = refOf(path)!;
    switch (action.do) {
      case "scroll": {
        const at = positionOf(pane.shown, pane.vim.state().caret);
        if (action.to === "center") ref.revealPosition(at, true);
        else ref.revealLineAtTop(action.to === "top" ? at.line : Math.max(0, at.line - (pane.lines.last - pane.lines.first) + 1));
        break;
      }
      case "scrollLines": ref.revealLineAtTop(Math.max(0, pane.lines.first + action.lines)); break;
      case "copy": {
        clipboard = action.text;
        void Clipboard.writeText(action.text).catch(options.onError);
        break;
      }
      case "comment": {
        ref.setSelections([{ anchor: positionOf(pane.shown, action.from), head: positionOf(pane.shown, action.to) }]);
        pane.aimed = null;
        ref.run("toggleComment");
        ref.run("singleSelection");
        break;
      }
      case "open": options.open(action.path); break;
      case "wrap": if (editor.wrap(path) !== action.on) void editor.toggleWrap().catch(options.onError); break;
      case "run": options.run(action.command, path); break;
    }
  }

  function press(path: string, key: string) {
    const pane = paneOf(path);
    pane.waiting.push(key);
    if (!pane.busy) void work(path, pane).catch(options.onError);
  }

  /** Handles the keys in turn. Most need nothing first, and are done at once. */
  async function work(path: string, pane: Pane) {
    pane.busy = true;
    try {
      for (let key = pane.waiting.shift(); key !== undefined; key = pane.waiting.shift()) {
        const { mode, pending, prompt } = pane.vim.state();
        if (!prompt && mode !== "insert") {
          if (/^(H|M|L|C-[dufbey]|Page(Up|Down))$/.test(key) || /z$/.test(pending)) await lookAtLines(path, pane);
          if (/"[+*]\d*$/.test(pending)) clipboard = await Clipboard.readText().catch(() => clipboard);
        }
        pane.vim.press(key);
        show(path, pane, mode);
      }
    } finally {
      pane.busy = false;
    }
  }

  /** Escape in the editor: the keyboard goes back to the commands at once, and what was typed is read. */
  async function leaveInsert(path: string) {
    const pane = paneOf(path);
    const ref = refOf(path);
    if (!ref || pane.busy) return;
    pane.busy = true;
    pane.view?.focus();
    try {
      ref.hideCompletions();
      const [text, selections] = await Promise.all([ref.value(), ref.selections()]);
      pane.shown = text;
      pane.sent = [];
      const head = selections[selections.length - 1]?.head;
      pane.vim.escape({ text, caret: head ? offsetOf(text, head) : 0 });
      show(path, pane, "insert");
    } finally {
      pane.busy = false;
    }
    if (pane.waiting.length) await work(path, pane);
  }

  effect(() => {
    const path = typing();
    if (!path || !options.enabled() || !workspaceHost.shown()) return;
    const leave = () => { void leaveInsert(path).catch(options.onError); };
    return keymap.bind({ escape: leave, "ctrl+[": leave }, { when: "always", overFocused: true });
  });

  // Text that comes from elsewhere: formatting, a reload, an agent.
  effect(() => {
    const files = editor.files();
    if (!options.enabled()) {
      panes.clear();
      return;
    }
    for (const [path, pane] of panes) {
      const file = files.find((item) => item.path === path);
      if (!file) {
        panes.delete(path);
        continue;
      }
      // The file changes too when the workspace took a text: its value is then an old one, until the editor reports.
      if (file.value === pane.known) continue;
      pane.known = file.value;
      const answered = pane.sent.lastIndexOf(file.value);
      if (answered >= 0) pane.sent.splice(0, answered + 1);
      else if (file.value !== pane.shown && pane.vim.state().mode !== "insert") {
        pane.shown = file.value;
        pane.sent = [];
        untracked(() => follow(pane, editor.selections(path)));
      }
    }
  });

  const current = () => {
    changes();
    const path = editor.selected();
    return options.enabled() && path && refOf(path) ? panes.get(path)?.vim.state() : undefined;
  };

  return {
    /** The editor got the keyboard: outside insert mode it goes to the commands. */
    focused(path: string) {
      if (!options.enabled()) return;
      const pane = paneOf(path);
      if (pane.vim.state().mode === "insert") typing.set(path);
      else pane.view?.focus();
    },
    /** The editor lost the keyboard: whether the file still has it, for its commands. */
    blurred(path: string) {
      if (typing() === path) typing.set(null);
      return holding() !== null;
    },
    selected(path: string, selections: readonly EditorSelection[]) {
      const pane = options.enabled() ? panes.get(path) : undefined;
      if (!pane || pane.vim.state().mode === "insert") return;
      if (pane.aimed) {
        const { selections: aimed, until } = pane.aimed;
        if (same(aimed, selections)) pane.aimed = null;
        if (!pane.aimed || Date.now() < until) return;
      }
      follow(pane, selections);
    },
    /** The view that takes the keys, beside the editor of `path`. */
    keys: (path: string, onFocusChange?: (focused: boolean) => void) => (
      <If when={options.enabled()}>
        <View testID={"vim-keys-" + path} focusable captureKeys="all" accessibilityLabel="Vim"
          ref={(view) => { paneOf(path).view = view; }}
          onFocusIn={() => { holding.set(path); onFocusChange?.(true); }}
          onFocusOut={() => { if (holding() === path) holding.set(null); onFocusChange?.(typing() !== null); }}
          onKeyDown={(event) => {
            const key = keyName(event);
            if (key) press(path, key);
          }}
          style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1 }} />
      </If>
    ),
    /** What is typed after `:` or `/`, or what the last command said. */
    line: (path: string) => (
      <If when={path === editor.selected() && (current()?.prompt || current()?.message)}>
        <View testID="vim-line" style={{ height: px(24), justifyContent: "center", paddingHorizontal: space.comfy, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.background }}>
          <Text class="truncate" style={{ color: current()?.prompt ? colors.foreground : colors.muted, fontFamily: font.mono, fontSize: fontSize.sm }}>
            {current()?.prompt ? `${current()!.prompt!.kind}${current()!.prompt!.text}▏` : current()?.message ?? ""}
          </Text>
        </View>
      </If>
    ),
    decorations(path: string, value: string): EditorDecoration[] {
      changes();
      const pane = options.enabled() ? panes.get(path) : undefined;
      const state = pane?.vim.state();
      if (!state || state.text !== value) return [];
      const items: EditorDecoration[] = [];
      if (state.highlight) {
        const pattern = new RegExp(state.highlight.source, state.highlight.flags);
        for (let match = pattern.exec(value); match && items.length < MOST_MARKED; match = pattern.exec(value)) {
          if (match[0] === "") pattern.lastIndex++;
          else if (!match[0].includes("\n")) {
            // The caret's own colors would mix with these, so its character is left out.
            const end = match.index + match[0].length;
            const cut = state.caret >= match.index && state.caret < end;
            for (const [from, to] of cut ? [[match.index, state.caret], [state.caret + 1, end]] : [[match.index, end]]) {
              if (from! < to!) items.push({ range: { start: positionOf(value, from!), end: positionOf(value, to!) }, style: { backgroundColor: colors.warningBg } });
            }
          }
        }
      }
      if (state.mode !== "insert" && holding() === path) {
        const at = positionOf(value, state.caret);
        const block = { backgroundColor: colors.foreground, color: colors.background };
        const ch = value[state.caret];
        if (ch === undefined || ch === "\n") items.push({ range: { start: at, end: at }, label: " ", labelStyle: block });
        else {
          const width = value.codePointAt(state.caret)! > 0xffff ? 2 : 1;
          items.push({ range: { start: at, end: { line: at.line, column: at.column + width } }, style: block });
        }
      }
      return items;
    },
    /** For the status bar: the mode, the keys of a command so far, and the macro being recorded. */
    status(): string {
      const state = current();
      return state ? [NAMES[state.mode], state.pending, state.recording && `@${state.recording}`].filter(Boolean).join(" ") : "";
    },
  };
}

export type VimMode = ReturnType<typeof createVimMode>;
