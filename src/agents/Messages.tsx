// One row of a conversation: what the user wrote, what the agent said, and
// the lines between.
import { Clipboard, Text, View, openUrl, signal, type Bounds } from "nsh";
import { Button, TextView } from "nsh/base";
import type { JSX } from "nsh";
import { itemSeq, type TranscriptItem } from "../agentTranscript";
import { Icon, IconButton, type IconName } from "../Icon";
import { t } from "../i18n";
import { resolveMarkdownTarget } from "../MarkdownPreview";
import { colors, font, fontSize, layout, radius, space } from "../theme";
import { px } from "../uiScale";
import type { ChatRow } from "./activity";
import { AttachmentChip } from "./Composer";
import { column } from "./look";
import { shownAttachments } from "./mentions";
import { FailedCard } from "./Setup";
import { WorkRow, type OpenRows } from "./Steps";

type Item = Extract<ChatRow, { kind: "item" }>["item"];
export type UserItem = Extract<TranscriptItem, { kind: "user" }>;

/** More of a message than this folds. */
const LONG_TEXT = 1400;
const LONG_LINES = 14;

export type Passage = { text: string; bounds: Bounds };

export type RowActions = {
  root: string;
  open: OpenRows;
  now: () => number;
  waiting: (callId: string) => boolean;
  onOpenFile: (path: string) => void;
  /** Selected text of a reply and where it is, to quote; null once nothing is selected. */
  onSelect?: (passage: Passage | null) => void;
  onTrust?: () => void;
  onRetry?: () => void;
  /** Forks the conversation from before a message. */
  onFork?: (message: UserItem) => void;
  /** Puts the files back as they were before a message. */
  onRestore?: (message: UserItem) => void;
  busy: () => boolean;
  agent: () => string;
};

export function ChatRowView(props: RowActions & {
  row: ChatRow;
  /** The turn still adds to this row. */
  live: boolean;
  /** The error that the last turn ended with. */
  lastError: boolean;
  /** The last row that a fork copied; its own turns start below. */
  forkPoint: boolean;
  /** What the search in the session looks for. */
  find: string;
  found: boolean;
}) {
  const item = () => (props.row.kind === "item" ? props.row.item : null);
  const work = () => (props.row.kind === "work" ? props.row : null);
  const of = <K extends Item["kind"]>(kind: K) => {
    const shown = item();
    return shown?.kind === kind ? (shown as Extract<Item, { kind: K }>) : null;
  };
  return (
    <View style={{ ...column(), ...(props.found ? { backgroundColor: colors.accent, borderRadius: radius.md } : {}) }}>
      <If when={work()}>
        {(row) => <WorkRow steps={row().steps} rowKey={row().key} live={props.live} root={props.root} open={props.open} now={props.now} waiting={props.waiting} onOpenFile={props.onOpenFile} />}
      </If>
      <If when={of("user")}>{(message) => <UserMessage item={message()} actions={props} />}</If>
      <If when={of("assistant")}>
        {(reply) => <Reply text={reply().text} live={props.live} find={props.find} onOpenFile={props.onOpenFile} onSelect={props.onSelect} />}
      </If>
      <If when={of("question")}>
        {(question) => (
          <View testID="agent-question-answered" style={{ gap: space.snug, borderLeftWidth: 2, borderColor: colors.border, paddingLeft: space.comfy }}>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{question().message}</Text>
            <If when={question().answers.length > 0} else={
              <Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{t(question().action === "accept" ? "agent.question.opened" : "agent.question.skipped")}</Text>
            }>
              <Each of={question().answers} key={(answer, index) => `${index}:${answer.title}`}>
                {(answer) => <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{question().answers.length > 1 ? `${answer().title}: ${answer().answer}` : answer().answer}</Text>}
              </Each>
            </If>
          </View>
        )}
      </If>
      <If when={of("notice")}>
        {(notice) => <Line testID="agent-notice" icon={notice().warning ? "triangle-alert" : "info"} color={notice().warning ? colors.warning : colors.subtle} text={notice().text} />}
      </If>
      <If when={of("error")}>
        {(error) => <FailedCard testID="agent-error" message={error().message} agent={props.agent()} busy={props.busy()} onTrust={props.lastError ? props.onTrust : undefined} onRetry={props.lastError ? props.onRetry : undefined} />}
      </If>
      <If when={of("done")?.stopReason}>
        {(reason) => <Line icon="info" color={colors.subtle} text={reason() === "cancelled" || reason() === "canceled" ? t("agent.stoppedByYou") : t("agent.done", { reason: reason() })} />}
      </If>
      <If when={props.forkPoint}>
        <View testID="agent-fork-point" style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, marginTop: space.group }}>
          <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
          <Icon name="git-fork" size={layout.iconXs} color={colors.subtle} />
          <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{t("agent.forkPoint")}</Text>
          <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
        </View>
      </If>
    </View>
  );
}

function Line(props: { testID?: string; icon: IconName; color: string; text: string }) {
  return (
    <View testID={props.testID} style={{ flexDirection: "row", gap: space.cozy }}>
      <Icon name={props.icon} size={layout.iconXs} color={props.color} style={{ marginTop: px(3) }} />
      <Text style={{ flex: 1, userSelect: "text", color: colors.muted, fontSize: fontSize.sm, lineHeight: px(18) }}>{props.text}</Text>
    </View>
  );
}

/** A small button that shows while the pointer is on the message. */
function Action(props: { testID: string; icon: IconName; label: string; disabled?: boolean; onPress: () => void }) {
  return <IconButton onRowHover testID={props.testID} icon={props.icon} label={props.label} disabled={props.disabled} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onPress} />;
}

