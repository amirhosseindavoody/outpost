// The message box of a session and of a new one: text with `@` files and `/`
// commands, what goes along with it, and the agent's mode and model.
import { Canvas, Overlay, Text, View, keymap, signal, effect, type InputRef, type PasteEvent, type ViewRef } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { Button, Input } from "nsh/base";
import type { JSX } from "nsh";
import { useHost } from "../host";
import { Icon, IconButton, type IconName } from "../Icon";
import { t } from "../i18n";
import { imageExtension } from "../pastedImage";
import { colors, fontSize, layout, radius, space } from "../theme";
import type { Draft } from "../structuredAgents";
import { hint } from "../ui";
import { px } from "../uiScale";
import { tokensText } from "./activity";
import { floating } from "./look";
import { complete, matchingCommands, mentionOf, shownAttachments, tokenAt, type Token } from "./mentions";
import { OptionChip, optionGroups } from "./Options";
import type { AgentAttachment, AgentLive, AgentMessage, AgentUsage } from "./protocol";

/** What the window can put into a message: lines selected in the editor, and its problems. */
export type ComposerContext = {
  selection: () => { path: string; first: number; last: number; text: string } | null;
  problems: () => { count: number; text: string } | null;
};

type Suggestion = { key: string; icon?: IconName; name: string; detail: string; insert: string; attach?: AgentAttachment };

const MAX_PICTURE = 5 * 1024 * 1024;
const ATTACHMENT_ICON: Record<AgentAttachment["kind"], IconName> = {
  file: "file-text", folder: "folder", image: "image", selection: "text-select", changes: "file-diff", text: "file-text",
};

export type ComposerProps = {
  draft: Draft;
  onDraft: (text: string, attachments?: AgentAttachment[]) => void;
  live: AgentLive | undefined;
  context: ComposerContext;
  placeholder: string;
  /** The ids its parts go by: a follow-up's or a new session's. */
  inputID: string;
  sendID: string;
  sendLabel: string;
  /** Nothing can be sent now. */
  disabled: boolean;
  /** A turn runs: a message waits for it, and an empty box stops it. */
  running?: boolean;
  onSend: (message: AgentMessage, now: boolean) => void;
  onStop?: () => void;
  onChoose: (option: string, value: string) => void;
  onError: (failure: unknown) => void;
  /** Chips before the agent's own options. */
  leading?: JSX.Element;
  /** More entries for the `+` menu. */
  menu?: () => MenuItem[];
  /** A color for the box while it asks something else than the agent's next turn. */
  tint?: string;
  /** What the box says about itself, over the text. */
  banner?: JSX.Element;
  minHeight?: number;
  autoFocus?: boolean;
};

