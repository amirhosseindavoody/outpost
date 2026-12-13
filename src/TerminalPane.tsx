import { Clipboard, OffscreenCanvas, Scroll, Text, View, cleanup, effect, fontScale, keymap, signal } from "nsh";
import { Button, Terminal, type TerminalRef } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { isDisconnectError } from "./session";

export type FileLocation = { path: string; line?: number; column?: number };

type TerminalTab = { id: number; shell: string };
export type PtySession = { id: string; command: string; agent: string | null };
type TerminalUpdate = { text: string; eof: boolean; dropped: number; cwd: string; offset?: number };
type Size = { rows: number; cols: number };

const font = "monospace";
const defaultFontSize = 13;
const buttonStyle = { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 4 };
const buttonText = { color: "#8be0c2", fontSize: 12 };

export function parseTerminalLocation(value: string): FileLocation | undefined {
  const token = value.trim().replace(/^[([{<"'`]+|[)\]}>,;"'`]+$/g, "");
  const match = /^(.+?):(\d+)(?::(\d+))?[:.]?$/.exec(token);
  const path = match ? match[1] : token;
  if (!path || /^\w+:\/\//.test(path) || /[\r\n]/.test(path)) return;
  const line = match ? Number(match[2]) : undefined;
  const column = match?.[3] ? Number(match[3]) : undefined;
  if ([line, column].some((part) => part !== undefined && (!Number.isSafeInteger(part) || part < 1))) return;
  return { path, line, column };
}

export function terminalLocationAt(text: string, index: number): FileLocation | undefined {
  for (const match of text.matchAll(/"[^"\r\n]+"(?::\d+){0,2}|'[^'\r\n]+'(?::\d+){0,2}|[^\s<>"'`]+/g)) {
    const start = match.index ?? 0;
    if (index >= start && index < start + match[0].length) {
      const unquoted = match[0].replace(/^(["'])(.*?)\1/, "$2");
      return parseTerminalLocation(unquoted);
    }
  }
}

export function TerminalPane(props: {
  fontSize?: () => number;
  connected?: () => boolean;
  agent?: PtySession | null;
  onHideAgent?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onDirectory: (cwd: string) => void;
  onFile: (location: FileLocation) => void;
  onError: (failure: unknown) => void;
  onSpawnReady: (spawn: () => Promise<void>) => void;
}) {
  const tabs = signal<TerminalTab[]>([]);
  const active = signal<number | null>(null);
  const spawning = signal(false);
  const directories = new Map<number, string>();
  let recent: number[] = [];
  let disposed = false;

  cleanup(() => { disposed = true; });

  function select(id: number | null) {
    active.set(id);
    if (id === null) return;
    props.onHideAgent?.();
    recent = [id, ...recent.filter((old) => old !== id)];
    const cwd = directories.get(id);
    if (cwd) props.onDirectory(cwd);
  }

  async function spawn() {
    if (spawning()) return;
    spawning.set(true);
    try {
      const tab: TerminalTab = JSON.parse(await WorkspaceHost.terminalSpawn(24, 80));
      if (disposed) {
        await WorkspaceHost.terminalClose(tab.id);
        return;
      }
      tabs.set([...tabs(), tab]);
      select(tab.id);
    } catch (failure) {
      if (!disposed) props.onError(failure);
    } finally {
      if (!disposed) spawning.set(false);
    }
  }

  async function close(id: number) {
    const remaining = tabs().filter((tab) => tab.id !== id);
    directories.delete(id);
    recent = recent.filter((old) => old !== id);
    if (active() === id) select(recent[0] ?? null);
    tabs.set(remaining);
    if (props.connected && !props.connected()) return;
    try {
      await WorkspaceHost.terminalClose(id);
    } catch (failure) {
      if (!disposed) props.onError(failure);
    }
  }

  async function restartSession(deadId: number) {
    await close(deadId);
    await spawn();
  }

  function terminalDirectory(id: number, cwd: string) {
    if (directories.get(id) !== cwd) {
      directories.set(id, cwd);
      if (active() === id) props.onDirectory(cwd);
    }
  }

  props.onSpawnReady(spawn);

  return (
    <View style={{ height: tabs().length || props.agent ? "39%" : 36, minHeight: tabs().length || props.agent ? 130 : 36, backgroundColor: "#11151b", borderTopWidth: 1, borderColor: "#2e3947" }}>
      <View style={{ height: 35, flexDirection: "row", alignItems: "center", backgroundColor: "#191f28", paddingHorizontal: 6, gap: 5 }}>
        <Button testID="new-terminal" disabled={spawning()} onPress={spawn} style={buttonStyle}>
          <Text style={buttonText}>+ Terminal</Text>
        </Button>
        <If when={props.agent}>
          <Button testID="hide-agent-terminal" onPress={props.onHideAgent} style={buttonStyle}>
            <Text style={buttonText}>{props.agent?.agent} ×</Text>
          </Button>
        </If>
        <Scroll horizontal style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
            <Each of={tabs()} key={(tab) => tab.id}>
              {(tab) => (
                <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 4, backgroundColor: active() === tab().id ? "#263d3c" : "transparent" }}>
                  <Button testID={"terminal-tab-" + tab().id} selected={active() === tab().id} onPress={() => select(tab().id)} style={buttonStyle}>
                    <Text style={{ color: "#eaf0f6", fontSize: 12 }}>{tab().shell.split("/").pop()} {tab().id}</Text>
                  </Button>
                  <Button testID={"close-terminal-" + tab().id} accessibilityLabel="Close terminal" onPress={() => close(tab().id)} style={buttonStyle}>
                    <Text style={buttonText}>×</Text>
                  </Button>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <Each of={tabs()} key={(tab) => tab.id}>
          {(tab) => <TerminalSession id={tab().id} active={!props.agent && active() === tab().id}
            fontSize={props.fontSize} connected={props.connected}
            onRestart={() => void restartSession(tab().id)}
            onFocusChange={props.onFocusChange}
            onDirectory={(cwd) => terminalDirectory(tab().id, cwd)} onFile={props.onFile} onError={props.onError} />}
        </Each>
        <Each of={props.agent ? [props.agent] : []} key={(agent) => agent.id}>
          {(agent) => <TerminalSession id={agent().id} active fontSize={props.fontSize}
            connected={props.connected} onFocusChange={props.onFocusChange}
            onDirectory={() => {}} onFile={props.onFile} onError={props.onError} />}
        </Each>
      </View>
    </View>
  );
}

function TerminalSession(props: {
  id: string | number;
  active: boolean;
  fontSize?: () => number;
  connected?: () => boolean;
  onRestart?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onDirectory: (cwd: string) => void;
  onFile: (location: FileLocation) => void;
  onError: (failure: unknown) => void;
}) {
  const termFontSize = () => props.fontSize ? props.fontSize() : defaultFontSize;
  const termLineHeight = () => Math.round(termFontSize() * 1.385);
  const status = signal("");
  const selection = signal("");
  const focused = signal(false);
  const ended = signal(false);
  let terminal: TerminalRef | undefined;
  let queued = "";
  let pendingSize: Size | undefined;
  let size: Size = { rows: 24, cols: 80 };
  let frame = { width: 0, height: 0 };
  let timer: number | undefined;
  let stopped = false;
  let inFlight = false;
  let offset = 0;
  let scrolled = false;
  let mouseDown: { x: number; y: number } | undefined;
  let bracketedPaste = false;
  let partialEscape = "";

  cleanup(() => {
    stopped = true;
    clearTimeout(timer);
    if (focused()) props.onFocusChange?.(false);
  });

  effect(() => {
    if (props.connected && !props.connected()) {
      clearTimeout(timer);
      if (typeof props.id === "number") {
        stopped = true;
        ended.set(true);
      }
      if (!ended() || typeof props.id === "number") status.set("Terminal disconnected");
    } else if (!stopped) {
      if (status() === "Terminal disconnected") status.set("");
      if (typeof props.id === "string") pendingSize = size;
      schedule(0);
    }
  });

  effect(() => {
    if (!props.active) return;
    terminal?.focus();
    schedule(0);
  });

  effect(() => {
    if (!props.active || !focused()) return;
    return keymap.bind("ctrl+shift+v", () => { void paste(); }, { when: "always", overFocused: true });
  });

  async function paste() {
    try {
      const text = (await Clipboard.readText()).replace(/\x1b/g, "").replace(/\r?\n/g, "\r");
      if (text && props.active && focused()) {
        terminal?.focus();
        send(bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text);
      }
    } catch (failure) {
      props.onError(failure);
    }
  }

  function send(data: string) {
    if (!data || stopped || props.connected?.() === false) return;
    scrolled = false;
    queued += data;
    schedule(0);
  }

  function write(text: string) {
    const combined = partialEscape + text;
    for (const match of combined.matchAll(/\x1bc|\x1b\[\?([\d;]+)([hl])/g)) {
      if (match[0] === "\x1bc") bracketedPaste = false;
      if (match[1]?.split(";").includes("2004")) bracketedPaste = match[2] === "h";
    }
    partialEscape = /\x1b(?:\[\??[\d;]*)?$/.exec(combined.slice(-64))?.[0] ?? "";
    terminal?.write(text);
  }

  function schedule(delay: number) {
    if (stopped || inFlight || !terminal || props.connected?.() === false) return;
    clearTimeout(timer);
    timer = setTimeout(exchange, delay);
  }

  async function exchange() {
    if (stopped || inFlight || props.connected?.() === false) return;
    inFlight = true;
    // At most 32 KiB of UTF-8, always ending on a complete character.
    let end = Math.min(queued.length, 8192);
    const tail = queued.charCodeAt(end - 1);
    if (tail >= 0xd800 && tail <= 0xdbff && end < queued.length) end--;
    const input = queued.slice(0, end);
    const resize = pendingSize;
    queued = queued.slice(end);
    pendingSize = undefined;
    let delay = props.active ? 32 : 180;
    try {
      const rows = resize?.rows ?? 0;
      const cols = resize?.cols ?? 0;
      const raw = typeof props.id === "string"
        ? await WorkspaceHost.ptyExchange(props.id, offset, input, rows, cols)
        : await WorkspaceHost.terminalExchange(props.id, input, rows, cols);
      const update: TerminalUpdate = JSON.parse(raw);
      if (stopped) return;
      if (update.dropped) {
        terminal?.reset();
        partialEscape = "";
        bracketedPaste = false;
        write(`[${update.dropped} bytes of terminal output were dropped]\r\n`);
      }
      if (update.text) write(update.text);
      if (update.offset !== undefined) offset = update.offset;
      if (update.cwd) props.onDirectory(update.cwd);
      if (update.eof) {
        status.set(props.onRestart ? "Shell exited" : "Session exited");
        stopped = true;
        ended.set(true);
      }
      if (update.text.length >= 8192) delay = 0;
    } catch (failure) {
      if (stopped) return;
      status.set("Terminal disconnected");
      if (typeof props.id === "number" || !isDisconnectError(failure)) {
        stopped = true;
        ended.set(true);
      }
      if (isDisconnectError(failure) || !props.connected || props.connected()) {
        props.onError(failure);
      }
    } finally {
      inFlight = false;
      schedule(queued || pendingSize ? 0 : delay);
    }
  }

  async function open(location: FileLocation | undefined) {
    if (!location) return;
    try {
      const path = typeof props.id === "string"
        ? await WorkspaceHost.ptyResolve(props.id, location.path)
        : await WorkspaceHost.terminalResolve(props.id, location.path);
      if (props.active) props.onFile({ ...location, path });
    } catch (failure) {
      if (props.active) props.onError(failure);
    }
  }

  async function openAt(x: number, y: number) {
    if (!terminal || scrolled || x < 0 || y < 0 || y >= frame.height) return;
    const rowHeight = termLineHeight() * fontScale();
    const row = Math.floor((y - Math.max(0, frame.height - size.rows * rowHeight)) / rowHeight);
    if (row < 0 || row >= size.rows) return;
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    context.font = `${termFontSize() * fontScale()}px ${font}`;
    const cell = context.measureText("0000000000").width / 10 || frame.width / size.cols;
    const column = Math.floor(x / cell);
    const lines = (await terminal.text()).split("\n");
    const line = lines[lines.length - size.rows + row];
    if (line && props.active) await open(terminalLocationAt(line, column));
  }

  return (
    <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, flexDirection: "column", display: props.active ? "flex" : "none" }}>
      <View selectable onFocusIn={() => { focused.set(true); props.onFocusChange?.(true); }}
        onFocusOut={() => { focused.set(false); props.onFocusChange?.(false); }} onSelectionChange={(event) => {
        selection.set(event.text);
        if (!event.dragging && event.text) {
          void Clipboard.writeText(event.text).then((result) => {
            status.set(result === "failed" ? "Clipboard write failed" : "Copied selection");
          }).catch(props.onError);
        }
      }} onWheel={(event) => { if (event.delta.y < 0) scrolled = true; }}
        onMouseMove={(event) => { if (event.pressedButton && !event.modifiers.control) mouseDown = undefined; }}
        onPressDown={(event) => { mouseDown = event.modifiers.control ? event.position : undefined; }}
        onMouseUp={(event) => {
          const start = mouseDown;
          mouseDown = undefined;
          if ((!start || Math.hypot(event.position.x - start.x, event.position.y - start.y) < 4)
            && event.button === "left" && event.modifiers.control) {
            void openAt(event.position.x, event.position.y).catch(props.onError);
          }
        }} style={{ flex: 1, minHeight: 0 }}>
        <Terminal testID={"terminal-surface-" + props.id} ref={(ref) => { terminal = ref; schedule(0); }}
          fontFamily={font} fontSize={termFontSize()} lineHeight={termLineHeight()} cursorStyle={{ backgroundColor: "#8be0c2" }}
          onData={({ data }) => send(data)}
          onResize={(next) => { size = next; pendingSize = next; schedule(0); }}
          onLayout={({ bounds }) => { frame = bounds.size; }}
          style={{ flex: 1, minHeight: 0 }} />
      </View>
      <If when={status() || selection() || ended()}>
        <View style={{ height: 25, paddingHorizontal: 7, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#191f28" }}>
          <Text testID={"terminal-status-" + props.id} style={{ color: "#a4b3c4", fontSize: 11 }}>{status()}</Text>
          <If when={props.onRestart && ended() && (!props.connected || props.connected())}>
            <Button testID={"terminal-restart-" + props.id} onPress={props.onRestart}>
              <Text style={buttonText}>Restart shell</Text>
            </Button>
          </If>
          <If when={selection()}>
            <Button testID={"terminal-open-selection-" + props.id} onPress={() => open(parseTerminalLocation(selection()))}>
              <Text style={buttonText}>Open selected path</Text>
            </Button>
          </If>
        </View>
      </If>
    </View>
  );
}
