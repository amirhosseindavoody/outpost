import { tryParseJsonObject } from "./settings";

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
};

export type AgentEventBody =
  | { type: "user_message"; text: string }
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
  | { type: "status"; status: AgentStatus }
  | { type: "error"; message: string }
  | { type: "done"; stop_reason?: string };

export type AgentEvent = {
  seq: number;
  session_id: string;
  body: AgentEventBody;
};

export type TranscriptItem =
  | { kind: "user"; key: string; text: string }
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
 * snapshot omits. A permission stays pending until `permission_resolved`.
 * Events at or below `lastSeq` are ignored.
 */
export function reduceAgentEvents(state: Transcript, events: readonly AgentEvent[]): Transcript {
  if (events.length === 0) return state;
  const ordered = events.length === 1 ? events : [...events].sort((left, right) => left.seq - right.seq);
  let next = state;
  for (const event of ordered) {
    if (!isRecord(event) || typeof event.seq !== "number" || event.seq <= next.lastSeq) continue;
    if (!isRecord(event.body) || typeof event.body.type !== "string") {
      next = { ...next, lastSeq: event.seq };
      continue;
    }
    next = applyEvent(next, event);
  }
  return next;
}

function applyEvent(state: Transcript, event: AgentEvent): Transcript {
  const seq = event.seq;
  const body = event.body;
  switch (body.type) {
    case "user_message":
      return {
        ...state,
        lastSeq: seq,
        items: [...state.items, { kind: "user", key: `user:${seq}`, text: body.text }],
      };
    case "assistant_text":
      return appendDelta(state, seq, "assistant", body.text);
    case "thought":
      return appendDelta(state, seq, "thought", body.text);
    case "tool_call":
      return mergeTool(state, seq, body);
    case "plan":
      return mergePlan(state, seq, body.entries ?? []);
    case "permission_request":
      return upsertPermission(state, seq, body);
    case "permission_resolved":
      return resolvePermission(state, seq, body);
    case "status":
      return { ...state, lastSeq: seq, status: body.status };
    case "error": {
      if (body.message === "The daemon restarted and this agent process is gone.") {
        return { ...state, lastSeq: seq };
      }
      const last = state.items[state.items.length - 1];
      if (last?.kind === "error" && last.message === body.message) {
        return { ...state, lastSeq: seq, status: "error" };
      }
      return {
        ...state,
        lastSeq: seq,
        status: "error",
        items: [...state.items, { kind: "error", key: `error:${seq}`, message: body.message }],
      };
    }
    case "done":
      return {
        ...state,
        lastSeq: seq,
        items: [...state.items, { kind: "done", key: `done:${seq}`, stopReason: body.stop_reason }],
      };
    default:
      return { ...state, lastSeq: seq };
  }
}

function appendDelta(
  state: Transcript,
  seq: number,
  kind: "assistant" | "thought",
  text: string,
): Transcript {
  if (!text) return { ...state, lastSeq: seq };
  const last = state.items[state.items.length - 1];
  if (last?.kind === kind) {
    const items = state.items.slice();
    items[items.length - 1] = { ...last, text: last.text + text };
    return { ...state, lastSeq: seq, items };
  }
  return {
    ...state,
    lastSeq: seq,
    items: [...state.items, { kind, key: `${kind}:${seq}`, text }],
  };
}

function mergeTool(
  state: Transcript,
  seq: number,
  body: Extract<AgentEventBody, { type: "tool_call" }>,
): Transcript {
  const index = turnItemIndex(state.items, (item) => item.kind === "tool" && item.id === body.id);
  const previous = index >= 0 ? state.items[index] : undefined;
  const base = previous?.kind === "tool" ? previous : undefined;
  const resolvedPermission = turnItemIndex(state.items, (item) =>
    item.kind === "permission" && item.toolCallId === body.id && item.resolved,
  ) >= 0;
  const staleApprovalNote = body.status === "completed"
    && resolvedPermission
    && base?.output?.startsWith("Not in allowlist:")
    && (body.output === undefined || body.output === base.output);
  const merged: TranscriptItem = {
    kind: "tool",
    key: base?.key ?? `tool:${seq}`,
    id: body.id,
    title: body.title || base?.title || body.id,
    toolKind: body.kind || base?.toolKind || "other",
    status: body.status || base?.status || "pending",
    command: body.command !== undefined ? body.command : base?.command,
    diff: body.diff !== undefined ? body.diff : base?.diff,
    locations: body.locations && body.locations.length > 0 ? body.locations : base?.locations ?? [],
    output: staleApprovalNote ? undefined : body.output !== undefined ? body.output : base?.output,
    rawInput: body.raw_input !== undefined ? body.raw_input : base?.rawInput,
  };
  const items = state.items.slice();
  if (index >= 0) items[index] = merged;
  else items.push(merged);
  return { ...state, lastSeq: seq, items };
}

function turnItemIndex(items: readonly TranscriptItem[], match: (item: TranscriptItem) => boolean): number {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (!item || item.kind === "user") break;
    if (match(item)) return index;
  }
  return -1;
}

function mergePlan(state: Transcript, seq: number, entries: AgentPlanEntry[]): Transcript {
  const index = state.items.findIndex((item) => item.kind === "plan");
  const plan: TranscriptItem = { kind: "plan", key: "plan", entries };
  const items = state.items.slice();
  if (index >= 0) items[index] = plan;
  else items.push(plan);
  return { ...state, lastSeq: seq, items };
}

