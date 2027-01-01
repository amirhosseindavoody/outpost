// What an agent did between two things it said: one quiet line, which opens
// to its steps, and each step to its command, output and diff.
import { Scroll, Text, View, computed } from "nsh";
import { Button } from "nsh/base";
import type { JSX } from "nsh";
import { parseHoverMarkdown } from "../hoverMarkdown";
import { diffStats, workspaceRelative } from "../agentWork";
import { Icon } from "../Icon";
import { t } from "../i18n";
import { colors, font, fontSize, layout, radius, space } from "../theme";
import { StatusDot } from "../ui";
import { px } from "../uiScale";
import { durationText, failedSteps, runningStep, stepSeconds, workCounts, type ToolItem, type WorkStep } from "./activity";
import { AgentDiff, LineCounts } from "./Diff";
import { line, namedStatus, TOOL_ICON } from "./look";
import { PlanSteps } from "./PlanCard";

/** Which rows are open. A row keeps what the user chose while it changes. */
export type OpenRows = { shown: (key: string) => boolean; toggle: (key: string) => void };

type StepProps = {
  root: string;
  open: OpenRows;
  /** The time, ticking while the turn runs. */
  now: () => number;
  /** The calls that wait for the user to allow them. */
  waiting: (callId: string) => boolean;
  onOpenFile: (path: string) => void;
};

function stepTitle(step: ToolItem): string {
  return (step.toolKind === "execute" && step.command?.split("\n", 1)[0]?.trim()) || step.title;
}

function summary(steps: readonly WorkStep[]): string {
  const parts = workCounts(steps).map(({ what, count }) => t(`agent.work.${what}`, { count }));
  const text = parts.join(", ");
  return text ? text[0]!.toUpperCase() + text.slice(1) : t("agent.thought");
}

