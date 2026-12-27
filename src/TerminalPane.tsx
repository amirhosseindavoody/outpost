import { Clipboard, OffscreenCanvas, Scroll, Text, View, cleanup, effect, fontScale, keymap, platform, signal } from "nsh";
import { Menu } from "nsh/desktop";
import type { Modifiers, MouseButton, Point, WheelEvent } from "nsh";
import { Button, Input, Terminal, type TerminalRef } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { isDisconnectError, type TerminalAxis, type TerminalLayout } from "./session";
import { scanTerminalOsc, type OscAction } from "./terminalOsc";
import type { Activity } from "./state/activity";
import {
  findInScrollback,
  lastScrollbackLine,
  matchLabel,
  plainTerminalText,
  resumeLine,
  retainScrollback,
  stepMatch,
  type ResumeCommand,
  type SavedTerminalScrollback,
  type ScrollPolicy,
} from "./terminalScroll";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { colors, font as themeFont, fontSize, layout, radius, space, styles, terminalColors } from "./theme";

export type FileLocation = { path: string; line?: number; column?: number };

export type PtySession = {
  id: string;
  command: string;
  agent: string | null;
  status?: "running" | "exited";
  exit_code?: number | null;
};

export function agentStatusText(session: PtySession): string {
  if (session.status === "exited") {
    return typeof session.exit_code === "number" ? `Exited ${session.exit_code}` : "Exited";
  }
  return "Running";
}
type ShellPane = { key: number; tabs: PtySession[]; active: string | null };
type TerminalUpdate = { text: string; eof: boolean; dropped: number; cwd: string; offset?: number };
type Size = { rows: number; cols: number };
/** How long one pushed-output read waits before the pane asks again. */
const streamWaitMs = 15000;

function hasPtyStream(): boolean {
  return typeof WorkspaceHost.ptyStreamNext === "function"
    && typeof WorkspaceHost.ptyStreamSend === "function"
    && typeof WorkspaceHost.ptyStreamClose === "function";
}
export type TerminalMouseMode = 0 | 1000 | 1002 | 1003;
export type TerminalMouseEncoding = "x10" | "utf8" | "sgr";

export type TerminalModeState = {
  bracketedPaste: boolean;
  altScreen: boolean;
  appCursor: boolean;
  mouseMode: TerminalMouseMode;
  mouseEncoding: TerminalMouseEncoding;
  alternateScroll: boolean;
  inSyncUpdate: boolean;
};

const font = themeFont.mono;
const defaultFontSize = 13;
const scrollbackLines = 4000;
const syncTimeoutMs = 150;
const maxSyncBufferChars = 256 * 1024;
const buttonStyle = { paddingHorizontal: space.base, paddingVertical: space.cozy, borderRadius: radius.base };
/** Space between the panel edge and the first terminal cell, so column 1 is not clipped. Mouse positions subtract it. */
const terminalInset = { x: space.base, y: space.snug };
/** Windows terminals paste with Ctrl+V; elsewhere Ctrl+V stays the shell's literal-next key. */
const pasteKeys = platform.os === "windows" ? ["ctrl+shift+v", "ctrl+v"] : ["ctrl+shift+v"];
const buttonText = { color: colors.primary, fontSize: fontSize.sm };

export function createTerminalModeState(): TerminalModeState {
  return {
    bracketedPaste: false,
    altScreen: false,
    appCursor: false,
    mouseMode: 0,
    mouseEncoding: "x10",
    alternateScroll: true,
    inSyncUpdate: false,
  };
}