export function Composer(props: ComposerProps) {
  const workspaceHost = useHost();
  let input: InputRef | undefined;
  const box = signal<ViewRef | null>(null);
  const caret = signal(0);
  const focused = signal(false);
  const files = signal<{ query: string; paths: string[] } | null>(null);
  /** The suggestion the arrows are on, for the query they were used in. */
  const moved = signal({ query: "", at: 0 });
  /** The token that Escape closed the suggestions of. */
  const dismissed = signal("");

  const text = () => props.draft.text;
  const token = (): Token | null => (focused() ? tokenAt(text(), Math.min(caret(), text().length)) : null);
  const tokenKey = () => { const at = token(); return at ? `${at.sign}${at.start}` : ""; };

  effect(() => {
    const at = token();
    if (at?.sign !== "@") return;
    const query = at.query;
    let stop = false;
    const timer = setTimeout(() => {
      void workspaceHost.quickOpen(query, 8).then((raw) => {
        if (!stop) files.set({ query, paths: (JSON.parse(raw) as { paths: string[] }).paths });
      }).catch(() => { if (!stop) files.set({ query, paths: [] }); });
    }, 60);
    return () => { stop = true; clearTimeout(timer); };
  });

  function suggestions(): Suggestion[] {
    const at = token();
    if (!at || tokenKey() === dismissed()) return [];
    if (at.sign === "/") {
      return matchingCommands(props.live?.commands ?? [], at.query).slice(0, 8).map((command) => ({
        key: command.name, name: "/" + command.name, detail: command.description ?? "", insert: "/" + command.name,
      }));
    }
    return (files()?.paths ?? []).map((path) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      return { key: path, icon: "file-text", name, detail: path.slice(0, Math.max(0, path.length - name.length - 1)), insert: mentionOf(path), attach: { kind: "file", name, path } };
    });
  }
  const open = () => suggestions().length > 0;
  const query = () => tokenKey() + (token()?.query ?? "");
  const highlighted = () => (moved().query === query() ? Math.min(moved().at, suggestions().length - 1) : 0);

  function choose(one: Suggestion | undefined) {
    const at = token();
    if (!at || !one) return;
    const next = complete(text(), at, caret(), one.insert);
    props.onDraft(next.text, one.attach ? withAttached(one.attach) : undefined);
    caret.set(next.caret);
    input?.focus();
    // The new text reaches the input with the next turn of the loop.
    setTimeout(() => input?.setSelection(next.caret), 0);
  }

  effect(() => {
    if (!open() || !workspaceHost.shown()) return;
    const move = (by: number) => { const count = suggestions().length; if (count) moved.set({ query: query(), at: (highlighted() + by + count) % count }); };
    return keymap.bind({
      up: () => move(-1),
      down: () => move(1),
      tab: () => choose(suggestions()[highlighted()]),
      escape: () => dismissed.set(tokenKey()),
    }, { when: "always", overFocused: true });
  });

  // Ctrl+Enter doesn't wait for the turn that runs.
  effect(() => {
    if (!focused() || !props.running || !workspaceHost.shown()) return;
    return keymap.bind({ "mod+enter": () => send(true) }, { when: "always", overFocused: true });
  });

  const withAttached = (one: AgentAttachment) => {
    const old = props.draft.attachments;
    return old.some((has) => has.kind === one.kind && has.name === one.name && has.path === one.path) ? old : [...old, one];
  };
  const attach = (one: AgentAttachment) => { props.onDraft(text(), withAttached(one)); input?.focus(); };
  const shown = () => shownAttachments(text(), props.draft.attachments);

  const message = (): AgentMessage => ({ text: text().trim(), attachments: props.draft.attachments });
  const empty = () => !text().trim() && props.draft.attachments.length === 0;
  const canSend = () => !empty() && !props.disabled;
  function send(now = false) {
    if (!canSend()) return;
    props.onSend(message(), now);
  }

  async function paste(event: PasteEvent) {
    // Office apps put a picture of the text beside it.
    if (event.text) return;
    for (const file of event.files) {
      const extension = imageExtension(file.type);
      if (!extension) continue;
      const bytes = new Uint8Array(await file.arrayBuffer());
      attach({ kind: "image", name: `${t("agent.attach.picture")} ${shown().filter((one) => one.kind === "image").length + 1}.${extension}`, text: base64(bytes) });
    }
    if (event.tooLarge.length) props.onError(new Error(t("agent.attach.tooLarge")));
  }

  function typeSign(sign: "@" | "/") {
    input?.focus();
    const before = sign === "/" || !text() || /\s$/.test(text()) ? "" : " ";
    const next = sign === "/" ? "/" : text() + before + "@";
    props.onDraft(next);
    caret.set(next.length);
    setTimeout(() => input?.setSelection(next.length), 0);
  }

  function openMenu() {
    const selection = props.context.selection();
    const problems = props.context.problems();
    const extra = props.menu?.() ?? [];
    void Menu.popup([
      { label: t("agent.attach.file"), onSelect: () => typeSign("@") },
      ...(selection ? [{
        label: t("agent.attach.selection", { name: selectionName(selection) }),
        onSelect: () => attach({ kind: "selection", name: selectionName(selection), path: selection.path, text: selection.text }),
      }] : []),
      { label: t("agent.attach.changes"), onSelect: () => attach({ kind: "changes", name: t("agent.attach.changesName") }) },
      ...(problems ? [{
        label: t("agent.attach.problems", { count: problems.count }),
        onSelect: () => attach({ kind: "text", name: t("agent.attach.problemsName"), text: problems.text }),
      }] : []),
      ...(props.live?.commands?.length && !text().trim() ? [{ label: t("agent.attach.command"), onSelect: () => typeSign("/") }] : []),
      ...(extra.length ? [{ type: "separator" as const }, ...extra] : []),
    ]).catch(props.onError);
  }

  const groups = () => optionGroups(props.live);
  const stops = () => Boolean(props.running && props.onStop && empty());

  return (
    <View ref={(node) => box.set(node)} style={{ borderWidth: 1, borderColor: props.tint ?? (focused() ? colors.subtle : colors.border), borderRadius: px(14), backgroundColor: colors.elevated, padding: space.cozy, gap: space.tight }}>
      <If when={open()}>
        <Overlay anchor={box() ?? undefined} placement="top" align="start" offset={px(6)} margin={px(8)} onPressOutside={() => dismissed.set(tokenKey())} style={{ ...floating(), width: px(420), padding: space.snug }}>
          <View testID="agent-suggestions">
            <Each of={suggestions()} key={(one) => one.key}>
              {(one, index) => (
                <Button testID={"agent-suggestion-" + one().key} focusable={false} onPress={() => choose(one())} hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: px(26), paddingHorizontal: space.base, borderRadius: radius.md, backgroundColor: index() === highlighted() ? colors.selected : "transparent" }}>
                  <If when={one().icon}>{(icon) => <Icon name={icon()} size={layout.iconXs} color={colors.muted} />}</If>
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{one().name}</Text>
                  <Text class="truncate" style={{ flex: 1, color: colors.subtle, fontSize: fontSize.sm }}>{one().detail}</Text>
                </Button>
              )}
            </Each>
          </View>
        </Overlay>
      </If>
      {props.banner}
      <If when={shown().length > 0}>
        <View testID="agent-attachments" style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug, paddingHorizontal: space.snug, paddingTop: space.tight }}>
          <Each of={shown()} key={(one) => `${one.kind}:${one.path ?? ""}:${one.name}`}>
            {(one) => <AttachmentChip attachment={one()} onRemove={() => props.onDraft(text(), props.draft.attachments.filter((other) => other !== one()))} />}
          </Each>
        </View>
      </If>
      <Input
        ref={(node) => { input = node; }}
        testID={props.inputID}
        multiline
        submitBehavior="submit"
        value={text()}
        placeholder={props.placeholder}
        accessibilityLabel={props.placeholder}
        autoCorrect={false}
        autoFocus={props.autoFocus}
        pasteMaxSize={MAX_PICTURE}
        onPaste={(event) => { void paste(event).catch(props.onError); }}
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onSelectionChange={({ end }) => caret.set(end)}
        onChange={({ value }) => { const grown = value.length - text().length; if (caret() === text().length && grown > 0) caret.set(value.length); props.onDraft(value); if (!tokenAt(value, Math.min(caret(), value.length))) dismissed.set(""); }}
        onSubmit={() => { if (open()) choose(suggestions()[highlighted()]); else send(); }}
        style={{ color: colors.foreground, fontSize: fontSize.base, lineHeight: px(19), backgroundColor: "transparent", paddingHorizontal: space.cozy, paddingVertical: space.snug, minHeight: props.minHeight ?? px(28), maxHeight: px(240) }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
        <IconButton testID="agent-attach" icon="plus" label={t("agent.attach")} tooltipPlacement="top" hasPopup size={layout.controlSm} iconSize={layout.iconSm} onPress={openMenu} />
        {props.leading}
        <OptionChip testID="agent-mode" options={groups().mode} disabled={props.disabled} onChoose={props.onChoose} />
        <OptionChip testID="agent-model" options={groups().model} disabled={props.disabled} onChoose={props.onChoose} />
        <View style={{ flex: 1 }} />
        <If when={props.live?.usage}>{(usage) => <UsageRing usage={usage()} />}</If>
        <If when={stops()} else={
          <IconButton testID={props.sendID} icon="arrow-up" label={props.running ? t("agent.queue.add") : props.sendLabel} tooltipPlacement="top" disabled={!canSend()} color="#ffffff"
            size={layout.controlSm} iconSize={layout.iconSm} onPress={() => send()}
            hoverStyle={{ backgroundColor: props.tint ?? colors.primary, opacity: 0.9 }}
            style={{ borderRadius: layout.controlSm / 2, backgroundColor: props.tint ?? colors.primary, marginLeft: space.snug }} />
        }>
          <IconButton testID="agent-stop" icon="square" label={t("agent.stop")} tooltipPlacement="top" color={colors.background}
            size={layout.controlSm} iconSize={px(9)} onPress={() => props.onStop?.()}
            hoverStyle={{ backgroundColor: colors.foreground, opacity: 0.85 }}
            style={{ borderRadius: layout.controlSm / 2, backgroundColor: colors.foreground, marginLeft: space.snug }} />
        </If>
      </View>
    </View>
  );
}