export function WorkRow(props: StepProps & { steps: WorkStep[]; rowKey: string; /** The turn still adds to it. */ live: boolean }) {
  const only = () => (props.steps.length === 1 ? props.steps[0] : undefined);
  const tools = () => props.steps.filter((step): step is ToolItem => step.kind === "tool");
  const running = () => (props.live ? runningStep(props.steps) : null);
  const shown = () => props.open.shown(props.rowKey);
  const failed = () => failedSteps(props.steps);
  /** What most of the line is about: a change before a command, a command before a look. */
  const mark = () => {
    const kinds = tools().map((step) => step.toolKind);
    const kind = (["edit", "delete", "move", "execute", "fetch", "search", "read", "other"] as const).find((one) => kinds.includes(one));
    return kind ? TOOL_ICON[kind] ?? "command" : "sparkles";
  };
  const title = () => {
    const step = running() ?? (tools().length === 1 ? tools()[0] : null);
    if (step) return stepTitle(step);
    return props.live && tools().length === 0 ? t("agent.thinking") : summary(props.steps);
  };
  return (
    <If when={only()} else={
      <View testID={"agent-work-" + props.rowKey}>
        <Button testID={"agent-work-toggle-" + props.rowKey} accessibilityState={{ expanded: shown() }} onPress={() => props.open.toggle(props.rowKey)} hoverStyle={{ backgroundColor: colors.accent }} style={line()}>
          <View style={{ width: layout.iconXs, height: layout.iconXs, alignItems: "center", justifyContent: "center" }}>
            <If when={props.live} else={<Icon name={mark()} size={layout.iconXs} color={colors.subtle} />}>
              <StatusDot activity={running() && props.waiting(running()!.id) ? "blocked" : "working"} size={px(6)} />
            </If>
          </View>
          <StepTitle text={title()} code={(running() ?? tools()[0])?.toolKind === "execute" && Boolean(running() ?? tools().length === 1)} />
          <If when={running()}>{(step) => <Progress step={step()} now={props.now()} waiting={props.waiting(step().id)} />}</If>
          <If when={!running() && failed() > 0 ? failed() : 0}>
            {(count) => <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>{t("agent.work.failed", { count: count() })}</Text>}
          </If>
          <Icon name={shown() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
        </Button>
        <If when={shown()}>
          <View style={{ marginLeft: px(3), paddingLeft: space.section, borderLeftWidth: 1, borderColor: colors.border, marginTop: space.tight }}>
            <Each of={props.steps} key={(step) => step.key}>
              {(step) => <Step step={step()} root={props.root} open={props.open} now={props.now} waiting={props.waiting} onOpenFile={props.onOpenFile} />}
            </Each>
          </View>
        </If>
      </View>
    }>
      {(step) => <Step step={step()} live={props.live} root={props.root} open={props.open} now={props.now} waiting={props.waiting} onOpenFile={props.onOpenFile} />}
    </If>
  );
}

function Step(props: StepProps & { step: WorkStep; live?: boolean }): JSX.Element {
  const tool = () => (props.step.kind === "tool" ? props.step : null);
  const thought = () => (props.step.kind === "thought" ? props.step : null);
  const plan = () => (props.step.kind === "plan" ? props.step : null);
  const permission = () => (props.step.kind === "permission" ? props.step : null);
  return (
    <>
      <If when={tool()}>{(step) => <ToolStep step={step()} root={props.root} open={props.open} now={props.now} waiting={props.waiting} onOpenFile={props.onOpenFile} />}</If>
      <If when={thought()}>
        {(step) => (
          <View testID={"agent-thought-" + step().key}>
            <Foldable open={props.open} rowKey={step().key}>
              <If when={props.live} else={<Icon name="sparkles" size={layout.iconXs} color={colors.subtle} />}><StatusDot activity="working" size={px(6)} /></If>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{props.live ? t("agent.thinking") : t("agent.thought")}</Text>
            </Foldable>
            <If when={props.open.shown(step().key)}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, lineHeight: px(18), paddingLeft: px(18), paddingBottom: space.cozy }}>{step().text.trim()}</Text>
            </If>
          </View>
        )}
      </If>
      <If when={plan()}>
        {(step) => (
          <View testID="agent-plan-step">
            <Foldable open={props.open} rowKey={step().key}>
              <Icon name="list-checks" size={layout.iconXs} color={colors.subtle} />
              <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
                {t("agent.plan")} {step().entries.filter((entry) => entry.status === "completed").length}/{step().entries.length}
              </Text>
            </Foldable>
            <If when={props.open.shown(step().key)}>
              <View style={{ paddingLeft: px(18), paddingBottom: space.cozy }}><PlanSteps entries={step().entries} /></View>
            </If>
          </View>
        )}
      </If>
      <If when={permission()}>
        {(step) => (
          <View testID="agent-permission-resolved" style={line()}>
            <Icon name="circle-x" size={layout.iconXs} color={colors.destructive} />
            <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm, flexShrink: 1 }}>{t("agent.permission.refused", { title: step().title })}</Text>
          </View>
        )}
      </If>
    </>
  );
}