export function applyTerminalModeSequence(state: TerminalModeState, sequence: string) {
  if (sequence === "\x1bc") {
    Object.assign(state, createTerminalModeState());
    return;
  }
  const match = /^\x1b\[\?([\d;]+)([hl])$/.exec(sequence);
  if (!match) return;
  const enable = match[2] === "h";
  for (const rawCode of match[1].split(";")) {
    switch (Number(rawCode)) {
      case 1:
        state.appCursor = enable;
        break;
      case 47:
      case 1047:
      case 1049:
        state.altScreen = enable;
        break;
      case 1000:
        if (enable) state.mouseMode = 1000;
        else if (state.mouseMode === 1000) state.mouseMode = 0;
        break;
      case 1002:
        if (enable) state.mouseMode = 1002;
        else if (state.mouseMode === 1002) state.mouseMode = 0;
        break;
      case 1003:
        if (enable) state.mouseMode = 1003;
        else if (state.mouseMode === 1003) state.mouseMode = 0;
        break;
      case 1005:
        if (enable) state.mouseEncoding = "utf8";
        else if (state.mouseEncoding === "utf8") state.mouseEncoding = "x10";
        break;
      case 1006:
        if (enable) state.mouseEncoding = "sgr";
        else if (state.mouseEncoding === "sgr") state.mouseEncoding = "x10";
        break;
      case 1007:
        state.alternateScroll = enable;
        break;
      case 2004:
        state.bracketedPaste = enable;
        break;
      case 2026:
        state.inSyncUpdate = enable;
        break;
    }
  }
}

export function mouseModifierBits(modifiers: Pick<Modifiers, "shift" | "alt" | "control">): number {
  return (modifiers.shift ? 4 : 0) | (modifiers.alt ? 8 : 0) | (modifiers.control ? 16 : 0);
}

/** A mouse change over a terminal that reports the mouse, by button code (0 left, 1 middle, 2 right). */
export type TerminalMouseStep =
  | { kind: "down"; button: number }
  | { kind: "move"; pressed: number | null }
  | { kind: "up"; button: number };

export type TerminalMouseReport = { code: number; release: boolean; motion: boolean };

/**
 * The reports a mouse change sends in mouse mode `mode` (1000, 1002 or 1003),
 * and the button held after it. nsh 0.9 hears a press only for the primary
 * button (and the secondary through its context menu), so a middle button held
 * down reports its press on its first motion, and a click no press announced
 * reports press and release together on release.
 */
export function terminalMouseReports(
  mode: number,
  held: number | null,
  step: TerminalMouseStep,
): { reports: TerminalMouseReport[]; held: number | null } {
  const reports: TerminalMouseReport[] = [];
  if (step.kind === "down") {
    if (held !== null && held !== step.button) reports.push({ code: held, release: true, motion: false });
    if (held !== step.button) reports.push({ code: step.button, release: false, motion: false });
    return { reports, held: step.button };
  }
  if (step.kind === "move") {
    let next = held;
    if (step.pressed !== null && held === null) {
      reports.push({ code: step.pressed, release: false, motion: false });
      next = step.pressed;
    }
    if (mode === 1003) reports.push({ code: next ?? 3, release: false, motion: true });
    else if (mode === 1002 && next !== null) reports.push({ code: next, release: false, motion: true });
    return { reports, held: next };
  }
  if (held === null) {
    // A primary release without its press (it went down outside) reports nothing.
    if (step.button === 0) return { reports, held };
    reports.push({ code: step.button, release: false, motion: false });
    reports.push({ code: step.button, release: true, motion: false });
    return { reports, held };
  }
  reports.push({ code: held, release: true, motion: false });
  return { reports, held: null };
}

/** How long a primary release waits for drag motion that shows the button is still down. */
const PRIMARY_RELEASE_DELAY_MS = 80;

/** How wide the gutter over the terminal's scrollbar is, which no drag may reach on the alternate screen. */
export const TERMINAL_SCROLLBAR_GUARD = 14;

export function encodeMouseReport(
  encoding: TerminalMouseEncoding,
  buttonCode: number,
  col: number,
  row: number,
  release: boolean,
): string {
  const c = Math.max(1, Math.floor(col));
  const r = Math.max(1, Math.floor(row));
  if (encoding === "sgr") {
    return `\x1b[<${buttonCode};${c};${r}${release ? "m" : "M"}`;
  }
  const encodedButton = release ? (buttonCode & ~3) | 3 : buttonCode;
  if (encoding === "utf8") {
    return `\x1b[M${String.fromCodePoint(32 + encodedButton, 32 + Math.min(2015, c), 32 + Math.min(2015, r))}`;
  }
  if (c > 223 || r > 223 || encodedButton > 223) return "";
  return `\x1b[M${String.fromCharCode(32 + encodedButton, 32 + c, 32 + r)}`;
}

function unwrapOuterDelimiters(raw: string): string {
  let token = raw.trim().replace(/^[<"'`[{]+|[>"'`}]+$/g, "");
  token = token.replace(/^\[(.*)\]$/, "$1").replace(/[,;:]+$/, "");
  if (token.startsWith("(") && token.endsWith(")")) {
    token = token.slice(1, -1);
  } else {
    token = token.replace(/^\(+/, "");
    if (!/\(\d+(?:,\d+)?\)$/.test(token)) {
      token = token.replace(/\)+$/, "");
    }
  }
  token = token.replace(/[\]]+$/, "");
  return token.trim();
}

export function parseTerminalLocation(value: string): FileLocation | undefined {
  let token = unwrapOuterDelimiters(value);
  if (!token) return;

  let path = token;
  let line: number | undefined;
  let column: number | undefined;

  const fragmentMatch = /^(.+?)#L(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?$/.exec(token);
  const parenMatch = fragmentMatch ? null : /^(.+?)\((\d+)(?:,(\d+))?\)$/.exec(token);
  const colonMatch = fragmentMatch || parenMatch ? null : /^(.+?):(\d+)(?::(\d+))?[:.]?$/.exec(token);

  if (fragmentMatch) {
    path = fragmentMatch[1];
    line = Number(fragmentMatch[2]);
    column = fragmentMatch[3] ? Number(fragmentMatch[3]) : undefined;
  } else if (parenMatch) {
    path = parenMatch[1];
    line = Number(parenMatch[2]);
    column = parenMatch[3] ? Number(parenMatch[3]) : undefined;
  } else if (colonMatch) {
    path = colonMatch[1];
    line = Number(colonMatch[2]);
    column = colonMatch[3] ? Number(colonMatch[3]) : undefined;
  } else if (token !== "." && token !== "..") {
    path = token.replace(/([^.])\.+$/, "$1");
  }

  const fileUri = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(path);
  if (fileUri) path = fileUri[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return;

  if (!path || /[\r\n]/.test(path)) return;
  if ([line, column].some((part) => part !== undefined && (!Number.isSafeInteger(part) || part < 1))) return;
  return { path, line, column };
}

export function terminalLocationAt(text: string, index: number): FileLocation | undefined {
  const pattern =
    /"[^"\r\n]+"(?:\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?|(?::\d+){0,2})|'[^'\r\n]+'(?:\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?|(?::\d+){0,2})|[^\s<>"'`]+/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (index >= start && index < start + match[0].length) {
      const unquoted = match[0].replace(/^(["'])(.*?)\1/, "$2");
      return parseTerminalLocation(unquoted);
    }
  }
}

type SessionAction = "find" | "capture" | "send" | "follow" | "mouse";

export function TerminalPane(props: {
  fontSize?: () => number;
  connected?: () => boolean;
  restored?: () => boolean;
  savedTerminals?: () => TerminalLayout | null | undefined;
  savedScrollback?: () => SavedTerminalScrollback[] | undefined;
  onLayout?: (layout: TerminalLayout) => void;
  onScrollback?: (items: SavedTerminalScrollback[]) => void;
  onCaptureChange?: (active: boolean) => void;
  agent?: PtySession | null;
  agentAnswer?: string;
  onAgentTranscript?: (id: string, text: string) => void;
  onInsertAnswer?: () => void;
  onHideAgent?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onDirectory: (cwd: string) => void;
  onFile: (location: FileLocation) => void;
  onError: (failure: unknown) => void;
  onOpenChange?: (open: boolean) => void;
  /** A shell reported what it is doing (OSC 7501). */
  onActivity?: (id: string, activity: Activity, message?: string) => void;
  /** The panel's shells and their titles, whenever they change. */
  onSessions?: (sessions: Array<{ id: string; title: string }>) => void;
  /** The user moved a shell out of the panel, into the editor's dock. */
  onMoveToDock?: (session: PtySession, title: string, scrollback: string, startupLine?: string) => void;
  onActionsReady?: (actions: {
    spawn: () => Promise<void>;
    runLine: (line: string) => Promise<void>;
    /** Opens a shell straight into the dock and runs `line` in it. */
    runInDock: (line: string, title: string) => Promise<void>;
    splitRight: () => Promise<void>;
    splitDown: () => Promise<void>;
    findScrollback: () => void;
    toggleCapture: () => void;
    sendSelection: () => void;
    toggleFollow: () => void;
    restartFocused: () => Promise<void>;
    activate: (id: string) => void;
    /** Takes a shell back from the dock into the panel. */
    adopt: (session: PtySession) => void;
  }) => void;
}) {
  const panes = signal<ShellPane[]>([{ key: 1, tabs: [], active: null }]);
  /** Shells that live in the editor's dock now: the panel leaves them out. */
  const docked = new Set<string>();
  const axis = signal<TerminalAxis>("row");
  const focused = signal<string | null>(null);
  const spawning = signal(false);
  const directories = new Map<string, string>();
  const titles = signal<Record<string, string>>({});
  const records = new Map<string, SavedTerminalScrollback>();
  const replays = new Map<string, string>();
  const initialPolicies = new Map<string, ScrollPolicy>();
  const captureIds = new Set<string>();
  const startupLines = new Map<string, string>();
  /** Resume commands that programs registered in shells the daemon lost. */
  const resumeOffers = signal<Record<string, ResumeCommand>>({});
  const sessionAction = signal<{ id: string; name: SessionAction; nonce: number } | null>(null);
  let publishTimer: number | undefined;
  const closedLocally = new Set<string>();
  const activeInputs = new Set<string>();
  let history: string[] = [];
  let paneKey = 1;
  let placed = false;
  let attachGeneration = 0;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    activeInputs.clear();
    clearTimeout(publishTimer);
  });

  function publishScrollback() {
    clearTimeout(publishTimer);
    publishTimer = setTimeout(() => {
      if (!disposed) props.onScrollback?.([...records.values()]);
    }, 40);
  }

  function rememberRecord(id: string, patch: Partial<SavedTerminalScrollback>) {
    const prev = records.get(id) ?? { id, title: "", cwd: "", policy: "follow" as const, text: "" };
    const next = { ...prev, ...patch, id };
    if (
      records.has(id)
      && prev.title === next.title
      && prev.cwd === next.cwd
      && prev.policy === next.policy
      && prev.text === next.text
      && JSON.stringify(prev.resume ?? null) === JSON.stringify(next.resume ?? null)
    ) return;
    if (!next.resume) delete next.resume;
    records.set(id, next);
    publishScrollback();
  }

  function setInputFocus(id: string, isFocused: boolean) {
    if (isFocused) activeInputs.add(id);
    else activeInputs.delete(id);
    props.onFocusChange?.(activeInputs.size > 0);
  }

  function layoutOf(next = panes(), nextAxis = axis()): TerminalLayout {
    return {
      panes: next.map((pane) => pane.tabs.map((tab) => tab.id)),
      active: next.map((pane) => pane.active),
      axis: nextAxis,
    };
  }

  function touchHistory(id: string) {
    history = history.filter((item) => item !== id);
    history.push(id);
  }

  function mruCandidate(tabs: PtySession[]): string | null {
    for (let i = history.length - 1; i >= 0; i--) {
      if (tabs.some((tab) => tab.id === history[i])) return history[i];
    }
    return tabs[0]?.id ?? null;
  }

  function remember(id: string | null) {
    focused.set(id);
    if (!id) return;
    touchHistory(id);
    props.onHideAgent?.();
    const cwd = directories.get(id);
    if (cwd) props.onDirectory(cwd);
  }

  function activate(id: string) {
    const current = panes();
    const needsSwitch = current.some((pane) => pane.tabs.some((tab) => tab.id === id) && pane.active !== id);
    if (needsSwitch) {
      panes.set(current.map((pane) => (pane.tabs.some((tab) => tab.id === id) ? { ...pane, active: id } : pane)));
    }
    if (focused() !== id || needsSwitch) remember(id);
  }

  function shellSessions(sessions: PtySession[]) {
    const byId = new Map(
      sessions
        .filter((session) => session.agent == null && !closedLocally.has(session.id) && !docked.has(session.id))
        .map((session) => [session.id, session]),
    );
    for (const pane of panes()) {
      for (const tab of pane.tabs) {
        if (!closedLocally.has(tab.id) && !byId.has(tab.id)) byId.set(tab.id, tab);
      }
    }
    return [...byId.values()];
  }

  async function restoreLostShells(saved: TerminalLayout, savedBack: SavedTerminalScrollback[]): Promise<boolean> {
    const oldIds = saved.panes.flat().filter((id) => id);
    if (!oldIds.length) return false;
    spawning.set(true);
    try {
      const spawned: PtySession[] = [];
      const idMap = new Map<string, string>();
      for (const oldId of oldIds) {
        const session = await requestShell();
        if (!session) break;
        idMap.set(oldId, session.id);
        const prior = savedBack.find((item) => item.id === oldId);
        if (prior?.text) {
          replays.set(session.id, `Previous shell ended.\n${prior.text}`);
        }
        if (prior?.title) {
          const nextTitles = { ...titles() };
          nextTitles[session.id] = prior.title;
          titles.set(nextTitles);
        }
        if (prior?.cwd) directories.set(session.id, prior.cwd);
        if (prior?.policy === "hold") initialPolicies.set(session.id, "hold");
        if (prior?.resume) resumeOffers.set({ ...resumeOffers(), [session.id]: prior.resume });
        spawned.push(session);
        rememberRecord(session.id, {
          title: prior?.title ?? "",
          cwd: prior?.cwd ?? "",
          policy: prior?.policy === "hold" ? "hold" : "follow",
          text: prior?.text ? `Previous shell ended.\n${prior.text}` : "",
          resume: prior?.resume,
        });
      }
      if (!spawned.length) return false;
      const remapped: TerminalLayout = {
        axis: saved.axis,
        panes: saved.panes.map((pane) => pane.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id))),
        active: saved.active.map((id) => (id ? idMap.get(id) ?? null : null)),
      };
      placeShells(spawned, remapped);
      const cwd = spawned.map((session) => directories.get(session.id)).find(Boolean);
      if (cwd) props.onDirectory(cwd);
      return true;
    } finally {
      if (!disposed) spawning.set(false);
    }
  }

  function placeShells(shells: PtySession[], saved: TerminalLayout | null | undefined) {
    const byId = new Map(shells.map((shell) => [shell.id, shell]));
    const used = new Set<string>();
    const next: ShellPane[] = [];
    const savedPanes = saved?.panes ?? [];
    for (let index = 0; index < savedPanes.length && next.length < 2; index++) {
      const tabs = savedPanes[index].map((id) => byId.get(id)).filter((shell): shell is PtySession => Boolean(shell));
      if (!tabs.length) continue;
      tabs.forEach((tab) => used.add(tab.id));
      const wanted = saved?.active[index] ?? null;
      next.push({ key: ++paneKey, tabs, active: tabs.some((tab) => tab.id === wanted) ? wanted : tabs[0].id });
    }
    const extra = shells.filter((shell) => !used.has(shell.id));
    if (!next.length) next.push({ key: ++paneKey, tabs: extra, active: extra[0]?.id ?? null });
    else if (extra.length) next[0] = { ...next[0], tabs: [...extra, ...next[0].tabs] };
    axis.set(saved?.axis === "column" ? "column" : "row");
    history = next.flatMap((pane) => pane.tabs.map((tab) => tab.id));
    panes.set(next);
    remember(next.find((pane) => pane.active)?.active ?? null);
  }

  function reconcile(shells: PtySession[]) {
    const byId = new Map(shells.map((shell) => [shell.id, shell]));
    let next = panes()
      .map((pane) => {
        const tabs = pane.tabs.filter((tab) => byId.has(tab.id)).map((tab) => byId.get(tab.id)!);
        return { ...pane, tabs, active: tabs.some((tab) => tab.id === pane.active) ? pane.active : mruCandidate(tabs) };
      })
      .filter((pane) => pane.tabs.length);
    const seen = new Set(next.flatMap((pane) => pane.tabs.map((tab) => tab.id)));
    const extra = shells.filter((shell) => !seen.has(shell.id));
    if (extra.length) {
      if (!next.length) next = [{ key: ++paneKey, tabs: extra, active: extra[0].id }];
      else next[0] = { ...next[0], tabs: [...extra, ...next[0].tabs], active: next[0].active ?? extra[0].id };
      for (const session of extra) touchHistory(session.id);
    }
    if (!next.length) next = [{ key: ++paneKey, tabs: [], active: null }];
    const remainingIds = new Set(next.flatMap((pane) => pane.tabs.map((tab) => tab.id)));
    history = history.filter((id) => remainingIds.has(id));
    panes.set(next);
    if (!next.some((pane) => pane.tabs.some((tab) => tab.id === focused()))) {
      remember(mruCandidate(next.flatMap((pane) => pane.tabs)));
    }
  }

  effect(() => {
    if (!props.connected?.() || props.restored?.() === false) return;
    const generation = ++attachGeneration;
    void (async () => {
      const savedLayout = props.savedTerminals?.() ?? null;
      const savedBack = props.savedScrollback?.() ?? [];
      const sessions: PtySession[] = JSON.parse(await WorkspaceHost.ptyList());
      if (disposed || generation !== attachGeneration) return;
      const shells = shellSessions(sessions);
      if (!placed) {
        placed = true;
        if (!shells.length && savedLayout && await restoreLostShells(savedLayout, savedBack)) return;
        placeShells(shells, savedLayout);
      } else reconcile(shells);
    })().catch((failure) => {
      if (!disposed) props.onError(failure);
    });
  });

  effect(() => {
    const layout = layoutOf();
    if (!placed) return;
    props.onLayout?.(layout);
  });

  function addSession(paneIndex: number, session: PtySession) {
    const current = panes();
    const index = Math.max(0, Math.min(paneIndex, current.length - 1));
    const pane = current[index];
    const next = current.slice();
    next[index] = { ...pane, tabs: [...pane.tabs, session], active: session.id };
    panes.set(next);
    remember(session.id);
  }

  async function requestShell(): Promise<PtySession | undefined> {
    if (props.connected?.() === false) return;
    try {
      const session: PtySession = JSON.parse(await WorkspaceHost.ptySpawn(null, 24, 80));
      if (disposed) {
        await WorkspaceHost.ptyClose(session.id);
        return;
      }
      return session;
    } catch (failure) {
      if (!disposed) props.onError(failure);
    }
  }

  async function createShell() {
    if (spawning()) return;
    spawning.set(true);
    try {
      return await requestShell();
    } finally {
      if (!disposed) spawning.set(false);
    }
  }

  function attachSession(session: PtySession) {
    const index = Math.max(0, panes().findIndex((pane) => pane.active === focused() || pane.tabs.some((tab) => tab.id === focused())));
    addSession(index, session);
  }

  async function spawn() {
    const session = await createShell();
    if (!session) return;
    attachSession(session);
  }

  async function runLine(line: string) {
    const session = await createShell();
    if (!session) throw new Error("Could not open a terminal");
    if (line) startupLines.set(session.id, line);
    attachSession(session);
  }

  async function runInDock(line: string, title: string) {
    const session = await createShell();
    if (!session) throw new Error("Could not open a terminal");
    docked.add(session.id);
    props.onMoveToDock?.(session, title, "", line);
  }

  function focusedId(): string | null {
    return focused();
  }

  function runSessionAction(name: SessionAction) {
    const id = focusedId();
    if (!id) return;
    sessionAction.set({ id, name, nonce: (sessionAction()?.nonce ?? 0) + 1 });
  }

  async function restart(id: string) {
    const session = await createShell();
    if (!session) return;
    const current = panes();
    if (!current.some((pane) => pane.tabs.some((tab) => tab.id === id))) {
      await WorkspaceHost.ptyClose(session.id).catch(() => {});
      return;
    }
    panes.set(current.map((pane) => {
      if (!pane.tabs.some((tab) => tab.id === id)) return pane;
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.id === id ? session : tab)),
        active: pane.active === id ? session.id : pane.active,
      };
    }));
    const resume = records.get(id)?.resume;
    if (resume) {
      resumeOffers.set({ ...resumeOffers(), [session.id]: resume });
      rememberRecord(session.id, { resume });
    }
    if (resumeOffers()[id]) answerResume(id, true);
    directories.delete(id);
    records.delete(id);
    replays.delete(id);
    captureIds.delete(id);
    props.onCaptureChange?.(captureIds.size > 0);
    if (titles()[id]) {
      const nextTitles = { ...titles() };
      delete nextTitles[id];
      titles.set(nextTitles);
    }
    initialPolicies.delete(id);
    closedLocally.add(id);
    if (focused() === id) remember(session.id);
    publishScrollback();
    try {
      await WorkspaceHost.ptyClose(id);
    } catch (failure) {
      // A shell the daemon lost (it restarted) is already gone.
      if (!disposed && !/unknown workspace PTY/.test(String((failure as Error)?.message ?? failure))) props.onError(failure);
    }
  }

  async function split(targetAxis: TerminalAxis = "row") {
    axis.set(targetAxis);
    const session = await createShell();
    if (!session) return;
    const current = panes();
    if (current.length >= 2) {
      const focusedIndex = current.findIndex((pane) => pane.active === focused() || pane.tabs.some((tab) => tab.id === focused()));
      addSession(focusedIndex === 1 ? 0 : 1, session);
    } else {
      panes.set([...current, { key: ++paneKey, tabs: [session], active: session.id }]);
      remember(session.id);
    }
  }

  function moveToSplit() {
    const targetId = focused();
    if (!targetId) return;
    const current = panes();
    const sourceIndex = current.findIndex((pane) => pane.tabs.some((tab) => tab.id === targetId));
    if (sourceIndex < 0) return;
    const tab = current[sourceIndex].tabs.find((item) => item.id === targetId);
    if (!tab) return;

    if (current.length < 2) {
      if (current[sourceIndex].tabs.length < 2) return;
      const remaining = current[sourceIndex].tabs.filter((item) => item.id !== targetId);
      panes.set([
        { ...current[sourceIndex], tabs: remaining, active: mruCandidate(remaining) },
        { key: ++paneKey, tabs: [tab], active: tab.id },
      ]);
      remember(tab.id);
      return;
    }

    const destIndex = sourceIndex === 0 ? 1 : 0;
    const next = current
      .map((pane, idx) => {
        if (idx === sourceIndex) {
          const tabs = pane.tabs.filter((item) => item.id !== targetId);
          return { ...pane, tabs, active: pane.active === targetId ? mruCandidate(tabs) : pane.active };
        }
        return { ...pane, tabs: [...pane.tabs, tab], active: tab.id };
      })
      .filter((pane) => pane.tabs.length > 0);
    panes.set(next);
    remember(tab.id);
  }

  async function close(id: string) {
    closedLocally.add(id);
    directories.delete(id);
    records.delete(id);
    replays.delete(id);
    captureIds.delete(id);
    props.onCaptureChange?.(captureIds.size > 0);
    publishScrollback();
    if (titles()[id]) {
      const nextTitles = { ...titles() };
      delete nextTitles[id];
      titles.set(nextTitles);
    }
    setInputFocus(id, false);
    history = history.filter((item) => item !== id);
    let next = panes()
      .map((pane) => {
        if (!pane.tabs.some((tab) => tab.id === id)) return pane;
        const tabs = pane.tabs.filter((tab) => tab.id !== id);
        return { ...pane, tabs, active: pane.active === id ? mruCandidate(tabs) : pane.active };
      })
      .filter((pane) => pane.tabs.length);
    if (!next.length) next = [{ key: ++paneKey, tabs: [], active: null }];
    panes.set(next);
    if (focused() === id) {
      remember(mruCandidate(next.flatMap((pane) => pane.tabs)));
    }
    if (props.connected && !props.connected()) return;
    try {
      await WorkspaceHost.ptyClose(id);
    } catch (failure) {
      if (!disposed) props.onError(failure);
    }
  }

  /** Moves shell `id` out of the panel without ending it: the dock shows it now. */
  function moveToDock(id: string) {
    const tab = panes().flatMap((pane) => pane.tabs).find((item) => item.id === id);
    if (!tab) return;
    const title = tabLabel(tab);
    docked.add(id);
    setInputFocus(id, false);
    history = history.filter((item) => item !== id);
    let next = panes()
      .map((pane) => {
        if (!pane.tabs.some((item) => item.id === id)) return pane;
        const tabs = pane.tabs.filter((item) => item.id !== id);
        return { ...pane, tabs, active: pane.active === id ? mruCandidate(tabs) : pane.active };
      })
      .filter((pane) => pane.tabs.length);
    if (!next.length) next = [{ key: ++paneKey, tabs: [], active: null }];
    panes.set(next);
    if (focused() === id) remember(mruCandidate(next.flatMap((pane) => pane.tabs)));
    props.onMoveToDock?.(tab, title, records.get(id)?.text ?? "");
  }

  function adopt(session: PtySession) {
    docked.delete(session.id);
    if (panes().some((pane) => pane.tabs.some((tab) => tab.id === session.id))) {
      activate(session.id);
      return;
    }
    const current = panes();
    const target = current.findIndex((pane) => pane.tabs.some((tab) => tab.id === focused())) ;
    const index = target < 0 ? 0 : target;
    panes.set(current.map((pane, idx) => idx === index ? { ...pane, tabs: [...pane.tabs, session], active: session.id } : pane));
    remember(session.id);
  }

  function openTabMenu(id: string, at?: { x: number; y: number }) {
    void Menu.popup([
      { label: t("terminal.moveToEditor"), onSelect: () => moveToDock(id) },
      { type: "separator" },
      { label: t("terminal.close"), onSelect: () => { void close(id); } },
    ], at).catch(props.onError);
  }

  effect(() => {
    const list = panes().flatMap((pane) => pane.tabs).map((tab) => ({ id: tab.id, title: tabLabel(tab) }));
    props.onSessions?.(list);
  });

  function terminalDirectory(id: string, cwd: string) {
    const resume = records.get(id)?.resume;
    // A resume command that arrived before the shell's first directory report.
    if (resume && !resume.cwd) rememberRecord(id, { resume: { ...resume, cwd } });
    rememberRecord(id, { cwd });
    if (directories.get(id) !== cwd) {
      directories.set(id, cwd);
      if (focused() === id) props.onDirectory(cwd);
    }
  }

  /** A program registered (or with an empty command, cleared) its resume command. */
  function terminalResume(id: string, command: string, cwd?: string) {
    const resume = command ? { command, cwd: cwd ?? directories.get(id) ?? records.get(id)?.cwd ?? "" } : undefined;
    rememberRecord(id, { resume });
  }

  function answerResume(id: string, run: boolean) {
    const offers = { ...resumeOffers() };
    delete offers[id];
    resumeOffers.set(offers);
    if (!run) rememberRecord(id, { resume: undefined });
  }

  function terminalTitle(id: string, title: string) {
    rememberRecord(id, { title });
    const current = titles();
    if ((current[id] ?? "") === title) return;
    const next = { ...current };
    if (title) next[id] = title;
    else delete next[id];
    titles.set(next);
  }

  function sessionCapture(id: string, active: boolean) {
    if (active) captureIds.add(id);
    else captureIds.delete(id);
    props.onCaptureChange?.(captureIds.size > 0);
  }

  function tabLabel(tab: PtySession): string {
    return titles()[tab.id] || `${tab.command.split("/").pop()} ${tab.id}`;
  }

  /** What a tab says: the program, or for a prompt's `user@host: ~/a/b` just `b`; the tooltip has it all. */
  function shortLabel(tab: PtySession): string {
    if (!titles()[tab.id]) return tab.command.split("/").pop() || tab.command;
    const label = tabLabel(tab);
    const place = /^[^\s@]+@[^:\s]+:\s*(.+)$/.exec(label)?.[1];
    return place ? place.replace(/\/$/, "").split("/").pop() || place : label;
  }

  function openPanelMenu() {
    const none = !focused();
    const holding = records.get(focused() ?? "")?.policy === "hold";
    void Menu.popup([
      { label: t("terminal.splitRight"), onSelect: () => { void split("row"); } },
      { label: t("terminal.splitDown"), onSelect: () => { void split("column"); } },
      { label: t("terminal.moveSplit"), disabled: !canMove(), onSelect: moveToSplit },
      { label: t("terminal.moveToEditor"), disabled: none, onSelect: () => { const id = focused(); if (id) moveToDock(id); } },
      { type: "separator" },
      { label: t("terminal.find"), disabled: none, onSelect: () => runSessionAction("find") },
      { label: t("terminal.sendLine"), disabled: none, onSelect: () => runSessionAction("send") },
      { label: t("terminal.hold"), checked: holding, disabled: none, onSelect: () => runSessionAction("follow") },
      { label: t("terminal.sendEveryKey"), checked: captureIds.has(focused() ?? ""), disabled: none, onSelect: () => runSessionAction("capture") },
      { label: t("terminal.selectFullScreen"), disabled: none, onSelect: () => runSessionAction("mouse") },
      { type: "separator" },
      { label: t("terminal.restart"), disabled: none, onSelect: () => { const id = focused(); if (id) void restart(id); } },
      { label: t("terminal.close"), disabled: none, onSelect: () => { const id = focused(); if (id) void close(id); } },
    ]).catch(props.onError);
  }

  const panelActions = () => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.cozy }}>
      <IconButton testID="new-terminal" icon="plus" label={t("terminal.new")} disabled={spawning()} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void spawn(); }} />
      <IconButton testID="terminal-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlSm} iconSize={layout.iconSm} onPress={openPanelMenu} />
    </View>
  );

  const open = () => panes().some((pane) => pane.tabs.length > 0) || Boolean(props.agent);
  effect(() => {
    props.onOpenChange?.(open());
  });
  const canMove = () => !props.agent && (panes().length > 1 || (panes()[0]?.tabs.length ?? 0) > 1);
  props.onActionsReady?.({
    spawn,
    runLine,
    runInDock,
    splitRight: () => split("row"),
    splitDown: () => split("column"),
    findScrollback: () => runSessionAction("find"),
    toggleCapture: () => runSessionAction("capture"),
    sendSelection: () => runSessionAction("send"),
    toggleFollow: () => runSessionAction("follow"),
    restartFocused: async () => {
      const id = focused();
      if (id) await restart(id);
    },
    activate,
    adopt,
  });

  return (
    <View testID="terminal-dock" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background, borderTopWidth: 1, borderColor: colors.border }}>
      <If when={!open() || props.agent}>
        <View style={{ height: 32, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface, paddingLeft: space.section, gap: space.snug }}>
          <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.sm }}>{t("terminal.title")}</Text>
        <If when={props.agent}>
          <Button
            testID="insert-agent-answer"
            accessibilityLabel="Insert answer"
            disabled={!props.agentAnswer?.trim()}
            onPress={() => props.onInsertAnswer?.()}
            style={buttonStyle}
          >
            <Text style={buttonText}>Insert answer</Text>
          </Button>
          <Button testID="hide-agent-terminal" accessibilityLabel="Hide agent terminal" onPress={props.onHideAgent}
            hoverStyle={{ backgroundColor: colors.accent }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.base, height: layout.controlXs, borderRadius: radius.base, backgroundColor: colors.selected }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.success }} />
            <Icon name="bot" size={layout.iconXs} color={colors.foreground} />
            <Text style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 500 }}>{props.agent?.agent}</Text>
            <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{props.agent?.command}</Text>
            <Icon name="x" size={layout.iconXs} color={colors.muted} />
          </Button>
        </If>
          {panelActions()}
        </View>
      </If>
      <View style={{ flex: 1, minHeight: 0, flexDirection: axis() }}>
        <Each of={panes()} key={(pane) => pane.key}>
          {(pane, index) => (
            <View testID={"terminal-pane-" + index()} style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              borderLeftWidth: index() && axis() === "row" ? 1 : 0,
              borderTopWidth: index() && axis() === "column" ? 1 : 0,
              borderColor: colors.border,
            }}>
              <If when={pane().tabs.length > 0}>
                <View style={{ height: 32, flexDirection: "row", alignItems: "center", backgroundColor: colors.surface }}>
                  <Scroll horizontal style={{ flex: 1, height: 32, minWidth: 0 }}>
                    <View style={{ flexDirection: "row", gap: space.tight, alignItems: "center", height: 32, paddingHorizontal: space.cozy }}>
                      <Each of={pane().tabs} key={(tab) => tab.id}>
                        {(tab) => (
                          <View class="group" style={{ flexDirection: "row", alignItems: "center", height: 24, paddingRight: space.tight, borderRadius: radius.base, backgroundColor: pane().active === tab().id ? colors.selected : "transparent" }}>
                            <Button testID={"terminal-tab-" + tab().id} selected={focused() === tab().id} onPress={() => activate(tab().id)} tooltip={tabLabel(tab())}
                              onContextMenu={(event) => openTabMenu(tab().id, event.pagePosition)} style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: 24, paddingLeft: space.base, paddingRight: space.snug }}>
                              <Icon name="terminal" size={layout.iconXs} color={colors.muted} />
                              <Text testID={"terminal-tab-label-" + tab().id} style={{ color: pane().active === tab().id ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>{shortLabel(tab())}</Text>
                            </Button>
                            <IconButton testID={"close-terminal-" + tab().id} onRowHover icon="x" label={t("terminal.close")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void close(tab().id); }} />
                          </View>
                        )}
                      </Each>
                    </View>
                  </Scroll>
                  <If when={index() === (axis() === "row" ? panes().length - 1 : 0) && !props.agent}>
                    {panelActions()}
                  </If>
                </View>
              </If>
              <View style={{ flex: 1, minHeight: 0 }}>
                <Each of={pane().tabs} key={(tab) => tab.id}>
                  {(tab) => (
                    <TerminalSession
                      id={tab().id}
                      visible={!props.agent && pane().active === tab().id}
                      focused={focused() === tab().id}
                      fontSize={props.fontSize}
                      connected={props.connected}
                      onActivate={() => activate(tab().id)}
                      onRestart={() => { void restart(tab().id); }}
                      onFocusChange={(isFocused) => setInputFocus(tab().id, isFocused)}
                      onTitle={(title) => terminalTitle(tab().id, title)}
                      onActivity={(activity, message) => props.onActivity?.(tab().id, activity, message)}
                      onDirectory={(cwd) => terminalDirectory(tab().id, cwd)}
                      onTranscript={(text) => rememberRecord(tab().id, { text })}
                      onPolicy={(policy) => rememberRecord(tab().id, { policy })}
                      onResume={(command, cwd) => terminalResume(tab().id, command, cwd)}
                      resumeOffer={() => resumeOffers()[tab().id]}
                      onResumeAnswer={(run) => answerResume(tab().id, run)}
                      onCapture={(active) => sessionCapture(tab().id, active)}
                      replay={replays.get(tab().id) ?? ""}
                      startupLine={startupLines.get(tab().id)}
                      initialPolicy={initialPolicies.get(tab().id) ?? "follow"}
                      action={sessionAction}
                      onFile={props.onFile}
                      onError={props.onError}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </Each>
        <Each of={props.agent ? [props.agent] : []} key={(agent) => agent.id}>
          {(agent) => (
            <TerminalSession
              id={agent().id}
              visible
              focused
              fontSize={props.fontSize}
              connected={props.connected}
              onFocusChange={(isFocused) => setInputFocus(agent().id, isFocused)}
              onDirectory={() => {}}
              onTranscript={(text) => props.onAgentTranscript?.(agent().id, text)}
              onFile={props.onFile}
              onError={props.onError}
            />
          )}
        </Each>
      </View>
    </View>
  );
}

