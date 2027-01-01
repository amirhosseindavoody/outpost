import type { AgentAnswer, AgentAttachment, AgentField, AgentLive } from "./agents/protocol";

export type AgentBackend = "acp" | "cursor" | "codex" | "claude";

export type AgentStatus =
  | "starting"
  | "resuming"
  | "running"
  | "waiting_approval"
  | "idle"
  | "done"
  | "error"
  | "canceled";

export type AgentToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "other";

export type AgentToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type AgentPlanEntry = {
  content: string;
  status: string;
  priority?: string;
};

export type AgentPermissionOption = {
  id: string;
  name: string;
  kind: string;
};

export type AgentFieldAnswer = { title: string; answer: string };

export type AgentSessionInfo = {
  id: string;
  agent: string;
  command: string;
  backend: AgentBackend;
  model?: string;
  available_models?: string[];
  cwd: string;
  title: string;
  status: AgentStatus;
  created_ms: number;
  updated_ms: number;
  seq: number;
  error?: string;
  permission_request?: string;
  /** The session this one was forked from. */
  forked_from?: string;
  /** The session this side question is about. */
  side_of?: string;
  /** The last event copied from another session by a fork or side question. */
  copied_seq?: number;
  /** What the agent offers and reports besides the conversation. */
  live?: AgentLive;
};

export type AgentEventBody =
  | { type: "user_message"; text: string; attachments?: AgentAttachment[] }
  | { type: "assistant_text"; text: string }
  | { type: "thought"; text: string }
  | {
      type: "tool_call";
      id: string;
      title: string;
      kind: AgentToolKind;
      status: AgentToolStatus;
      command?: string;
      diff?: string;
      locations?: string[];
      output?: string;
      raw_input?: string;
      started_ms?: number;
      ended_ms?: number;
    }
  | { type: "plan"; entries: AgentPlanEntry[] }
  | {
      type: "permission_request";
      request_id: string;
      tool_call_id?: string;
      title: string;
      options: AgentPermissionOption[];
    }
  | { type: "permission_resolved"; request_id: string; option_id?: string }
  | { type: "question"; request_id: string; tool_call_id?: string; message: string; fields?: AgentField[]; url?: string }
  | { type: "question_answered"; request_id: string; action: AgentAnswer; answers?: AgentFieldAnswer[] }
  | { type: "notice"; text: string; warning?: boolean }
  | { type: "status"; status: AgentStatus }
  | { type: "error"; message: string }
  | { type: "done"; stop_reason?: string };

export type AgentEvent = {
  seq: number;
  session_id: string;
  body: AgentEventBody;
};

export type TranscriptItem =
  | { kind: "user"; key: string; text: string; attachments?: AgentAttachment[] }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thought"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      id: string;
      title: string;
      toolKind: AgentToolKind;
      status: AgentToolStatus;
      command?: string;
      diff?: string;
      locations: string[];
      output?: string;
      rawInput?: string;
      startedMs?: number;
      endedMs?: number;
    }
  | { kind: "plan"; key: string; entries: AgentPlanEntry[] }
  | {
      kind: "permission";
      key: string;
      requestId: string;
      toolCallId?: string;
      title: string;
      options: AgentPermissionOption[];
      resolved: boolean;
      optionId?: string;
    }
  | {
      kind: "question";
      key: string;
      requestId: string;
      message: string;
      fields: AgentField[];
      url?: string;
      /** What the user did; undefined while the agent waits. */
      action?: AgentAnswer;
      answers: AgentFieldAnswer[];
    }
  | { kind: "notice"; key: string; text: string; warning: boolean }
  | { kind: "error"; key: string; message: string }
  | { kind: "done"; key: string; stopReason?: string };

export type Transcript = {
  items: TranscriptItem[];
  lastSeq: number;
  status: AgentStatus | null;
};

