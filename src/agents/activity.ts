// The rows of a conversation. What an agent does between two things it says
// is one line ("Read 2 files, ran 1 command"), which opens to its steps.
import { permissionDenies, type AgentToolKind, type TranscriptItem } from "../agentTranscript";

export type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

/** What a line of work is made of. */
export type WorkStep = Extract<TranscriptItem, { kind: "tool" | "thought" | "plan" | "permission" }>;

export type ChatRow =
  | { kind: "item"; key: string; item: Exclude<TranscriptItem, WorkStep> }
  | { kind: "work"; key: string; steps: WorkStep[] };

function isStep(item: TranscriptItem): item is WorkStep {
  return item.kind === "tool" || item.kind === "thought" || item.kind === "plan" || item.kind === "permission";
}

function sameSteps(left: readonly WorkStep[], right: readonly WorkStep[]): boolean {
  return left.length === right.length && left.every((step, index) => step === right[index]);
}

/**
 * The rows that show `items`. A question and a permission that wait for an
 * answer have no row, because the message box shows them. An allowed
 * permission has none either: its step says what was done. `previous` keeps
 * the rows that didn't change, so that only the others draw again. `pinned`
 * is the plan shown above the message box.
 */
export function chatRows(items: readonly TranscriptItem[], previous: readonly ChatRow[] = [], pinned?: TranscriptItem | null): ChatRow[] {
  const known = new Map(previous.map((row) => [row.key, row]));
  const rows: ChatRow[] = [];
  let steps: WorkStep[] = [];
  const close = () => {
    const first = steps[0];
    if (!first) return;
    const key = `work:${first.key}`;
    const old = known.get(key);
    rows.push(old?.kind === "work" && sameSteps(old.steps, steps) ? old : { kind: "work", key, steps });
    steps = [];
  };
  for (const item of items) {
    if (isStep(item)) {
      if (item === pinned) continue;
      if (item.kind === "permission" && (!item.resolved || !permissionDenies(item.optionId, item.options))) continue;
      steps.push(item);
      continue;
    }
    if (item.kind === "question" && !item.action) continue;
    if (item.kind === "done" && (!item.stopReason || item.stopReason === "end_turn")) continue;
    close();
    const old = known.get(item.key);
    rows.push(old?.kind === "item" && old.item === item ? old : { kind: "item", key: item.key, item });
  }
  close();
  return rows;
}

/** What a line of work counts, in the order it says it. */
export type WorkCount = { what: "read" | "edited" | "deleted" | "moved" | "searched" | "ran" | "fetched" | "used"; count: number };

const COUNTED: Record<Exclude<AgentToolKind, "think">, WorkCount["what"]> = {
  read: "read",
  edit: "edited",
  delete: "deleted",
  move: "moved",
  search: "searched",
  execute: "ran",
  fetch: "fetched",
  other: "used",
};

/** The same file read twice counts once. */
export function workCounts(steps: readonly WorkStep[]): WorkCount[] {
  const seen = new Map<WorkCount["what"], Set<string>>();
  for (const step of steps) {
    if (step.kind !== "tool" || step.toolKind === "think") continue;
    const what = COUNTED[step.toolKind] ?? "used";
    const things = seen.get(what) ?? new Set<string>();
    const files = what === "read" || what === "edited" || what === "deleted" || what === "moved";
    for (const name of files && step.locations.length ? step.locations : [step.key]) things.add(name);
    seen.set(what, things);
  }
  return [...seen].map(([what, things]) => ({ what, count: things.size }));
}

export function failedSteps(steps: readonly WorkStep[]): number {
  return steps.filter((step) => step.kind === "tool" && step.status === "failed").length;
}

/** The call that runs now. */
export function runningStep(steps: readonly WorkStep[]): ToolItem | null {
  return steps.findLast((step): step is ToolItem => step.kind === "tool" && (step.status === "in_progress" || step.status === "pending")) ?? null;
}

/** How long a call took, or takes so far; null when it is under a second or not known. */
export function stepSeconds(step: ToolItem, now: number): number | null {
  if (!step.startedMs) return null;
  const seconds = Math.floor(((step.endedMs ?? now) - step.startedMs) / 1000);
  return seconds >= 1 ? seconds : null;
}

/** `75` as `1m 15s`. */
export function durationText(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
}

/** The plan the agent works down, until it is done or its turn is over. */
export function openPlan(items: readonly TranscriptItem[], busy: boolean): Extract<TranscriptItem, { kind: "plan" }> | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (!item || item.kind === "user") return null;
    if (item.kind === "plan") return busy && item.entries.length > 0 ? item : null;
  }
  return null;
}

/** `84210` as `84k`. */
export function tokensText(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(count % 1_000_000 === 0 ? 0 : 1)}M`;
}

/** The rows that hold `query`, for the search in a session. */
export function rowsWith(rows: readonly ChatRow[], query: string): number[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const has = (text: string | undefined) => Boolean(text?.toLowerCase().includes(needle));
  const inItem = (item: TranscriptItem): boolean => {
    switch (item.kind) {
      case "user":
      case "assistant":
      case "thought":
      case "notice":
        return has(item.text);
      case "tool":
        return has(item.title) || has(item.command) || has(item.output) || item.locations.some(has);
      case "plan":
        return item.entries.some((entry) => has(entry.content));
      case "permission":
        return has(item.title);
      case "question":
        return has(item.message) || item.answers.some((answer) => has(answer.title) || has(answer.answer));
      case "error":
        return has(item.message);
      case "done":
        return false;
    }
  };
  return rows.flatMap((row, index) => (row.kind === "item" ? inItem(row.item) : row.steps.some(inItem)) ? [index] : []);
}
