// The agent's plan: how far it is and its current step above the message box,
// and every step when opened.
import { Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import type { AgentPlanEntry } from "../agentTranscript";
import { Icon } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, space } from "../theme";
import { StatusDot } from "../ui";
import { px } from "../uiScale";
import { card, cardRow, namedStatus } from "./look";

export function PlanCard(props: { entries: AgentPlanEntry[] }) {
  const open = signal(false);
  const done = () => props.entries.filter((entry) => entry.status === "completed").length;
  const current = () => (props.entries.find((entry) => entry.status === "in_progress") ?? props.entries.find((entry) => entry.status !== "completed"))?.content ?? "";
  return (
    <View testID="agent-plan" style={card()}>
      <Button testID="agent-plan-toggle" accessibilityState={{ expanded: open() }} onPress={() => open.set(!open())} hoverStyle={{ backgroundColor: colors.accent }} style={cardRow()}>
        <Icon name="list-checks" size={layout.iconXs} color={colors.muted} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.plan")} {done()}/{props.entries.length}</Text>
        <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm, flex: 1 }}>{open() ? "" : current()}</Text>
        <Icon name={open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
      </Button>
      <If when={open()}>
        <View style={{ paddingHorizontal: space.comfy, paddingBottom: space.comfy }}><PlanSteps entries={props.entries} /></View>
      </If>
    </View>
  );
}

export function PlanSteps(props: { entries: AgentPlanEntry[] }) {
  return (
    <View style={{ gap: space.snug }}>
      <Each of={props.entries} key={(entry, index) => `${index}:${entry.content}`}>
        {(entry) => {
          const done = () => entry().status === "completed";
          const active = () => entry().status === "in_progress";
          return (
            <View accessibilityLabel={`${entry().content}: ${namedStatus("agent.planStatus", entry().status)}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: space.base }}>
              <View style={{ width: layout.iconXs, height: px(18), alignItems: "center", justifyContent: "center" }}>
                <If when={done()} else={
                  <If when={active()} else={<View style={{ width: px(7), height: px(7), borderRadius: px(4), borderWidth: 1, borderColor: colors.subtle }} />}>
                    <StatusDot activity="working" />
                  </If>
                }>
                  <Icon name="check" size={layout.iconXs} color={colors.success} />
                </If>
              </View>
              <Text style={{ flex: 1, color: done() ? colors.subtle : active() ? colors.foreground : colors.muted, fontSize: fontSize.sm, lineHeight: px(18) }}>{entry().content}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