/** Copies `text`, and says so with a check for a moment. */
function CopyAction(props: { testID: string; text: () => string }) {
  const copied = signal(false);
  return (
    <Action testID={props.testID} icon={copied() ? "check" : "copy"} label={t(copied() ? "agent.copied" : "agent.copy")} onPress={() => {
      void Clipboard.writeText(props.text()).then(() => { copied.set(true); setTimeout(() => copied.set(false), 1500); }).catch(() => {});
    }} />
  );
}

function UserMessage(props: { item: UserItem; actions: RowActions }) {
  const item = () => props.item;
  const attached = () => shownAttachments(item().text, item().attachments);
  const long = () => item().text.length > LONG_TEXT || item().text.split("\n").length > LONG_LINES;
  const unfolded = () => props.actions.open.shown(item().key);
  const files = (path: string | undefined, kind: string) => (path && (kind === "file" || kind === "selection") ? () => props.actions.onOpenFile(path) : undefined);
  return (
    <View class="group" style={{ flexDirection: "row-reverse", alignItems: "flex-end", gap: space.snug, marginTop: space.cozy }}>
      <View testID="agent-user" style={{ maxWidth: "82%", backgroundColor: colors.accent, borderRadius: px(14), paddingHorizontal: space.section, paddingVertical: space.base, gap: space.cozy }}>
        <If when={attached().length > 0}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug }}>
            <Each of={attached()} key={(one, index) => `${index}:${one.name}`}>
              {(one) => <AttachmentChip attachment={one()} onPress={files(one().path, one().kind)} />}
            </Each>
          </View>
        </If>
        <If when={item().text}>
          <Text style={{ numberOfLines: long() && !unfolded() ? LONG_LINES - 4 : 0, userSelect: "text", color: colors.foreground, fontSize: fontSize.base, lineHeight: px(19) }}>{item().text}</Text>
        </If>
        <If when={long()}>
          <Button testID="agent-user-more" onPress={() => props.actions.open.toggle(item().key)}>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t(unfolded() ? "agent.showLess" : "agent.showMore")}</Text>
          </Button>
        </If>
      </View>
      <View style={{ flexDirection: "row", paddingBottom: space.cozy }}>
        <CopyAction testID={"agent-copy-" + item().key} text={() => item().text} />
        <If when={Boolean(props.actions.onRestore)}>
          <Action testID={"agent-restore-" + String(itemSeq(item()))} icon="undo-2" label={t("agent.restore")} disabled={props.actions.busy()} onPress={() => props.actions.onRestore?.(item())} />
        </If>
        <If when={Boolean(props.actions.onFork)}>
          <Action testID={"agent-fork-from-" + String(itemSeq(item()))} icon="git-fork" label={t("agent.forkFrom")} disabled={props.actions.busy()} onPress={() => props.actions.onFork?.(item())} />
        </If>
      </View>
    </View>
  );
}

function Reply(props: { text: string; live: boolean; find: string; onOpenFile: (path: string) => void; onSelect?: (passage: Passage | null) => void }) {
  return (
    <View testID="agent-assistant" class="group">
      <AgentMarkdown markdown={props.text} live={props.live} find={props.find} onOpenFile={props.onOpenFile} onSelect={props.onSelect} />
      <If when={!props.live}>
        <View style={{ position: "absolute", right: 0, top: px(-2), backgroundColor: colors.background, borderRadius: radius.base }} class="opacity-0 group-hover:opacity-100">
          <CopyAction testID="agent-copy-reply" text={() => props.text} />
        </View>
      </If>
    </View>
  );
}

/** Where `find` is in the plain text of `markdown`. */
function matches(markdown: string, find: string): { start: number; end: number }[] {
  const needle = find.trim().toLowerCase();
  if (!needle) return [];
  const text = TextView.plainText(TextView.parse(markdown)).toLowerCase();
  const found: { start: number; end: number }[] = [];
  for (let at = text.indexOf(needle); at >= 0 && found.length < 200; at = text.indexOf(needle, at + needle.length)) found.push({ start: at, end: at + needle.length });
  return found;
}

export function AgentMarkdown(props: { markdown: string; live?: boolean; find?: string; onOpenFile: (path: string) => void; onSelect?: (passage: Passage | null) => void }): JSX.Element {
  return (
    <TextView
      markdown={props.markdown}
      options={{ streaming: props.live === true }}
      selectable
      links="report"
      codeBlockActions={[{ id: "copy", label: t("agent.artifacts.copy") }]}
      searchMatches={props.find ? matches(props.markdown, props.find) : []}
      onSelectionChange={({ text, pageBounds, dragging }) => { if (!dragging) props.onSelect?.(text.trim() && pageBounds ? { text, bounds: pageBounds } : null); }}
      onLinkPress={({ url }) => {
        // Agents name files of the computer by their full path.
        const target = resolveMarkdownTarget(url.startsWith("/") ? "/agent.md" : "agent.md", url);
        if (target.kind === "workspace" || target.kind === "outside") props.onOpenFile(target.location?.path ?? target.path);
        else if (target.kind === "external") void openUrl(target.url);
      }}
      styles={{
        root: { color: colors.foreground, fontSize: fontSize.base, lineHeight: px(20), gap: space.base },
        heading: { color: colors.foreground, fontWeight: 600 },
        link: { color: colors.primary },
        code: { fontFamily: font.mono, fontSize: fontSize.sm, backgroundColor: colors.accent, color: colors.codeText },
        codeBlock: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg },
        codeBlockCode: { fontFamily: font.mono, fontSize: fontSize.sm, color: colors.codeText, padding: space.base },
        blockquote: { borderLeftWidth: 2, borderColor: colors.border, paddingLeft: space.section, color: colors.muted },
      }}
    />
  );
}