function upsertPermission(
  state: Transcript,
  seq: number,
  body: Extract<AgentEventBody, { type: "permission_request" }>,
): Transcript {
  const index = turnItemIndex(state.items, (row) => row.kind === "permission" && row.requestId === body.request_id);
  const item: TranscriptItem = {
    kind: "permission",
    key: state.items[index]?.key ?? `permission:${seq}`,
    requestId: body.request_id,
    toolCallId: body.tool_call_id,
    title: body.title,
    options: body.options ?? [],
    resolved: false,
  };
  const items = state.items.slice();
  if (index >= 0) items[index] = item;
  else items.push(item);
  return { ...state, lastSeq: seq, items };
}

function resolvePermission(
  state: Transcript,
  seq: number,
  body: Extract<AgentEventBody, { type: "permission_resolved" }>,
): Transcript {
  const index = turnItemIndex(state.items, (row) => row.kind === "permission" && row.requestId === body.request_id);
  if (index < 0) return { ...state, lastSeq: seq };
  const current = state.items[index];
  if (current?.kind !== "permission") return { ...state, lastSeq: seq };
  const items = state.items.slice();
  items[index] = { ...current, resolved: true, optionId: body.option_id };
  const toolIndex = turnItemIndex(items, (item) => item.kind === "tool" && item.id === current.toolCallId);
  const tool = items[toolIndex];
  if (tool?.kind === "tool" && tool.status === "completed" && tool.output?.startsWith("Not in allowlist:")) {
    items[toolIndex] = { ...tool, output: undefined };
  }
  const stillPending = items.some((row) => row.kind === "permission" && !row.resolved);
  const status = !stillPending && state.status === "waiting_approval" ? "running" : state.status;
  return { ...state, lastSeq: seq, items, status };
}

export function pendingPermission(transcript: Transcript): Extract<TranscriptItem, { kind: "permission" }> | null {
  for (let index = transcript.items.length - 1; index >= 0; index--) {
    const item = transcript.items[index];
    if (item?.kind === "permission" && !item.resolved) return item;
  }
  return null;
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

export type ConfiguredAgent = {
  name: string;
  command: string;
  args: string[];
  backend?: AgentBackend;
  models: string[];
  /** True when this row exists only because mock mode is on and no mock is configured. */
  syntheticMock?: boolean;
};

const DEFAULT_AGENTS: ConfiguredAgent[] = [
  { name: "Codex", command: "codex", args: [], backend: "codex", models: [] },
  { name: "Claude Code", command: "claude", args: [], backend: "claude", models: [] },
  { name: "Claude Code ACP", command: "claude-code-acp", args: [], backend: "acp", models: [] },
  { name: "Cursor", command: "agent", args: [], backend: "acp", models: [] },
  { name: "Cursor Agent", command: "cursor-agent", args: [], backend: "acp", models: [] },
  { name: "Gemini", command: "gemini", args: [], backend: "acp", models: [] },
  { name: "GitHub Copilot", command: "copilot", args: [], backend: "acp", models: [] },
];

function asStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => typeof item === "string" && item.trim() ? [item] : []);
}

function asBackend(value: unknown): AgentBackend | undefined {
  return value === "acp" || value === "cursor" || value === "codex" || value === "claude" ? value : undefined;
}

/** Agents from daemon config. A missing `agents` array uses the daemon defaults. */
export function parseConfiguredAgents(json: string): ConfiguredAgent[] {
  const { agents } = tryParseJsonObject(json);
  if (!Array.isArray(agents)) return DEFAULT_AGENTS.map((agent) => ({ ...agent, args: [], models: [] }));
  return agents.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.name !== "string" || typeof entry.command !== "string") return [];
    const name = entry.name.trim();
    const command = entry.command.trim();
    if (!name || !command) return [];
    return [{
      name,
      command,
      args: asStrings(entry.args),
      backend: asBackend(entry.backend),
      models: asStrings(entry.models).slice(0, 32),
    }];
  });
}

export function isMockAgent(agent: ConfiguredAgent): boolean {
  return agent.syntheticMock === true || agent.args.includes("--agent-mock");
}

/**
 * Agents the new-session form can offer.
 * `found` is the set of commands that exist on the workspace host.
 * Mock entries are included only when `mockMode` is set.
 */
export function agentsForPicker(
  configured: readonly ConfiguredAgent[],
  found: ReadonlySet<string>,
  mockMode: boolean,
  local = true,
): ConfiguredAgent[] {
  const visible = configured.filter((agent) => {
    if (isMockAgent(agent)) return mockMode && (local || found.has(agent.command));
    return found.has(agent.command);
  });
  if (local && mockMode && !visible.some((agent) => isMockAgent(agent) || agent.name === "Mock")) {
    visible.push({
      name: "Mock",
      command: "outpostd",
      args: ["--agent-mock", "acp"],
      backend: "acp",
      models: [],
      syntheticMock: true,
    });
  }
  return visible;
}

const MODEL_COMMANDS = new Set(["codex", "claude", "gemini", "agent", "cursor-agent", "copilot"]);

function commandName(command: string): string {
  return command.split(/[/\\]/).pop() ?? command;
}

export function agentAcceptsModel(agent: ConfiguredAgent): boolean {
  if (agent.models.length > 0) return true;
  if (agent.backend === "cursor" || agent.backend === "codex" || agent.backend === "claude") return true;
  return MODEL_COMMANDS.has(commandName(agent.command));
}

export function agentModelChoices(
  agent: ConfiguredAgent,
  sessions: readonly Pick<AgentSessionInfo, "agent" | "command" | "available_models" | "updated_ms">[],
): string[] {
  if (agent.models.length || commandName(agent.command) !== "copilot") return agent.models;
  const latest = sessions
    .filter((session) => session.agent === agent.name && session.command === agent.command && session.available_models?.length)
    .sort((left, right) => right.updated_ms - left.updated_ms)[0];
  return [...new Set(asStrings(latest?.available_models))];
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
