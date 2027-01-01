// What the agent views share: a session's state and name in words, and the
// few shapes they are drawn with.
import type { IconName } from "../Icon";
import { t } from "../i18n";
import { colors, layout, radius, space } from "../theme";
import { relativeAge, sessionTitleText, type AgentStatus, type AgentToolKind } from "../agentTranscript";
import { shadow } from "../ui";
import { px } from "../uiScale";
import type { AgentView } from "../structuredAgents";

export const STATUS_COLOR: Record<AgentStatus, string> = {
  starting: colors.info,
  resuming: colors.info,
  running: colors.success,
  waiting_approval: colors.warning,
  idle: colors.muted,
  done: colors.subtle,
  error: colors.destructive,
  canceled: colors.muted,
};

export const TOOL_ICON: Record<AgentToolKind, IconName> = {
  read: "eye",
  edit: "file-pen",
  delete: "trash-2",
  move: "arrow-left-right",
  search: "search",
  execute: "terminal",
  think: "sparkles",
  fetch: "globe",
  other: "command",
};

export function agentStatusLabel(status: AgentStatus): string {
  switch (status) {
    case "starting": return t("agent.status.starting");
    case "resuming": return t("agent.status.resuming");
    case "running": return t("agent.status.running");
    case "waiting_approval": return t("agent.status.waiting");
    case "idle": return t("agent.status.idle");
    case "done": return t("agent.status.done");
    case "error": return t("agent.status.error");
    case "canceled": return t("agent.status.canceled");
  }
}

export function namedStatus(group: "agent.toolStatus" | "agent.planStatus", status: string): string {
  const key = `${group}.${status === "canceled" ? "cancelled" : status}`;
  const label = t(key);
  return label === key ? status : label;
}

export function ageLabel(updatedMs: number, nowMs: number): string {
  const age = relativeAge(updatedMs, nowMs);
  if (age.unit === "now") return t("agent.time.now");
  return t(`agent.time.${age.unit}`, { count: age.count });
}

export function sessionTitle(view: AgentView): string {
  return sessionTitleText(view.info.title, view.transcript.items) || t("agent.untitled");
}

/** The width a conversation reads well at; wider panes leave room beside it. */
export const CHAT_WIDTH = 760;

/** Centers what a conversation shows. */
export const column = () => ({ width: "100%" as const, maxWidth: px(CHAT_WIDTH), alignSelf: "center" as const });

/** A card above the message box: a plan, a question, a permission. */
export const card = () => ({
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: px(10),
  backgroundColor: colors.elevated,
  overflow: "hidden" as const,
});

export const cardRow = () => ({
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.base,
  minHeight: px(32),
  paddingHorizontal: space.comfy,
});

/** A step as a plain line rather than a card. */
export const line = () => ({
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: space.cozy,
  minHeight: px(24),
  marginHorizontal: -space.cozy,
  paddingHorizontal: space.cozy,
  borderRadius: radius.base,
});

export const chip = () => ({
  flexDirection: "row" as const,
  alignItems: "center" as const,
  flexShrink: 1,
  minWidth: 0,
  gap: space.snug,
  height: layout.controlSm,
  paddingHorizontal: space.cozy,
  borderRadius: radius.md,
});

export const floating = () => ({
  backgroundColor: colors.elevated,
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: radius.lg,
  boxShadow: shadow.popover,
});