function selectionName(selection: { path: string; first: number; last: number }): string {
  const name = selection.path.slice(selection.path.lastIndexOf("/") + 1);
  return selection.first === selection.last ? `${name}:${selection.first}` : `${name}:${selection.first}-${selection.last}`;
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Something that goes along with a message, or went with one. */
export function AttachmentChip(props: { attachment: AgentAttachment; onRemove?: () => void; onPress?: () => void }) {
  return (
    <View testID={"agent-attached-" + props.attachment.name} style={{ flexDirection: "row", alignItems: "center", gap: space.snug, height: px(22), maxWidth: px(240), paddingLeft: space.cozy, paddingRight: props.onRemove ? space.tight : space.cozy, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background }}>
      <Icon name={ATTACHMENT_ICON[props.attachment.kind]} size={layout.iconXs} color={colors.muted} />
      <If when={props.onPress} else={<Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.label, flexShrink: 1 }}>{props.attachment.name}</Text>}>
        <Button onPress={() => props.onPress?.()} style={{ flexShrink: 1, minWidth: 0 }}>
          <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.label }}>{props.attachment.name}</Text>
        </Button>
      </If>
      <If when={Boolean(props.onRemove)}>
        <IconButton testID={"agent-detach-" + props.attachment.name} icon="x" label={t("agent.attach.remove", { name: props.attachment.name })} tooltip="" size={px(16)} iconSize={px(10)} onPress={() => props.onRemove?.()} />
      </If>
    </View>
  );
}

