// What an agent waits for its user with, above the message box: a permission
// with what it would do, and a question as a small form.
import { Scroll, Text, View, openUrl, signal } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { workspaceRelative } from "../agentWork";
import { Icon } from "../Icon";
import { t } from "../i18n";
import type { PendingRequest, TranscriptItem } from "../agentTranscript";
import { colors, font, fontSize, layout, radius, space } from "../theme";
import { Button, Switch } from "../ui";
import { px } from "../uiScale";
import type { ToolItem } from "./activity";
import { FileName } from "./Changes";
import { AgentDiff } from "./Diff";
import { card, cardRow } from "./look";
import type { AgentAnswer, AgentField } from "./protocol";

type Permission = Extract<PendingRequest, { kind: "permission" }>;
type Question = Extract<PendingRequest, { kind: "question" }>;

export function RequestCard(props: {
  request: PendingRequest;
  /** The call a permission is for, when the agent named it. */
  step?: ToolItem;
  root: string;
  busy: boolean;
  onPermission: (requestId: string, optionId?: string) => void;
  onAnswer: (requestId: string, action: AgentAnswer, content?: Record<string, unknown>) => void;
}) {
  const permission = () => (props.request.kind === "permission" ? props.request : null);
  const question = () => (props.request.kind === "question" ? props.request : null);
  return (
    <>
      <If when={permission()}>
        {(request) => <PermissionCard request={request()} step={props.step} root={props.root} busy={props.busy} onChoose={(option) => props.onPermission(request().requestId, option)} />}
      </If>
      <If when={question()}>
        {(request) => <QuestionCard request={request()} busy={props.busy} onAnswer={(action, content) => props.onAnswer(request().requestId, action, content)} />}
      </If>
    </>
  );
}

const refuses = (kind: string) => /reject|deny|cancel/i.test(kind);

/** The call a permission is for, in the turn it belongs to. */
export function stepOf(items: readonly TranscriptItem[], callId: string | undefined): ToolItem | undefined {
  if (!callId) return undefined;
  return items.findLast((item): item is ToolItem => item.kind === "tool" && item.id === callId);
}

function PermissionCard(props: { request: Permission; step?: ToolItem; root: string; busy: boolean; onChoose: (optionId?: string) => void }) {
  const command = () => props.step?.command ?? "";
  const canRefuse = () => props.request.options.some((option) => refuses(option.kind));
  // The command below says it better than a title that repeats it.
  const title = () => (command() && props.request.title.includes(command()) ? t("agent.permission.run") : props.request.title);
  const file = () => {
    const path = props.step?.locations.length === 1 && !command() ? workspaceRelative(props.step.locations[0]!, props.root) : "";
    return title().includes(path.slice(path.lastIndexOf("/") + 1)) ? "" : path;
  };
  const first = () => props.request.options.find((option) => option.kind === "allow_once") ?? props.request.options.find((option) => !refuses(option.kind));
  return (
    <View testID={"agent-permission-" + props.request.requestId} style={{ ...card(), borderColor: colors.warning }}>
      <View style={{ ...cardRow(), paddingTop: space.tight }}>
        <Icon name="shield-alert" size={layout.iconXs} color={colors.warning} />
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500, flexShrink: 1 }}>{title()}</Text>
        <If when={file()}>{(path) => <FileName label={path()} />}</If>
      </View>
      <If when={command()}>
        <Scroll style={{ maxHeight: px(120), marginHorizontal: space.comfy, marginBottom: space.base, backgroundColor: colors.surface, borderRadius: radius.md }}>
          <Text testID="agent-permission-command" style={{ userSelect: "text", padding: space.base, fontFamily: font.mono, fontSize: fontSize.sm, color: colors.codeText }}>{command()}</Text>
        </Scroll>
      </If>
      <If when={props.step?.diff}>
        {(diff) => <View style={{ marginHorizontal: space.comfy, marginBottom: space.base }}><AgentDiff testID="agent-permission-diff" diff={diff()} maxHeight={220} /></View>}
      </If>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.snug, paddingHorizontal: space.comfy, paddingBottom: space.comfy }}>
        <Each of={props.request.options} key={(option) => option.id}>
          {(option) => (
            <Button testID={"agent-permission-option-" + option().id} label={option().name} size="sm" disabled={props.busy}
              variant={option().id === first()?.id ? "primary" : "ghost"} onPress={() => props.onChoose(option().id)} />
          )}
        </Each>
        <If when={!canRefuse()}>
          <Button testID="agent-permission-deny" label={t("agent.permission.deny")} size="sm" variant="ghost" disabled={props.busy} onPress={() => props.onChoose(undefined)} />
        </If>
      </View>
    </View>
  );
}

type Values = Record<string, unknown>;

/** What a form starts with: the agent's defaults. */
export function startValues(fields: readonly AgentField[]): Values {
  const values: Values = {};
  for (const field of fields) {
    if (field.default !== undefined) values[field.id] = field.kind === "number" || field.kind === "integer" ? String(field.default) : field.default;
    else if (field.kind === "toggle") values[field.id] = false;
  }
  return values;
}

/** The form's answers as the agent takes them, or null while one is missing or is no number. */
export function formContent(fields: readonly AgentField[], values: Values): Record<string, unknown> | null {
  const content: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.id];
    const empty = value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (field.required) return null;
      continue;
    }
    if (field.kind === "number" || field.kind === "integer") {
      const number = Number(value);
      if (!Number.isFinite(number) || (field.kind === "integer" && !Number.isInteger(number))) return null;
      content[field.id] = number;
    } else content[field.id] = value;
  }
  return content;
}

