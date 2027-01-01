// What a session made and uses, beside its conversation. A box shows only
// when it has something to say.
import { Clipboard, Scroll, Text, View, openUrl, signal } from "nsh";
import { Button } from "nsh/base";
import type { JSX } from "nsh";
import { agentTurnBusy, itemsAfter, workspaceFolderLabel, type AgentPlanEntry, type AgentSessionInfo } from "../agentTranscript";
import type { AgentArtifact } from "../agentWork";
import { Icon, IconButton, type IconName } from "../Icon";
import { t } from "../i18n";
import type { AgentView } from "../structuredAgents";
import { colors, fontSize, layout, radius, space } from "../theme";
import { hint, StatusDot } from "../ui";
import { px } from "../uiScale";
import { tokensText } from "./activity";
import { ChangeLetter, changeTotals, FileName, type FileChange } from "./Changes";
import { LineCounts } from "./Diff";
import { agentStatusLabel, sessionTitle } from "./look";
import { PlanSteps } from "./PlanCard";

export const SIDE_WIDTH = 248;

export function SideColumn(props: {
  info: AgentSessionInfo;
  root: string;
  branch: string;
  files: FileChange[];
  plan: AgentPlanEntry[];
  artifacts: AgentArtifact[];
  sides: AgentView[];
  forks: AgentView[];
  busy: boolean;
  onReview: (label: string | null) => void;
  onOpenFile: (path: string) => void;
  onOpenSide: (id: string) => void;
  onDeleteSide: (id: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const usage = () => props.info.live?.usage;
  // A created file that the changes list too would say the same twice.
  const made = () => props.artifacts.flatMap((one) => (one.kind === "file" && !props.files.some((file) => file.path === one.path) ? [one] : []));
  const snippets = () => props.artifacts.flatMap((one) => (one.kind === "code" ? [one] : []));
  const links = () => props.artifacts.flatMap((one) => (one.kind === "link" ? [one] : []));
  const part = () => { const shown = usage(); return shown && shown.size > 0 ? Math.min(1, shown.used / shown.size) : 0; };
  return (
    <Scroll testID="agent-side-column" style={{ width: px(SIDE_WIDTH), flexGrow: 0, flexShrink: 0 }} contentStyle={{ padding: space.base, paddingLeft: 0, gap: space.base }}>
      <If when={props.plan.length > 0}>
        <Box testID="agent-box-plan" title={t("agent.plan")} trailing={<Note text={`${props.plan.filter((entry) => entry.status === "completed").length}/${props.plan.length}`} />}>
          <View style={{ paddingHorizontal: space.cozy, paddingVertical: space.tight }}><PlanSteps entries={props.plan} /></View>
        </Box>
      </If>
      <If when={props.files.length > 0}>
        <Box testID="agent-box-changes" title={t("agent.tab.changes")} onPress={() => props.onReview(null)}
          trailing={<LineCounts additions={changeTotals(props.files).additions} deletions={changeTotals(props.files).deletions} />}>
          <Each of={props.files} key={(file) => file.label}>
            {(file) => (
              <Row testID={"agent-box-change-" + file().label} onPress={() => props.onReview(file().label)}>
                <ChangeLetter status={file().status} />
                <View style={{ flex: 1, minWidth: 0 }}><FileName label={file().label} /></View>
                <If when={file().pending}>
                  <View accessibilityLabel={t("agent.review.toReview")} style={{ width: px(6), height: px(6), borderRadius: px(3), backgroundColor: colors.primary }} />
                </If>
              </Row>
            )}
          </Each>
        </Box>
      </If>
      <If when={usage()}>
        {(shown) => (
          <Box testID="agent-box-context" title={t("agent.box.context")} trailing={<Note text={`${Math.round(part() * 100)}%`} />}>
            <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.snug, gap: space.cozy }}>
              <View style={{ height: px(3), borderRadius: px(2), backgroundColor: colors.selected, overflow: "hidden" }}>
                <View style={{ width: `${Math.round(part() * 100)}%`, height: px(3), backgroundColor: part() > 0.9 ? colors.destructive : part() > 0.75 ? colors.warning : colors.primary }} />
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Note text={t("agent.box.tokens", { used: tokensText(shown().used), size: tokensText(shown().size) })} />
                <If when={shown().cost}>{(cost) => <Note text={cost()} />}</If>
              </View>
            </View>
          </Box>
        )}
      </If>
      <If when={made().length > 0}>
        <Box testID="agent-box-files" title={t("agent.artifacts.files")}>
          <Each of={made()} key={(file) => file.key}>
            {(file) => (
              <Row testID={"agent-artifact-file-" + file().label} onPress={() => props.onOpenFile(file().path)}>
                <Icon name="file-plus" size={layout.iconXs} color={colors.subtle} />
                <FileName label={file().label} />
              </Row>
            )}
          </Each>
        </Box>
      </If>
      <If when={snippets().length > 0}>
        <Box testID="agent-box-code" title={t("agent.artifacts.code")}>
          <Each of={snippets()} key={(block) => block.key}>
            {(block) => <Snippet language={block().language} code={block().code} lines={block().lines} />}
          </Each>
        </Box>
      </If>
      <If when={links().length > 0}>
        <Box testID="agent-box-links" title={t("agent.artifacts.links")}>
          <Each of={links()} key={(link) => link.key}>
            {(link) => (
              <Row testID="agent-artifact-link" tooltip={link().url} onPress={() => { void openUrl(link().url); }}>
                <Icon name="link" size={layout.iconXs} color={colors.subtle} />
                <Label text={link().label.replace(/^https?:\/\//, "")} />
              </Row>
            )}
          </Each>
        </Box>
      </If>
      <If when={props.sides.length > 0}>
        <Box testID="agent-box-sides" title={t("agent.artifacts.sides")}>
          <Each of={props.sides} key={(view) => view.info.id}>
            {(view) => (
              <View class="group" style={{ flexDirection: "row", alignItems: "center" }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Row testID={"agent-artifact-side-" + view().info.id} tooltip={sideAnswer(view())} onPress={() => props.onOpenSide(view().info.id)}>
                    <If when={agentTurnBusy(view().info.status)} else={<Icon name="message-circle-question-mark" size={layout.iconXs} color={colors.subtle} />}><StatusDot activity="working" size={px(6)} /></If>
                    <Label text={sessionTitle(view())} />
                  </Row>
                </View>
                <IconButton onRowHover testID={"agent-artifact-side-delete-" + view().info.id} icon="trash-2" label={t("agent.side.delete")} disabled={props.busy} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onDeleteSide(view().info.id)} />
              </View>
            )}
          </Each>
        </Box>
      </If>
      <If when={props.forks.length > 0}>
        <Box testID="agent-box-forks" title={t("agent.artifacts.forks")}>
          <Each of={props.forks} key={(view) => view.info.id}>
            {(view) => (
              <Row testID={"agent-artifact-fork-" + view().info.id} tooltip={agentStatusLabel(view().info.status)} onPress={() => props.onOpenSession(view().info.id)}>
                <Icon name="git-fork" size={layout.iconXs} color={colors.subtle} />
                <Label text={sessionTitle(view())} />
              </Row>
            )}
          </Each>
        </Box>
      </If>
      <Box testID="agent-box-place" title={t("agent.box.place")}>
        <Fact icon="bot" text={props.info.agent} />
        <Fact icon="folder" text={workspaceFolderLabel(props.info.cwd, props.root)} />
        <If when={props.branch}><Fact icon="git-branch" text={props.branch} /></If>
      </Box>
    </Scroll>
  );
}

function Box(props: { testID: string; title: string; trailing?: JSX.Element; onPress?: () => void; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ borderRadius: px(10), borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, padding: space.snug }}>
      <Button disabled={!props.onPress} onPress={props.onPress} style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(24), paddingHorizontal: space.cozy }}>
        <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 500 }}>{props.title}</Text>
        {props.trailing}
      </Button>
      {props.children}
    </View>
  );
}