/** How full the model's context is, as a ring that fills. */
export function UsageRing(props: { usage: AgentUsage }) {
  const part = () => (props.usage.size > 0 ? Math.min(1, props.usage.used / props.usage.size) : 0);
  const color = () => (part() > 0.9 ? colors.destructive : part() > 0.75 ? colors.warning : colors.muted);
  const label = () => t("agent.usage", { percent: Math.round(part() * 100), used: tokensText(props.usage.used), size: tokensText(props.usage.size) }) + (props.usage.cost ? ` · ${props.usage.cost}` : "");
  return (
    <View testID="agent-usage" accessibilityLabel={label()} tooltip={hint(label())} style={{ width: layout.controlSm, height: layout.controlSm, alignItems: "center", justifyContent: "center" }}>
      <Canvas style={{ width: px(14), height: px(14) }} draw={(cx, size) => {
        const middle = size.width / 2;
        const ring = middle - 1;
        cx.lineWidth = 2;
        cx.strokeStyle = colors.border;
        cx.beginPath();
        cx.arc(middle, middle, ring, 0, Math.PI * 2);
        cx.stroke();
        if (part() <= 0) return;
        cx.strokeStyle = color();
        cx.beginPath();
        cx.arc(middle, middle, ring, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * part());
        cx.stroke();
      }} />
    </View>
  );
}