export function emptyTranscript(): Transcript {
  return { items: [], lastSeq: 0, status: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Fold daemon events into a transcript.
 * Assistant text and thoughts append while the previous row is the same kind.
 * A tool call replaces the row with the same id, keeping fields the new
 * snapshot omits. A permission stays pending until `permission_resolved`, and
 * a question until `question_answered`.
 * Events at or below `lastSeq` are ignored. Rows that didn't change stay the
 * same objects, so that what is made from a row can be kept with it.
 */
export function reduceAgentEvents(state: Transcript, events: readonly AgentEvent[]): Transcript {
  if (events.length === 0) return state;
  const ordered = events.length === 1 ? events : [...events].sort((left, right) => left.seq - right.seq);
  let next: Transcript | null = null;
  for (const event of ordered) {
    if (!isRecord(event) || typeof event.seq !== "number" || event.seq <= (next ?? state).lastSeq) continue;
    next ??= { ...state, items: state.items.slice() };
    next.lastSeq = event.seq;
    if (isRecord(event.body) && typeof event.body.type === "string") apply(next, event);
  }
  return next ?? state;
}

/** Applies `event` to a transcript that nothing else holds yet. */
function apply(state: Transcript, event: AgentEvent): void {
  const seq = event.seq;
  const body = event.body;
  const items = state.items;
  switch (body.type) {
    case "user_message":
      items.push({ kind: "user", key: `user:${seq}`, text: body.text, ...(body.attachments?.length ? { attachments: body.attachments } : {}) });
      return;
    case "assistant_text":
      return appendDelta(items, seq, "assistant", body.text);
    case "thought":
      return appendDelta(items, seq, "thought", body.text);
    case "tool_call":
      return mergeTool(items, seq, body);
    case "plan":
      return put(items, turnItemIndex(items, (item) => item.kind === "plan"), (key) => (
        { kind: "plan", key: key ?? `plan:${seq}`, entries: body.entries ?? [] }
      ));
    case "permission_request":
      return put(items, turnItemIndex(items, (row) => row.kind === "permission" && row.requestId === body.request_id), (key) => ({
        kind: "permission",
        key: key ?? `permission:${seq}`,
        requestId: body.request_id,
        toolCallId: body.tool_call_id,
        title: body.title,
        options: body.options ?? [],
        resolved: false,
      }));
    case "permission_resolved":
      return resolvePermission(state, body);
    case "question":
      return put(items, turnItemIndex(items, (row) => row.kind === "question" && row.requestId === body.request_id), (key) => ({
        kind: "question",
        key: key ?? `question:${seq}`,
        requestId: body.request_id,
        message: body.message,
        fields: body.fields ?? [],
        url: body.url,
        answers: [],
      }));
    case "question_answered": {
      const index = turnItemIndex(items, (row) => row.kind === "question" && row.requestId === body.request_id);
      const question = items[index];
      if (question?.kind !== "question") return;
      items[index] = { ...question, action: body.action, answers: body.answers ?? [] };
      return settleStatus(state);
    }
    case "notice":
      items.push({ kind: "notice", key: `notice:${seq}`, text: body.text, warning: body.warning === true });
      return;
    case "status":
      state.status = body.status;
      return;
    case "error": {
      if (body.message === "The daemon restarted and this agent process is gone.") return;
      state.status = "error";
      const last = items[items.length - 1];
      if (last?.kind !== "error" || last.message !== body.message) items.push({ kind: "error", key: `error:${seq}`, message: body.message });
      return;
    }
    case "done":
      items.push({ kind: "done", key: `done:${seq}`, stopReason: body.stop_reason });
  }
}

/** Replaces the row at `index`, whose key it keeps, or adds one. */
function put(items: TranscriptItem[], index: number, make: (key: string | undefined) => TranscriptItem): void {
  const item = make(items[index]?.key);
  if (index >= 0) items[index] = item;
  else items.push(item);
}

function appendDelta(items: TranscriptItem[], seq: number, kind: "assistant" | "thought", text: string): void {
  if (!text) return;
  const last = items[items.length - 1];
  if (last?.kind === kind) items[items.length - 1] = { ...last, text: last.text + text };
  else items.push({ kind, key: `${kind}:${seq}`, text });
}

function mergeTool(items: TranscriptItem[], seq: number, body: Extract<AgentEventBody, { type: "tool_call" }>): void {
  const index = turnItemIndex(items, (item) => item.kind === "tool" && item.id === body.id);
  const previous = index >= 0 ? items[index] : undefined;
  const base = previous?.kind === "tool" ? previous : undefined;
  const resolvedPermission = turnItemIndex(items, (item) =>
    item.kind === "permission" && item.toolCallId === body.id && item.resolved,
  ) >= 0;
  const staleApprovalNote = body.status === "completed"
    && resolvedPermission
    && base?.output?.startsWith("Not in allowlist:")
    && (body.output === undefined || body.output === base.output);
  put(items, index, (key) => ({
    kind: "tool",
    key: key ?? `tool:${seq}`,
    id: body.id,
    title: body.title || base?.title || body.id,
    toolKind: body.kind || base?.toolKind || "other",
    status: body.status || base?.status || "pending",
    command: body.command !== undefined ? body.command : base?.command,
    diff: body.diff !== undefined ? body.diff : base?.diff,
    locations: body.locations && body.locations.length > 0 ? body.locations : base?.locations ?? [],
    output: staleApprovalNote ? undefined : body.output !== undefined ? body.output : base?.output,
    rawInput: body.raw_input !== undefined ? body.raw_input : base?.rawInput,
    startedMs: body.started_ms ?? base?.startedMs,
    endedMs: body.ended_ms ?? base?.endedMs,
  }));
}

function turnItemIndex(items: readonly TranscriptItem[], match: (item: TranscriptItem) => boolean): number {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (!item || item.kind === "user") break;
    if (match(item)) return index;
  }
  return -1;
}

function resolvePermission(state: Transcript, body: Extract<AgentEventBody, { type: "permission_resolved" }>): void {
  const items = state.items;
  const index = turnItemIndex(items, (row) => row.kind === "permission" && row.requestId === body.request_id);
  const current = items[index];
  if (current?.kind !== "permission") return;
  items[index] = { ...current, resolved: true, optionId: body.option_id };
  const toolIndex = turnItemIndex(items, (item) => item.kind === "tool" && item.id === current.toolCallId);
  const tool = items[toolIndex];
  if (tool?.kind === "tool" && tool.status === "completed" && tool.output?.startsWith("Not in allowlist:")) {
    items[toolIndex] = { ...tool, output: undefined };
  }
  settleStatus(state);
}

/** The agent goes on once nothing waits for its user. */
function settleStatus(state: Transcript): void {
  if (state.status === "waiting_approval" && pendingRequests(state).length === 0) state.status = "running";
}

export type PendingRequest = Extract<TranscriptItem, { kind: "permission" | "question" }>;

/** What the running turn waits for its user with, oldest first. */
export function pendingRequests(transcript: Transcript): PendingRequest[] {
  const pending: PendingRequest[] = [];
  for (let index = transcript.items.length - 1; index >= 0; index--) {
    const item = transcript.items[index];
    if (!item || item.kind === "user") break;
    if ((item.kind === "permission" && !item.resolved) || (item.kind === "question" && !item.action)) pending.unshift(item);
  }
  return pending;
}

export function pendingPermission(transcript: Transcript): Extract<TranscriptItem, { kind: "permission" }> | null {
  return pendingRequests(transcript).findLast((item) => item.kind === "permission") ?? null;
}

export function agentTurnBusy(status: AgentStatus | null | undefined): boolean {
  return status === "starting" || status === "resuming" || status === "running" || status === "waiting_approval";
}

/** The event sequence number in a transcript row key such as `user:12`. */
export function itemSeq(item: TranscriptItem): number | null {
  const match = /:(\d+)$/.exec(item.key);
  return match ? Number(match[1]) : null;
}

/** Rows that started after `seq`: a side session's own question and answer. */
export function itemsAfter(items: readonly TranscriptItem[], seq: number | undefined): TranscriptItem[] {
  if (!seq) return items.slice();
  const start = items.findIndex((item) => {
    const at = itemSeq(item);
    return at !== null && at > seq;
  });
  return start < 0 ? [] : items.slice(start);
}

/** The key of the last row copied into a fork, where its own turns begin. */
export function forkPointKey(items: readonly TranscriptItem[], copiedSeq: number | undefined): string | null {
  if (!copiedSeq) return null;
  let key: string | null = null;
  for (const item of items) {
    const at = itemSeq(item);
    if (at === null) continue;
    if (at > copiedSeq) break;
    key = item.key;
  }
  return key;
}

/** The newest user message, for a fork that leaves out the running turn. */
export function lastUserMessage(items: readonly TranscriptItem[]): { seq: number; text: string } | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item?.kind !== "user") continue;
    const seq = itemSeq(item);
    if (seq !== null) return { seq, text: item.text };
  }
  return null;
}

