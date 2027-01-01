// A side question: its own small conversation over the message box. Nothing
// of it joins the session's.
import { Scroll, Text, View, computed, signal } from "nsh";
import { Input } from "nsh/base";
import { agentTurnBusy, itemsAfter, pendingRequests } from "../agentTranscript";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import type { AgentView, StructuredAgents } from "../structuredAgents";
import { colors, fontSize, layout, space } from "../theme";
import { WorkingDots } from "../ui";
import { px } from "../uiScale";
import { chatRows, type ChatRow } from "./activity";
import { card, cardRow } from "./look";
import { ChatRowView } from "./Messages";
import { RequestCard, stepOf } from "./Requests";
import type { OpenRows } from "./Steps";

export function SideQuestion(props: { store: StructuredAgents; view: AgentView; root: string; open: OpenRows; now: () => number; onOpenFile: (path: string) => void; onClose: () => void }) {
  const draft = signal("");
  const info = () => props.view.info;
  const answering = () => agentTurnBusy(info().status);
  const own = computed(() => itemsAfter(props.view.transcript.items, info().copied_seq));
  const rows = computed<ChatRow[]>((before) => chatRows(own(), before ?? []));
  const pending = () => (answering() ? pendingRequests(props.view.transcript) : []);
  const canSend = () => draft().trim().length > 0 && !answering() && !props.store.busy();
  const last = (row: ChatRow) => row === rows()[rows().length - 1];
  async function send() {
    const text = draft().trim();
    if (!canSend()) return;
    draft.set("");
    if (!await props.store.send(info().id, { text })) draft.set(text);
  }
  return (
    <View testID="agent-side-panel" style={{ ...card(), borderColor: colors.info, maxHeight: px(360) }}>
      <View style={{ ...cardRow(), paddingRight: space.snug }}>
        <Icon name="message-circle-question-mark" size={layout.iconXs} color={colors.info} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.side.title")}</Text>
        <Text class="truncate" style={{ color: colors.subtle, fontSize: fontSize.sm, flex: 1 }}>{t("agent.side.hint")}</Text>
        <If when={answering()}>
          <IconButton testID="agent-side-stop" icon="square" label={t("agent.stop")} size={layout.controlXs} iconSize={px(9)} onPress={() => { void props.store.cancel(info().id); }} />
        </If>
        <IconButton testID="agent-side-close" icon="x" label={t("agent.side.close")} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
      </View>
      <Scroll testID="agent-side-transcript" style={{ minHeight: 0, flexShrink: 1 }} contentStyle={{ paddingHorizontal: space.comfy, paddingBottom: space.cozy, gap: space.base }}>
        <Each of={rows()} key={(row) => row.key}>
          {(row) => (
            <ChatRowView row={row()} live={answering() && last(row())} lastError={false} forkPoint={false} find="" found={false}
              root={props.root} open={props.open} now={props.now} waiting={(call) => pending().some((one) => one.kind === "permission" && one.toolCallId === call)}
              onOpenFile={props.onOpenFile} busy={props.store.busy} agent={() => info().agent} />
          )}
        </Each>
        <If when={answering() && pending().length === 0}><WorkingDots testID="agent-side-working" /></If>
      </Scroll>
      <Each of={pending()} key={(one) => one.key}>
        {(one) => (
          <View style={{ padding: space.cozy }}>
            <RequestCard request={one()} root={props.root} step={stepOf(own(), one().kind === "permission" ? (one() as { toolCallId?: string }).toolCallId : undefined)} busy={props.store.busy()}
              onPermission={(request, option) => { void props.store.permission(info().id, request, option); }}
              onAnswer={(request, action, content) => { void props.store.answer(info().id, request, action, content); }} />
          </View>
        )}
      </Each>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.snug, paddingVertical: space.snug, borderTopWidth: 1, borderColor: colors.border }}>
        <Input testID="agent-side-follow-up" multiline submitBehavior="submit" readonly={answering()} value={draft()} placeholder={t("agent.side.followUp")} autoCorrect={false}
          onChange={({ value }) => draft.set(value)} onSubmit={() => { void send(); }}
          style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, backgroundColor: "transparent", paddingHorizontal: space.cozy, paddingVertical: space.snug, minHeight: layout.controlSm, maxHeight: px(96) }} />
        <IconButton testID="agent-side-send" icon="arrow-up" label={t("agent.side.ask")} disabled={!canSend()} color="#ffffff" size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void send(); }}
          hoverStyle={{ backgroundColor: colors.info, opacity: 0.9 }} style={{ borderRadius: layout.controlXs / 2, backgroundColor: colors.info }} />
      </View>
    </View>
  );
}
