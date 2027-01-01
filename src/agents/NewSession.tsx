// A session before its first message: the message box in the middle, with the
// agent, its mode and its model to choose, and what the agent needs first.
import { Scroll, Text, View, effect, signal } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { Icon } from "../Icon";
import { t } from "../i18n";
import { NEW_SESSION, type StructuredAgents } from "../structuredAgents";
import { colors, fontSize, layout, radius, space } from "../theme";
import { Appear, hint, popoverStyle, StatusDot, WorkingDots } from "../ui";
import { px } from "../uiScale";
import { Composer } from "./Composer";
import { chip, column } from "./look";
import type { AgentEntry, AgentMessage } from "./protocol";
import type { SessionHost } from "./SessionView";
import { FailedCard, InstallCard, SignInCard } from "./Setup";

export function NewSession(props: SessionHost & { store: StructuredAgents }) {
  const store = props.store;
  const chosen = signal("");
  const folder = signal("");
  const choosing = signal(false);
  const starting = signal(false);

  const agents = () => store.catalog();
  // The agent of the last session, else the first that can start.
  effect(() => {
    const list = agents();
    if (!list.length || list.some((agent) => agent.name === chosen())) return;
    const recent = Object.values(store.views()).sort((left, right) => right.info.updated_ms - left.info.updated_ms)
      .find((view) => list.some((agent) => agent.name === view.info.agent && agent.state === "ready"));
    chosen.set(recent?.info.agent ?? (list.find((agent) => agent.state === "ready") ?? list[0]!).name);
  });
  const agent = () => agents().find((entry) => entry.name === chosen());
  const ready = () => agent()?.state === "ready";
  const needsTrust = () => Boolean(agent()?.needs_trust) && store.restricted();
  effect(() => {
    const name = chosen();
    const cwd = folder().trim() || undefined;
    if (!name || !ready() || !props.connected || store.restricted()) return;
    const timer = setTimeout(() => { void store.prepare(name, cwd); }, cwd ? 400 : 0);
    return () => clearTimeout(timer);
  });
  const prepared = () => { const draft = store.prepared(); return draft?.agent === chosen() ? draft : null; };
  const connecting = () => prepared()?.status === "starting";

  async function start(message: AgentMessage) {
    const name = chosen();
    if (!name || !ready()) return;
    const before = store.draftOf(NEW_SESSION);
    starting.set(true);
    store.setDraft(NEW_SESSION, "", []);
    const id = await store.start({ agent: name, cwd: folder().trim() || undefined, message });
    starting.set(false);
    if (!id) store.setDraft(NEW_SESSION, before.text, before.attachments);
  }

  function choose(entry: AgentEntry) {
    chosen.set(entry.name);
    choosing.set(false);
  }

  return (
    <Scroll testID="agent-new-form" style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1, justifyContent: "center", padding: space.page }}>
      <View style={{ ...column(), gap: space.section, paddingBottom: "12%" }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.title, fontWeight: 500, textAlign: "center", paddingBottom: space.cozy }}>{t("agent.form.heading")}</Text>
        <Composer
          draft={store.draftOf(NEW_SESSION)}
          onDraft={(text, attachments) => store.setDraft(NEW_SESSION, text, attachments)}
          live={prepared()?.live}
          context={props.context}
          placeholder={t("agent.form.promptPlaceholder")}
          inputID="agent-prompt"
          sendID="agent-start"
          sendLabel={t("agent.form.start")}
          disabled={!props.connected || !ready() || starting() || needsTrust()}
          minHeight={px(64)}
          autoFocus
          onSend={(message) => { void start(message); }}
          onChoose={(option, value) => { const draft = prepared(); if (draft) void store.choose(draft.id, option, value); }}
          onError={props.onError}
          leading={
            <>
              <Popover open={choosing()} onOpenChange={({ open }) => choosing.set(open)} placement="top" align="start" offset={px(6)} margin={px(8)}
                popupStyle={popoverStyle({ padding: space.snug, gap: 0, width: px(260), maxHeight: px(380) })}
                trigger={
                  <Button testID="agent-pick-agent" accessibilityLabel={`${t("agent.form.agent")}: ${chosen()}`} tooltip={hint(t("agent.form.agent"))} hoverStyle={{ backgroundColor: colors.accent }} style={chip()}>
                    <If when={connecting()} else={<Icon name="bot" size={layout.iconXs} color={colors.muted} />}><StatusDot activity="working" size={px(6)} /></If>
                    <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flexShrink: 1 }}>{chosen() || t("agent.form.agent")}</Text>
                    <Icon name="chevron-down" size={px(10)} color={colors.subtle} />
                  </Button>
                }>
                <Appear enter="fadeInUp">
                  <Scroll style={{ maxHeight: px(370) }}>
                    <View>
                      <Each of={agents()} key={(entry) => entry.name}>
                        {(entry) => (
                          <Button testID={"agent-choice-" + entry().name} selected={entry().name === chosen()} onPress={() => choose(entry())} hoverStyle={{ backgroundColor: colors.accent }}
                            style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: layout.controlMd, paddingHorizontal: space.base, borderRadius: radius.md }}>
                            <Text class="truncate" style={{ flex: 1, color: entry().state === "ready" ? colors.foreground : colors.subtle, fontSize: fontSize.sm }}>{entry().name}</Text>
                            <If when={entry().state === "installing"}><StatusDot activity="working" size={px(6)} /></If>
                            <If when={entry().state === "missing"}><Icon name="download" size={layout.iconXs} color={colors.subtle} /></If>
                            <If when={entry().name === chosen()}><Icon name="check" size={layout.iconXs} color={colors.primary} /></If>
                          </Button>
                        )}
                      </Each>
                    </View>
                  </Scroll>
                </Appear>
              </Popover>
            </>
          }
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.cozy }}>
          <Icon name="folder" size={layout.iconXs} color={colors.subtle} />
          <Input testID="agent-folder" accessibilityLabel={t("agent.form.folder")} value={folder()} placeholder={props.root.split(/[\\/]/).filter(Boolean).pop() || t("agent.form.folderPlaceholder")} autoCorrect={false}
            onChange={({ value }) => folder.set(value)}
            style={{ flex: 1, maxWidth: px(280), color: colors.muted, fontSize: fontSize.sm, backgroundColor: "transparent", paddingHorizontal: space.snug, height: layout.controlSm }} />
          <View style={{ flex: 1 }} />
          <If when={props.branch}>
            <Icon name="git-branch" size={layout.iconXs} color={colors.subtle} />
            <Text class="truncate" style={{ maxWidth: px(200), color: colors.muted, fontSize: fontSize.sm }}>{props.branch}</Text>
          </If>
        </View>
        <If when={agents().length === 0 && props.connected}>
          <Text testID="agent-no-agents" style={{ color: colors.muted, fontSize: fontSize.sm, textAlign: "center" }}>{t("agent.form.noAgents")}</Text>
        </If>
        <If when={!ready() ? agent() : undefined}>
          {(entry) => <InstallCard agent={entry()} host={props.host} busy={store.busy()} onInstall={() => { void store.install(entry()); }} onSettings={props.onSettings} />}
        </If>
        <If when={prepared()?.live?.sign_in}>
          {(need) => <SignInCard agent={chosen()} signIn={need()} busy={store.busy()} onSignIn={(method) => { const draft = prepared(); if (draft) void store.signIn(draft.id, method); }} onShowTerminal={props.onShowTerminal} />}
        </If>
        <If when={ready() && needsTrust()}>
          <FailedCard testID="agent-needs-trust" message="workspace trust" agent={chosen()} busy={store.busy()} onTrust={props.onTrustWorkspace} />
        </If>
        <If when={ready() && !prepared()?.live?.sign_in ? store.prepareError() || prepared()?.error : ""}>
          {(message) => <FailedCard testID="agent-prepare-error" message={message()} agent={chosen()} busy={store.busy()} onTrust={props.onTrustWorkspace} onRetry={() => { void store.prepare(chosen(), folder().trim() || undefined); }} />}
        </If>
        <If when={starting()}><View style={{ alignItems: "center" }}><WorkingDots /></View></If>
      </View>
    </Scroll>
  );
}