/** A line that opens: a chevron shows on it while the pointer is there. */
function Foldable(props: { open: OpenRows; rowKey: string; testID?: string; children: JSX.Element }) {
  return (
    <Button testID={props.testID} class="group" accessibilityState={{ expanded: props.open.shown(props.rowKey) }} onPress={() => props.open.toggle(props.rowKey)} hoverStyle={{ backgroundColor: colors.accent }} style={line()}>
      {props.children}
      <View class={props.open.shown(props.rowKey) ? undefined : "opacity-0 group-hover:opacity-100"}>
        <Icon name={props.open.shown(props.rowKey) ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
      </View>
    </Button>
  );
}

/** How long a running call takes so far, or that it waits for its user. */
function Progress(props: { step: ToolItem; now: number; waiting: boolean }) {
  const seconds = () => stepSeconds(props.step, props.now);
  return (
    <If when={props.waiting} else={
      <If when={seconds()}>{(value) => <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{durationText(value())}</Text>}</If>
    }>
      <Text style={{ color: colors.warning, fontSize: fontSize.sm }}>{t("agent.waitingForYou")}</Text>
    </If>
  );
}

function ToolStep(props: StepProps & { step: ToolItem }) {
  const step = () => props.step;
  const active = () => step().status === "in_progress" || step().status === "pending";
  const counts = () => {
    const diff = step().diff;
    const stats = diff && step().toolKind === "edit" && !active() ? diffStats(diff) : null;
    return stats && stats.additions + stats.deletions > 0 ? stats : null;
  };
  return (
    <View testID={"agent-tool-" + step().id}>
      <Foldable open={props.open} rowKey={step().key} testID={"agent-tool-toggle-" + step().id}>
        <View testID={"agent-tool-status-" + step().id} accessibilityLabel={namedStatus("agent.toolStatus", step().status)}>
          <If when={active()} else={
            <Icon name={step().status === "failed" ? "circle-x" : TOOL_ICON[step().toolKind] ?? "command"} size={layout.iconXs} color={step().status === "failed" ? colors.destructive : colors.subtle} />
          }>
            <View style={{ width: layout.iconXs, height: layout.iconXs, alignItems: "center", justifyContent: "center" }}>
              <StatusDot activity={props.waiting(step().id) ? "blocked" : "working"} size={px(6)} />
            </View>
          </If>
        </View>
        <StepTitle text={stepTitle(step())} code={step().toolKind === "execute" && Boolean(step().command)} />
        <If when={counts()}>{(stats) => <LineCounts additions={stats().additions} deletions={stats().deletions} />}</If>
        <Progress step={step()} now={props.now()} waiting={active() && props.waiting(step().id)} />
      </Foldable>
      <If when={props.open.shown(step().key)}>
        <View style={{ paddingLeft: px(18), paddingBottom: space.base, gap: space.cozy }}>
          <ToolDetail step={step()} root={props.root} onOpenFile={props.onOpenFile} />
        </View>
      </If>
    </View>
  );
}

function ToolDetail(props: { step: ToolItem; root: string; onOpenFile: (path: string) => void }) {
  const step = () => props.step;
  const input = () => step().command || (step().diff || step().locations.length ? "" : step().rawInput);
  const nothing = () => !input() && !step().locations.length && !step().output && !step().diff;
  return (
    <>
      <If when={input()}><Code text={input()!} color={colors.codeText} /></If>
      <Each of={step().locations} key={(path) => path}>
        {(path) => (
          <Button onPress={() => props.onOpenFile(path())} style={{ alignSelf: "flex-start" }}>
            <Text style={{ color: colors.primary, fontSize: fontSize.sm, fontFamily: font.mono }}>{workspaceRelative(path(), props.root)}</Text>
          </Button>
        )}
      </Each>
      <If when={step().output}><Code text={step().output!} color={colors.foreground} /></If>
      <If when={step().diff}>{(diff) => <AgentDiff testID={"agent-diff-" + step().id} diff={diff()} />}</If>
      <If when={nothing()}><Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{t("agent.step.nothing")}</Text></If>
    </>
  );
}

function Code(props: { text: string; color: string }) {
  return (
    <Scroll style={{ maxHeight: px(180), backgroundColor: colors.surface, borderRadius: radius.md }}>
      <View style={{ padding: space.base }}>
        <Text style={{ userSelect: "text", fontFamily: font.mono, fontSize: fontSize.sm, color: props.color }}>{props.text}</Text>
      </View>
    </Scroll>
  );
}

/** A step's name; agents write code in it between backticks. */
function StepTitle(props: { text: string; code?: boolean }) {
  const spans = computed(() => {
    const block = props.code ? undefined : parseHoverMarkdown(props.text)[0];
    return block?.kind === "paragraph" ? block.spans : [{ text: props.text, code: props.code }];
  });
  return (
    <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm, flexShrink: 1 }}>
      {spans().map((span) => (span.code ? <Text style={{ fontFamily: font.mono, color: colors.codeText }}>{span.text}</Text> : span.text))}
    </Text>
  );
}