export function TerminalSession(props: {
  id: string;
  visible: boolean;
  focused: boolean;
  fontSize?: () => number;
  connected?: () => boolean;
  onActivate?: () => void;
  onRestart?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onTitle?: (title: string) => void;
  onActivity?: (activity: Activity, message?: string) => void;
  onDirectory: (cwd: string) => void;
  onTranscript?: (text: string) => void;
  onPolicy?: (policy: ScrollPolicy) => void;
  onCapture?: (active: boolean) => void;
  replay?: string;
  /** What the status line says while it shows `replay`; nothing when empty. */
  replayNote?: string;
  startupLine?: string;
  initialPolicy?: ScrollPolicy;
  /** A program asked, with OSC 7577, to be started again with this command. */
  onResume?: (command: string, cwd?: string) => void;
  /** The resume command of a program the previous shell ran, waiting for an answer. */
  resumeOffer?: () => ResumeCommand | undefined;
  onResumeAnswer?: (run: boolean) => void;
  action?: () => { id: string; name: SessionAction; nonce: number } | null;
  onFile: (location: FileLocation) => void;
  onError: (failure: unknown) => void;
}) {
  const termFontSize = () => (props.fontSize ? props.fontSize() : defaultFontSize);
  const termLineHeight = () => Math.round(termFontSize() * 1.385);
  const status = signal("");
  const replayNote = () => props.replayNote ?? "Showing saved scrollback from the previous shell.";
  const selection = signal("");
  const inputFocused = signal(false);
  const ended = signal(false);
  const mouseTracking = signal(false);
  const altScreenActive = signal(false);
  const mouseBypass = signal(false);
  const findOpen = signal(false);
  const findQuery = signal("");
  const matchIndex = signal(0);
  const transcript = signal("");
  const policy = signal<ScrollPolicy>(props.initialPolicy ?? "follow");
  const capturing = signal(false);
  const matches = () => findInScrollback(transcript(), findQuery(), false);

  const modes = createTerminalModeState();
  let terminal: TerminalRef | undefined;
  let queued = "";
  let pendingSize: Size | undefined;
  let size: Size = { rows: 24, cols: 80 };
  let frame = { width: 0, height: 0 };
  let timer: number | undefined;
  let syncTimer: number | undefined;
  let syncBuffer = "";
  let stopped = false;
  let inFlight = false;
  let pumping = false;
  let sending = false;
  let pollOnly = false;
  let offset = 0;
  let scrolled = false;
  let mouseDown: Point | undefined;
  let partialEscape = "";
  let oscPending = "";
  let oscDirectory: string | undefined;
  let held = "";
  let swallowEscape = false;
  let didReplay = false;
  let sentStartup = false;
  let seenAction = 0;
  let pressedButton: number | null = null;
  let lastRightRelease = 0;
  // nsh ends the primary press when a drag starts, with the button still down,
  // so its release waits: motion with the button down cancels it, and the
  // button's real release (onMouseUp) sends it at once.
  let primaryRelease: { timer: ReturnType<typeof setTimeout>; send: () => void } | undefined;

  // Where the primary press went down, so a drag's end can report its release there plus the drag.
  let primaryPress: { position: Point; modifiers: Modifiers } | undefined;

  function cancelPrimaryRelease() {
    if (primaryRelease) clearTimeout(primaryRelease.timer);
    primaryRelease = undefined;
  }
  let lastMotionKey = "";
  let wheelCarry = 0;

  cleanup(() => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(syncTimer);
    if (streaming()) void WorkspaceHost.ptyStreamClose(props.id).catch(() => {});
    if (inputFocused()) props.onFocusChange?.(false);
  });

  effect(() => {
    if (props.connected && !props.connected()) {
      clearTimeout(timer);
      if (!ended()) status.set("Terminal disconnected");
    } else if (!stopped) {
      if (status() === "Terminal disconnected") status.set("");
      pendingSize = size;
      schedule(0);
    }
  });

  effect(() => {
    if (!props.focused) return;
    terminal?.focus();
    schedule(0);
  });

  effect(() => {
    if (!props.focused || !inputFocused()) return;
    const unbind = pasteKeys.map((keys) => keymap.bind(keys, () => { void paste(); }, { when: "always", overFocused: true }));
    return () => unbind.forEach((dispose) => dispose());
  });

  effect(() => {
    if (!capturing() || !props.focused) return;
    return keymap.bind("escape", () => {
      swallowEscape = true;
      queueMicrotask(() => { swallowEscape = false; });
      releaseCapture();
    }, { when: "always", overFocused: true });
  });

  effect(() => {
    const next = props.action?.();
    if (!next || next.id !== props.id || next.nonce === seenAction) return;
    seenAction = next.nonce;
    if (next.name === "find") findOpen.set(true);
    else if (next.name === "capture") toggleCapture();
    else if (next.name === "send") void sendSelection();
    else if (next.name === "mouse") mouseBypass.set(!mouseBypass());
    else toggleFollow();
  });

  function syncModeSignals() {
    const nextMouse = modes.mouseMode !== 0;
    const nextAlt = modes.altScreen;
    if (mouseTracking() !== nextMouse) mouseTracking.set(nextMouse);
    if (altScreenActive() !== nextAlt) altScreenActive.set(nextAlt);
    if (!nextMouse && !nextAlt && mouseBypass()) mouseBypass.set(false);
  }

  // These are worth a glance, not a place on the screen.
  effect(() => {
    const shown = status();
    const stay = shown.startsWith("Copied") ? 2000 : shown === replayNote() ? 6000 : 0;
    if (!stay) return;
    const clear = setTimeout(() => { if (status() === shown) status.set(""); }, stay);
    return () => clearTimeout(clear);
  });

  function heldLineCount(): number {
    const breaks = held.split("\n").length - 1;
    return Math.max(1, breaks);
  }

  function holdingStatus(): string {
    const count = heldLineCount();
    return `Holding ${count} ${count === 1 ? "line" : "lines"}`;
  }

  function flushSyncBuffer() {
    clearTimeout(syncTimer);
    syncTimer = undefined;
    if (!syncBuffer) return;
    if (policy() === "hold") {
      held += syncBuffer;
      syncBuffer = "";
      status.set(holdingStatus());
      return;
    }
    terminal?.write(syncBuffer);
    syncBuffer = "";
  }

  function rememberTranscript(chunk: string) {
    const plain = plainTerminalText(chunk);
    if (!plain) return;
    const next = retainScrollback(transcript() + plain);
    if (next === transcript()) return;
    transcript.set(next);
    props.onTranscript?.(next);
  }

  function appendWrite(chunk: string) {
    if (!chunk) return;
    rememberTranscript(chunk);
    if (policy() === "hold") {
      held += chunk;
      status.set(holdingStatus());
      return;
    }
    if (!modes.inSyncUpdate && !syncBuffer) {
      terminal?.write(chunk);
      return;
    }
    syncBuffer += chunk;
    if (syncBuffer.length >= maxSyncBufferChars || !modes.inSyncUpdate) {
      flushSyncBuffer();
    } else if (syncTimer === undefined) {
      syncTimer = setTimeout(flushSyncBuffer, syncTimeoutMs);
    }
  }

  async function paste() {
    try {
      const text = (await Clipboard.readText()).replace(/\x1b/g, "").replace(/\r?\n/g, "\r");
      if (text && props.focused && inputFocused()) {
        terminal?.focus();
        send(modes.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text);
      }
    } catch (failure) {
      props.onError(failure);
    }
  }

  function releaseCapture() {
    if (!capturing()) return;
    capturing.set(false);
    props.onCapture?.(false);
    if (status().startsWith("Keyboard capture")) status.set("");
  }

  function toggleCapture() {
    const next = !capturing();
    capturing.set(next);
    props.onCapture?.(next);
    status.set(next ? "Keyboard capture. Press Escape to release." : "");
  }

  function setPolicy(next: ScrollPolicy) {
    if (policy() === next) return;
    if (next === "follow") {
      policy.set("follow");
      props.onPolicy?.("follow");
      const chunk = syncBuffer + held;
      syncBuffer = "";
      held = "";
      clearTimeout(syncTimer);
      syncTimer = undefined;
      if (chunk) terminal?.write(chunk);
      if (status().startsWith("Holding")) status.set("");
      return;
    }
    policy.set("hold");
    props.onPolicy?.("hold");
    status.set(held ? holdingStatus() : "Holding output");
  }

  function toggleFollow() {
    setPolicy(policy() === "hold" ? "follow" : "hold");
  }

  function sendSelection() {
    const selected = selection().replace(/\r?\n/g, "\r");
    const line = selected || lastScrollbackLine(transcript());
    if (!line) return;
    send(selected ? line : `${line}\r`);
  }

  function send(data: string) {
    if (!data || stopped || props.connected?.() === false) return;
    if (data === "\x1b" && (capturing() || swallowEscape)) {
      swallowEscape = false;
      releaseCapture();
      return;
    }
    scrolled = false;
    queued += data;
    schedule(0);
  }

  function applyOsc(action: OscAction) {
    if (action.type === "title") props.onTitle?.(action.title);
    else if (action.type === "activity") props.onActivity?.(action.activity, action.message);
    else if (action.type === "resume") props.onResume?.(action.command, action.cwd);
    else if (action.type === "cwd") {
      oscDirectory = action.path;
      props.onDirectory(action.path);
    } else if (action.type === "clipboard") {
      void Clipboard.writeText(action.text).then((result) => {
        status.set(result === "failed" ? "Clipboard write failed" : "Copied from shell");
      }).catch(props.onError);
    }
  }

  function write(text: string) {
    const scanned = scanTerminalOsc(oscPending, text);
    oscPending = scanned.pending;
    for (const action of scanned.actions) applyOsc(action);
    const combined = partialEscape + scanned.visible;
    let cursor = partialEscape.length;
    for (const match of combined.matchAll(/\x1bc|\x1b\[\?([\d;]+)([hl])/g)) {
      const end = (match.index ?? 0) + match[0].length;
      if (end > cursor) {
        appendWrite(combined.slice(cursor, end));
        cursor = end;
      }
      const wasSync = modes.inSyncUpdate;
      applyTerminalModeSequence(modes, match[0]);
      if (wasSync && !modes.inSyncUpdate) {
        flushSyncBuffer();
      }
    }
    if (cursor < combined.length) {
      appendWrite(combined.slice(cursor));
    }
    partialEscape = /\x1b(?:\[\??[\d;]*)?$/.exec(combined.slice(-64))?.[0] ?? "";
    syncModeSignals();
  }

  /// Output arrives pushed over the window's event stream when the native
  /// bridge offers it; otherwise, or after the stream fails for this pane,
  /// the pane polls with ptyExchange.
  function streaming(): boolean {
    return !pollOnly && hasPtyStream();
  }

  function schedule(delay: number) {
    if (stopped || !terminal || props.connected?.() === false) return;
    if (streaming()) {
      void pump();
      void flush();
      return;
    }
    if (inFlight) return;
    clearTimeout(timer);
    timer = setTimeout(exchange, delay);
  }

  function takeInput(): { input: string; rows: number; cols: number } {
    let end = Math.min(queued.length, 8192);
    const tail = queued.charCodeAt(end - 1);
    if (tail >= 0xd800 && tail <= 0xdbff && end < queued.length) end--;
    const input = queued.slice(0, end);
    const resize = pendingSize;
    queued = queued.slice(end);
    pendingSize = undefined;
    return { input, rows: resize?.rows ?? 0, cols: resize?.cols ?? 0 };
  }

  function applyUpdate(update: TerminalUpdate) {
    if (update.dropped) {
      flushSyncBuffer();
      terminal?.reset();
      partialEscape = "";
      oscPending = "";
      oscDirectory = undefined;
      Object.assign(modes, createTerminalModeState());
      syncModeSignals();
      scrolled = false;
      write(`[${update.dropped} bytes of terminal output were dropped]\r\n`);
    }
    if (update.text) write(update.text);
    if (update.offset !== undefined) offset = update.offset;
    if (update.cwd && !oscDirectory) props.onDirectory(update.cwd);
    if (update.eof) {
      flushSyncBuffer();
      status.set(props.onRestart ? "Shell exited" : "Session exited");
      stopped = true;
      ended.set(true);
    }
  }

  function fail(failure: unknown, fromStream = false) {
    const disconnect = isDisconnectError(failure);
    if (!disconnect && fromStream) {
      // The stream could not serve this pane; polling decides whether the
      // shell is really gone.
      pollOnly = true;
      schedule(0);
      return;
    }
    // The daemon no longer has this PTY, most often because it restarted:
    // say so in the pane, where Restart shell is, not as a window error.
    const lost = !disconnect && /unknown workspace PTY/.test(String((failure as Error)?.message ?? failure));
    status.set(disconnect ? "Terminal disconnected" : lost ? "This shell ended when the daemon restarted" : "Shell unavailable");
    if (!disconnect) {
      stopped = true;
      ended.set(true);
    }
    if (lost) return;
    if (disconnect || !props.connected || props.connected()) props.onError(failure);
  }

  /// Reads pushed output until the pane stops or the connection drops.
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (!stopped && streaming() && props.connected?.() !== false) {
        const raw = await WorkspaceHost.ptyStreamNext(props.id, offset, streamWaitMs);
        if (stopped) return;
        applyUpdate(JSON.parse(raw));
      }
    } catch (failure) {
      if (!stopped) fail(failure, true);
    } finally {
      pumping = false;
    }
  }

  /// Sends queued keystrokes and resizes over the stream, in order.
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while ((queued || pendingSize) && !stopped && streaming() && props.connected?.() !== false) {
        const { input, rows, cols } = takeInput();
        try {
          await WorkspaceHost.ptyStreamSend(props.id, input, rows, cols);
        } catch (failure) {
          // Keep the keystrokes and the size for the next attempt or for polling.
          queued = input + queued;
          if (rows && cols && !pendingSize) pendingSize = { rows, cols };
          throw failure;
        }
      }
    } catch (failure) {
      if (!stopped) fail(failure, true);
    } finally {
      sending = false;
    }
  }

  async function exchange() {
    if (stopped || inFlight || props.connected?.() === false) return;
    inFlight = true;
    const { input, rows, cols } = takeInput();
    let delay = props.visible ? 32 : 180;
    try {
      const raw = await WorkspaceHost.ptyExchange(props.id, offset, input, rows, cols);
      const update: TerminalUpdate = JSON.parse(raw);
      if (stopped) return;
      applyUpdate(update);
      if (update.text.length >= 8192) delay = 0;
    } catch (failure) {
      if (stopped) return;
      fail(failure);
    } finally {
      inFlight = false;
      schedule(queued || pendingSize ? 0 : delay);
    }
  }

  function cellMetrics() {
    const rowHeight = Math.max(1, termLineHeight() * fontScale());
    let cellWidth = frame.width / Math.max(1, size.cols);
    try {
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      context.font = `${termFontSize() * fontScale()}px ${font}`;
      cellWidth = context.measureText("0000000000").width / 10 || cellWidth;
    } catch {
      // Fallback to frame width divided by column count.
    }
    return { rowHeight, cellWidth: Math.max(1, cellWidth) };
  }

  /** The cell under a point, or, with `clamp`, the nearest one: a drag past the edge reports the edge, as xterm does. */
  function cellAt(x: number, y: number, clamp = false): { col: number; row: number } | undefined {
    x -= terminalInset.x;
    y -= terminalInset.y;
    if (frame.height <= 0 || size.rows <= 0) return;
    if (!clamp && (x < 0 || y < 0 || y >= frame.height)) return;
    const { rowHeight, cellWidth } = cellMetrics();
    let row = Math.floor((y - Math.max(0, frame.height - size.rows * rowHeight)) / rowHeight);
    if (clamp) row = Math.max(0, Math.min(size.rows - 1, row));
    if (row < 0 || row >= size.rows) return;
    const col = Math.max(0, Math.min(size.cols - 1, Math.floor(x / cellWidth)));
    return { col: col + 1, row: row + 1 };
  }

  function sendMouse(button: number, pos: Point, modifiers: Modifiers, release = false, motion = false) {
    if (!modes.mouseMode) return;
    // A press needs a cell under it; a drag's motion and release report the nearest one.
    const cell = cellAt(pos.x, pos.y, release || motion);
    if (!cell) return;
    const code = button + (motion ? 32 : 0) + mouseModifierBits(modifiers);
    if (motion) {
      const key = `${code}:${cell.col}:${cell.row}`;
      if (key === lastMotionKey) return;
      lastMotionKey = key;
    } else {
      lastMotionKey = "";
    }
    send(encodeMouseReport(modes.mouseEncoding, code, cell.col, cell.row, release));
  }

  function applyMouse(step: TerminalMouseStep, pos: Point, modifiers: Modifiers) {
    const { reports, held } = terminalMouseReports(modes.mouseMode, pressedButton, step);
    pressedButton = held;
    for (const report of reports) sendMouse(report.code, pos, modifiers, report.release, report.motion);
  }

  function mouseButtonCode(button: MouseButton | null): number | null {
    if (button === "left") return 0;
    if (button === "middle") return 1;
    if (button === "right") return 2;
    return null;
  }

  async function open(location: FileLocation | undefined) {
    if (!location) return;
    try {
      const path = await WorkspaceHost.ptyResolve(props.id, location.path);
      if (props.focused) props.onFile({ ...location, path });
    } catch (failure) {
      if (props.focused) props.onError(failure);
    }
  }

  async function openAt(x: number, y: number) {
    if (!terminal) return;
    if (scrolled && !modes.altScreen) {
      status.set("In scrollback — select path and use Open selected path");
      return;
    }
    const cell = cellAt(x, y);
    if (!cell) return;
    const lines = (await terminal.text()).split("\n");
    const baseRow = Math.max(0, lines.length - size.rows);
    const line = lines[baseRow + (cell.row - 1)];
    if (line && props.focused) await open(terminalLocationAt(line, cell.col - 1));
  }

  function handleWheelOverlay(event: WheelEvent) {
    const { rowHeight } = cellMetrics();
    const delta = event.deltaMode === "lines" ? event.delta.y * rowHeight : event.delta.y;
    wheelCarry += delta;
    const steps = Math.trunc(wheelCarry / rowHeight);
    if (!steps && Math.abs(event.delta.y) > 0) {
      // Defer tiny fractional deltas until a full line is accumulated unless explicit line delta.
      if (event.deltaMode !== "lines") return;
    }
    const count = Math.min(5, Math.abs(steps || Math.sign(event.delta.y)));
    if (!count) return;
    wheelCarry -= steps * rowHeight;
    const up = (steps || event.delta.y) < 0;
    if (modes.mouseMode && !event.modifiers.shift) {
      for (let i = 0; i < count; i++) {
        sendMouse(up ? 64 : 65, event.position, event.modifiers, false);
      }
      return;
    }
    if (modes.altScreen && modes.alternateScroll) {
      const arrow = up ? (modes.appCursor ? "\x1bOA" : "\x1b[A") : modes.appCursor ? "\x1bOB" : "\x1b[B";
      send(arrow.repeat(count));
    }
  }

  const canRestart = () => Boolean(props.onRestart) && ended() && (!props.connected || props.connected());
  const selectedPlace = () => selection() ? parseTerminalLocation(selection()) : undefined;
  const overlayActive = () => (mouseTracking() || altScreenActive()) && !mouseBypass();

  return (
    <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, flexDirection: "column", display: props.visible ? "flex" : "none" }}>
      <If when={props.resumeOffer?.()}>
        <View testID={"terminal-resume-" + props.id} style={{ minHeight: 32, paddingHorizontal: space.base, paddingVertical: space.tight, flexDirection: "row", alignItems: "center", gap: space.snug, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
          <Icon name="refresh-cw" size={layout.iconXs} color={colors.muted} />
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>The previous shell ran</Text>
          <Text testID={"terminal-resume-command-" + props.id} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm, fontFamily: font }}>{props.resumeOffer?.()?.command ?? ""}</Text>
          <Button testID={"terminal-resume-run-" + props.id} onPress={() => {
            const offer = props.resumeOffer?.();
            if (!offer) return;
            send(resumeLine(offer));
            props.onResumeAnswer?.(true);
          }}><Text style={buttonText}>{t("terminal.resume")}</Text></Button>
          <IconButton testID={"terminal-resume-dismiss-" + props.id} icon="x" label={t("bar.dismiss")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onResumeAnswer?.(false)} />
        </View>
      </If>
      <View style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <View
          selectable
          onFocusIn={() => {
            inputFocused.set(true);
            props.onActivate?.();
            props.onFocusChange?.(true);
          }}
          onFocusOut={() => {
            inputFocused.set(false);
            props.onFocusChange?.(false);
          }}
          onSelectionChange={(event) => {
            selection.set(event.text);
            if (!event.dragging && event.text) {
              void Clipboard.writeText(event.text).then((result) => {
                status.set(result === "failed" ? "Clipboard write failed" : "Copied selection");
              }).catch(props.onError);
            }
          }}
          onWheel={(event) => {
            if (!modes.altScreen && event.delta.y < 0) scrolled = true;
          }}
          onMouseMove={(event) => {
            if (event.pressedButton && !event.modifiers.control) mouseDown = undefined;
          }}
          onPressDown={(event) => {
            props.onActivate?.();
            mouseDown = event.modifiers.control ? event.position : undefined;
          }}
          onPressUp={(event) => {
            const start = mouseDown;
            if (!start || !event.modifiers.control) return;
            if (Math.hypot(event.position.x - start.x, event.position.y - start.y) < 4) {
              mouseDown = undefined;
              void openAt(event.position.x, event.position.y).catch(props.onError);
            }
          }}
          onMouseUp={(event) => {
            const start = mouseDown;
            mouseDown = undefined;
            if ((!start || Math.hypot(event.position.x - start.x, event.position.y - start.y) < 4)
              && event.button === "left" && event.modifiers.control) {
              void openAt(event.position.x, event.position.y).catch(props.onError);
            }
          }}
          style={{ flex: 1, minHeight: 0, paddingLeft: terminalInset.x, paddingTop: terminalInset.y, backgroundColor: terminalColors.background }}>
          <Terminal
            testID={"terminal-surface-" + props.id}
            ref={(ref) => {
              terminal = ref;
              if (ref && props.startupLine && !sentStartup) {
                sentStartup = true;
                send(props.startupLine);
              }
              if (!didReplay && props.replay) {
                didReplay = true;
                transcript.set(retainScrollback(props.replay));
                props.onTranscript?.(transcript());
                terminal.write(props.replay.replace(/\n/g, "\r\n"));
                status.set(replayNote());
              }
              schedule(0);
            }}
            scrollback={scrollbackLines}
            fontFamily={font}
            fontSize={termFontSize()}
            lineHeight={termLineHeight()}
            cursorStyle={{ backgroundColor: colors.primary }}
            palette={terminalColors}
            onData={({ data }) => send(data)}
            onResize={(next) => {
              size = next;
              pendingSize = next;
              schedule(0);
            }}
            onLayout={({ bounds }) => {
              frame = bounds.size;
            }}
            style={{ flex: 1, minHeight: 0 }}
          />
        </View>
        <If when={overlayActive()}>
          <View
            testID={"terminal-mouse-overlay-" + props.id}
            onPress={() => {}}
            onPressDown={(event) => {
              props.onActivate?.();
              terminal?.focus();
              if (modes.mouseMode && !event.modifiers.shift) {
                primaryPress = { position: event.position, modifiers: event.modifiers };
                applyMouse({ kind: "down", button: 0 }, event.position, event.modifiers);
                return;
              }
              mouseDown = event.modifiers.control ? event.position : undefined;
            }}
            onPressUp={(event) => {
              if (modes.mouseMode && !event.modifiers.shift) {
                if (pressedButton === 0) {
                  cancelPrimaryRelease();
                  const send = () => {
                    primaryRelease = undefined;
                    if (pressedButton === 0) applyMouse({ kind: "up", button: 0 }, event.position, event.modifiers);
                  };
                  primaryRelease = { timer: setTimeout(send, PRIMARY_RELEASE_DELAY_MS), send };
                }
                return;
              }
              const start = mouseDown;
              if (start && event.modifiers.control
                && Math.hypot(event.position.x - start.x, event.position.y - start.y) < 4) {
                mouseDown = undefined;
                void openAt(event.position.x, event.position.y).catch(props.onError);
              }
            }}
            onMouseMove={(event) => {
              if (!modes.mouseMode || event.modifiers.shift) return;
              const pressed = mouseButtonCode(event.pressedButton);
              if (pressed === 0) cancelPrimaryRelease();
              applyMouse({ kind: "move", pressed }, event.position, event.modifiers);
            }}
            onMouseUp={(event) => {
              const code = mouseButtonCode(event.button);
              if (modes.mouseMode && !event.modifiers.shift && code !== null) {
                // onPressUp already released the primary button.
                if (code === 0) cancelPrimaryRelease();
                if (code === 0 && pressedButton !== 0) return;
                if (code === 2) lastRightRelease = Date.now();
                applyMouse({ kind: "up", button: code }, event.position, event.modifiers);
                return;
              }
              const start = mouseDown;
              mouseDown = undefined;
              if ((!start || Math.hypot(event.position.x - start.x, event.position.y - start.y) < 4)
                && event.button === "left" && event.modifiers.control) {
                void openAt(event.position.x, event.position.y).catch(props.onError);
              }
            }}
            onContextMenu={(event) => {
              if (!modes.mouseMode || event.modifiers.shift) return;
              // Where the menu comes after the release (Windows), the release already reported the click.
              if (Date.now() - lastRightRelease < 300) return;
              applyMouse({ kind: "down", button: 2 }, event.position, event.modifiers);
            }}
            onPanStart={() => {}}
            onPanEnd={(event) => {
              // Some hosts end a primary drag with no mouse-up: release it here. A release
              // already sent makes this a no-op.
              cancelPrimaryRelease();
              const press = primaryPress;
              if (!modes.mouseMode || !press || pressedButton !== 0) return;
              const at = { x: press.position.x + event.translation.x, y: press.position.y + event.translation.y };
              applyMouse({ kind: "up", button: 0 }, at, press.modifiers);
            }}
            onWheel={handleWheelOverlay}
            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
          />
        </If>
        <If when={altScreenActive() && mouseBypass()}>
        <View
          testID={"terminal-scrollbar-guard-" + props.id}
          onPress={() => {}}
          onPanStart={() => {}}
          onWheel={handleWheelOverlay}
          style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: TERMINAL_SCROLLBAR_GUARD }}
        />
        </If>
      </View>
      <If when={findOpen()}>
        <View testID={"terminal-find-" + props.id} style={{ height: 28, paddingHorizontal: space.base, flexDirection: "row", alignItems: "center", gap: space.snug, backgroundColor: colors.surface, borderTopWidth: 1, borderColor: colors.border }}>
          <Input
            testID={"terminal-find-query-" + props.id}
            value={findQuery()}
            placeholder="Find in scrollback"
            autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => { findQuery.set(value); matchIndex.set(0); }}
            style={{ flex: 1, height: 22, color: colors.foreground, fontSize: fontSize.sm, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.snug }}
          />
          <Text testID={"terminal-find-status-" + props.id} style={{ color: colors.muted, fontSize: fontSize.label, maxWidth: 280 }}>{matchLabel(findQuery(), matches(), matchIndex())}</Text>
          <IconButton testID={"terminal-find-prev-" + props.id} icon="chevron-up" label={t("ui.previousMatch")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => matchIndex.set(stepMatch(matchIndex(), matches().length, -1))} />
          <IconButton testID={"terminal-find-next-" + props.id} icon="chevron-down" label={t("ui.nextMatch")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => matchIndex.set(stepMatch(matchIndex(), matches().length, 1))} />
          <IconButton testID={"terminal-find-close-" + props.id} icon="x" label={t("ui.closeFind")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => findOpen.set(false)} />
        </View>
      </If>
      {/* Only when there is something to say or do: a note in the corner, over the terminal. */}
      <If when={status() || policy() === "hold" || canRestart() || selectedPlace()}>
        <View testID={"terminal-note-" + props.id} style={{
          position: "absolute", right: space.section, bottom: findOpen() ? 36 : space.base, maxWidth: 420,
          flexDirection: "row", alignItems: "center", gap: space.snug, minHeight: 26, paddingHorizontal: space.base,
          borderRadius: radius.md, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.border, boxShadow: styles.popover.boxShadow,
        }}>
          <If when={status()}>
            <Text class="truncate" testID={"terminal-status-" + props.id} style={{ color: colors.muted, fontSize: fontSize.sm, flexShrink: 1 }}>{status()}</Text>
          </If>
          <If when={policy() === "hold"}>
            <IconButton testID={"terminal-follow-" + props.id} icon="arrow-down" label={t("terminal.followOutput")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => setPolicy("follow")} />
          </If>
          <If when={canRestart()}>
            <IconButton testID={"terminal-restart-" + props.id} icon="rotate-ccw" label={t("terminal.restart")} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onRestart} />
          </If>
          <If when={selectedPlace()}>
            <IconButton testID={"terminal-open-selection-" + props.id} icon="file-text" label={t("terminal.openSelection")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void open(selectedPlace()); }} />
          </If>
        </View>
      </If>
    </View>
  );
}
