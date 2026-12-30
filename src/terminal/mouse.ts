import type { Modifiers } from "nsh";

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

/** DEC private modes that ask for the mouse: tracking (1000, 1002, 1003) and its encodings (1005, 1006, 1015, 1016). */
const MOUSE_MODES = new Set([1000, 1002, 1003, 1005, 1006, 1015, 1016]);

/**
 * A mode sequence as nsh's Terminal gets it: without the mouse modes, which
 * the pane keeps for itself. Since 0.12 the Terminal reports the mouse too, for
 * SGR only and with no way to turn it off, so it would take the clicks that
 * **Select text in full-screen programs** wants.
 */
export function withoutMouseModes(sequence: string): string {
  const match = /^\x1b\[\?([\d;]+)([hl])$/.exec(sequence);
  if (!match) return sequence;
  const codes = match[1].split(";");
  const kept = codes.filter((code) => !MOUSE_MODES.has(Number(code)));
  if (kept.length === codes.length) return sequence;
  return kept.length ? `\x1b[?${kept.join(";")}${match[2]}` : "";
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