function Row(props: { testID: string; tooltip?: string; onPress: () => void; children: JSX.Element }) {
  return (
    <Button testID={props.testID} tooltip={hint(props.tooltip)} onPress={props.onPress} hoverStyle={{ backgroundColor: colors.accent }}
      style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(24), paddingHorizontal: space.cozy, borderRadius: radius.md }}>
      {props.children}
    </Button>
  );
}

const Label = (props: { text: string }) => <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>{props.text}</Text>;
const Note = (props: { text: string }) => <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>{props.text}</Text>;

function Fact(props: { icon: IconName; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(22), paddingHorizontal: space.cozy }}>
      <Icon name={props.icon} size={layout.iconXs} color={colors.subtle} />
      <Text class="truncate" style={{ flex: 1, color: colors.muted, fontSize: fontSize.sm }}>{props.text}</Text>
    </View>
  );
}

function Snippet(props: { language: string; code: string; lines: number }) {
  const copied = signal(false);
  return (
    <Row testID="agent-artifact-copy" tooltip={t("agent.artifacts.copy")} onPress={() => {
      void Clipboard.writeText(props.code).then(() => { copied.set(true); setTimeout(() => copied.set(false), 1500); }).catch(() => {});
    }}>
      <Icon name={copied() ? "check" : "code"} size={layout.iconXs} color={copied() ? colors.success : colors.subtle} />
      <Label text={props.code.split("\n").find((line) => line.trim())?.trim() ?? (props.language || t("agent.artifacts.snippet"))} />
      <Note text={t("agent.artifacts.lines", { count: props.lines })} />
    </Row>
  );
}

/** The newest answer in a side question. */
function sideAnswer(view: AgentView): string {
  const answer = itemsAfter(view.transcript.items, view.info.copied_seq).findLast((item) => item.kind === "assistant" && item.text.trim());
  return answer?.kind === "assistant" ? answer.text.trim().split(/\r?\n/, 1)[0] ?? "" : "";
}