function QuestionCard(props: { request: Question; busy: boolean; onAnswer: (action: AgentAnswer, content?: Record<string, unknown>) => void }) {
  const values = signal<Values>(startValues(props.request.fields));
  const content = () => formContent(props.request.fields, values());
  const set = (id: string, value: unknown) => values.set({ ...values(), [id]: value });
  const send = () => { const ready = content(); if (ready && !props.busy) props.onAnswer("accept", ready); };
  return (
    <View testID={"agent-question-" + props.request.requestId} style={{ ...card(), borderColor: colors.warning }}>
      <View style={{ flexDirection: "row", gap: space.base, padding: space.comfy, paddingBottom: space.cozy }}>
        <Icon name="message-circle-question-mark" size={layout.iconSm} color={colors.warning} style={{ marginTop: 1 }} />
        <Text style={{ userSelect: "text", flex: 1, color: colors.foreground, fontSize: fontSize.base, lineHeight: px(18) }}>{props.request.message}</Text>
      </View>
      <Scroll style={{ maxHeight: px(320) }}>
        <View style={{ paddingHorizontal: space.comfy, gap: space.section }}>
          <Each of={props.request.fields} key={(field) => field.id}>
            {(field) => <Field field={field()} value={values()[field().id]} alone={props.request.fields.length === 1} message={props.request.message} onChange={(value) => set(field().id, value)} onSubmit={send} />}
          </Each>
          <If when={props.request.url}>
            {(url) => (
              <View style={{ flexDirection: "row" }}>
                <Button testID="agent-question-open" icon="external-link" size="sm" label={t("agent.question.openPage")} tooltip={url()} onPress={() => { void openUrl(url()); }} />
              </View>
            )}
          </If>
        </View>
      </Scroll>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space.snug, padding: space.comfy }}>
        <Button testID="agent-question-skip" label={t("agent.question.skip")} size="sm" variant="ghost" disabled={props.busy} onPress={() => props.onAnswer("decline")} />
        <Button testID="agent-question-send" label={props.request.url ? t("agent.question.done") : t("agent.question.answer")} size="sm" variant="primary" disabled={props.busy || !content()} onPress={send} />
      </View>
    </View>
  );
}

function Field(props: { field: AgentField; value: unknown; alone: boolean; message: string; onChange: (value: unknown) => void; onSubmit: () => void }) {
  const field = () => props.field;
  const many = () => field().kind === "choices";
  const picked = (value: string) => (many() ? Array.isArray(props.value) && props.value.includes(value) : props.value === value);
  const pick = (value: string) => {
    if (!many()) return props.onChange(props.value === value && !field().required ? undefined : value);
    const list = Array.isArray(props.value) ? (props.value as string[]) : [];
    props.onChange(list.includes(value) ? list.filter((one) => one !== value) : [...list, value]);
  };
  // A single question is often asked twice, as the message and as its field.
  const titled = () => field().kind !== "toggle" && !(props.alone && (props.message.toLowerCase().includes(field().title.toLowerCase()) || field().title === field().id));
  const typed = () => field().kind === "text" || field().kind === "number" || field().kind === "integer";
  return (
    <View testID={"agent-field-" + field().id} style={{ gap: space.snug }}>
      <If when={titled()}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{field().title}{field().required && !props.alone ? " *" : ""}</Text>
      </If>
      <If when={field().description}>{(text) => <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{text()}</Text>}</If>
      <If when={field().kind === "toggle"}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
          <Switch testID={"agent-field-toggle-" + field().id} label={field().title} checked={props.value === true} onChange={props.onChange} />
          <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>{field().title}</Text>
        </View>
      </If>
      <If when={typed()}>
        <Input testID={"agent-field-input-" + field().id} accessibilityLabel={field().title} value={typeof props.value === "string" ? props.value : ""} autoCorrect={false}
          keyboardType={field().kind === "text" ? undefined : "decimal-pad"} submitBehavior="submit" onChange={({ value }) => props.onChange(value)} onSubmit={props.onSubmit}
          style={{ color: colors.foreground, fontSize: fontSize.base, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: space.base, height: layout.controlMd }} />
      </If>
      <Each of={field().choices ?? []} key={(choice) => choice.value}>
        {(choice) => (
          <BaseButton testID={`agent-field-choice-${field().id}-${choice().value}`} role={many() ? "checkbox" : "radio"} accessibilityState={{ checked: picked(choice().value) }}
            onPress={() => pick(choice().value)} hoverStyle={{ backgroundColor: colors.accent }}
            style={{ flexDirection: "row", alignItems: "flex-start", gap: space.base, paddingHorizontal: space.base, paddingVertical: space.cozy, borderRadius: radius.md, borderWidth: 1, borderColor: picked(choice().value) ? colors.primary : colors.border, backgroundColor: picked(choice().value) ? colors.primaryBg : "transparent" }}>
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{choice().name}</Text>
              <If when={choice().description}>{(text) => <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{text()}</Text>}</If>
            </View>
            <Icon name="check" size={layout.iconXs} color={picked(choice().value) ? colors.primary : "transparent"} style={{ marginTop: px(2) }} />
          </BaseButton>
        )}
      </Each>
    </View>
  );
}