const UNTITLED_SESSION = "New session";

/** The stored title, or the first line of the first user prompt. */
export function sessionTitleText(title: string, items: readonly TranscriptItem[]): string {
  const stored = title.trim();
  if (stored && stored !== UNTITLED_SESSION) return stored;
  const user = items.find((item) => item.kind === "user");
  if (user?.kind !== "user") return "";
  const line = user.text.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!line) return "";
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

/** Structured agents use this text when the workspace requires trust. */
export function isAgentTrustError(message: string): boolean {
  const text = message.toLowerCase();
  return text.includes("workspace trust") || text.includes("not trusted");
}

export function workspaceFolderLabel(cwd: string, root: string): string {
  const clean = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const folder = clean(cwd.trim());
  const base = clean(root.trim());
  const name = (path: string) => path.split("/").filter(Boolean).pop() || path || ".";
  if (!folder) return name(base);
  if (!base || folder === base) return name(folder);
  if (folder.startsWith(`${base}/`)) return folder.slice(base.length + 1);
  return name(folder);
}

export type RelativeAge =
  | { unit: "now" }
  | { unit: "minutes" | "hours" | "days"; count: number };

export function relativeAge(updatedMs: number, nowMs: number): RelativeAge {
  const delta = Math.max(0, nowMs - updatedMs);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return { unit: "now" };
  if (minutes < 60) return { unit: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hours", count: hours };
  return { unit: "days", count: Math.floor(hours / 24) };
}

export type AgentDiffView =
  | { mode: "texts"; oldText: string; newText: string }
  | { mode: "patch"; patch: string }
  | { mode: "lines"; lines: { kind: "add" | "del" | "meta" | "text"; text: string }[] };

/** Prefer the editor diff when the payload is a real patch or an old/new pair. */
export function presentAgentDiff(diff: string): AgentDiffView {
  if (diff.startsWith("diff --git ") || /(^|\n)@@ /.test(diff)) {
    return { mode: "patch", patch: diff };
  }
  const header = /^(--- [^\n]*)\n(\+\+\+ [^\n]*)\n([\s\S]*)$/.exec(diff);
  if (header) {
    const body = header[3] ?? "";
    const split = body.split("\n---\n");
    if (split.length === 2) {
      return { mode: "texts", oldText: split[0] ?? "", newText: split[1] ?? "" };
    }
  }
  return {
    mode: "lines",
    lines: diff.split("\n").map((text) => {
      if (text.startsWith("diff ") || text.startsWith("---") || text.startsWith("+++")) {
        return { kind: "meta", text };
      }
      if (text.startsWith("+")) return { kind: "add", text };
      if (text.startsWith("-")) return { kind: "del", text };
      return { kind: "text", text };
    }),
  };
}

export function permissionDenies(optionId: string | undefined, options: readonly AgentPermissionOption[]): boolean {
  if (!optionId) return true;
  const match = options.find((option) => option.id === optionId);
  if (!match) return false;
  const kind = match.kind.toLowerCase();
  return kind.includes("reject") || kind.includes("deny") || kind === "cancel";
}
