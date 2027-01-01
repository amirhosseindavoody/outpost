// The next step when an agent can't work yet: get its program, sign in,
// trust the workspace, or send the message again.
import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { isAgentTrustError } from "../agentTranscript";
import { Icon, type IconName } from "../Icon";
import { t } from "../i18n";
import { colors, font, fontSize, layout, space } from "../theme";
import { Button, StatusDot } from "../ui";
import { px } from "../uiScale";
import { card } from "./look";
import type { AgentEntry, AgentSignIn } from "./protocol";

function StepCard(props: { testID: string; icon: IconName; color: string; title: string; detail?: string; working?: boolean; children?: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ ...card(), flexDirection: "row", gap: space.base, padding: space.comfy }}>
      <View style={{ width: layout.iconSm, height: px(18), alignItems: "center", justifyContent: "center" }}>
        <If when={props.working} else={<Icon name={props.icon} size={layout.iconSm} color={props.color} />}><StatusDot activity="working" /></If>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: space.base }}>
        <View style={{ gap: space.tight }}>
          <Text style={{ userSelect: "text", color: colors.foreground, fontSize: fontSize.sm, lineHeight: px(18) }}>{props.title}</Text>
          <If when={props.detail}>{(text) => <Text style={{ userSelect: "text", color: colors.muted, fontSize: fontSize.sm, lineHeight: px(17) }}>{text()}</Text>}</If>
        </View>
        {props.children}
      </View>
    </View>
  );
}

const actions = () => ({ flexDirection: "row" as const, flexWrap: "wrap" as const, gap: space.snug });

/** An agent whose program isn't on the workspace's host. */
export function InstallCard(props: { agent: AgentEntry; host: string; busy: boolean; onInstall: () => void; onSettings: () => void }) {
  const agent = () => props.agent;
  const installing = () => agent().state === "installing";
  const command = () => agent().install_command?.join(" ") ?? "";
  const can = () => Boolean(agent().install) || Boolean(command());
  const detail = () => {
    if (installing()) return undefined;
    if (agent().error) return agent().error;
    if (agent().install) return t("agent.setup.installDetail", { version: agent().install ?? "" });
    return command() ? t("agent.setup.installInTerminal") : t("agent.setup.installByHand", { command: agent().command });
  };
  return (
    <StepCard testID="agent-install" icon={agent().error ? "triangle-alert" : "download"} color={agent().error ? colors.warning : colors.muted} working={installing()}
      title={t(installing() ? "agent.setup.installing" : agent().error ? "agent.setup.installFailed" : "agent.setup.missing", { agent: agent().name, host: props.host || t("agent.setup.thisComputer") })}
      detail={detail()}>
      <If when={!installing() && !agent().install && command()}>
        <Text style={{ userSelect: "text", color: colors.codeText, fontFamily: font.mono, fontSize: fontSize.sm }}>{command()}</Text>
      </If>
      <If when={!installing()}>
        <View style={actions()}>
          <If when={can()} else={<Button testID="agent-form-settings" label={t("agent.configure")} size="sm" onPress={props.onSettings} />}>
            <Button testID="agent-install-start" label={t(agent().error ? "agent.setup.again" : "agent.setup.install")} size="sm" variant="primary" disabled={props.busy} onPress={props.onInstall} />
          </If>
        </View>
      </If>
    </StepCard>
  );
}

export function SignInCard(props: { agent: string; signIn: AgentSignIn; busy: boolean; onSignIn: (method: string) => void; onShowTerminal: (id: string) => void }) {
  const methods = () => props.signIn.methods;
  return (
    <StepCard testID="agent-sign-in" icon="log-in" color={colors.primary} working={Boolean(props.signIn.terminal)}
      title={props.signIn.terminal ? t("agent.setup.signingIn", { agent: props.agent }) : t("agent.setup.signIn", { agent: props.agent })}
      detail={props.signIn.error ?? (methods().length === 1 ? methods()[0]?.description?.replaceAll("`", "") : undefined)}>
      <View style={actions()}>
        <If when={props.signIn.terminal} else={
          <Each of={methods()} key={(method) => method.id}>
            {(method, index) => (
              <Button testID={"agent-sign-in-" + method().id} size="sm" variant={index() === 0 ? "primary" : "secondary"} disabled={props.busy} tooltip={method().command?.join(" ")}
                label={methods().length === 1 ? t("agent.setup.signInButton") : method().name} onPress={() => props.onSignIn(method().id)} />
            )}
          </Each>
        }>
          {(terminal) => <Button testID="agent-sign-in-terminal" icon="terminal" size="sm" label={t("agent.setup.showTerminal")} onPress={() => props.onShowTerminal(terminal())} />}
        </If>
      </View>
    </StepCard>
  );
}

/** A turn that failed, in the agent's words, and what to do about it. */
export function FailedCard(props: { testID: string; message: string; agent: string; busy: boolean; onTrust?: () => void; onRetry?: () => void }) {
  const trust = () => isAgentTrustError(props.message);
  return (
    <StepCard testID={props.testID} icon={trust() ? "shield-alert" : "triangle-alert"} color={trust() ? colors.warning : colors.destructive}
      title={trust() ? t("agent.trustRequired", { agent: props.agent || t("agent.form.agent") }) : props.message}>
      <If when={Boolean(trust() ? props.onTrust : props.onRetry)}>
        <View style={actions()}>
          <Button testID={trust() ? "agent-trust-workspace" : "agent-retry"} size="sm" variant={trust() ? "primary" : "secondary"} icon={trust() ? undefined : "rotate-ccw"} disabled={props.busy}
            label={trust() ? t("trust.trust") : t("agent.retry")} onPress={() => (trust() ? props.onTrust : props.onRetry)?.()} />
        </View>
      </If>
    </StepCard>
  );
}
