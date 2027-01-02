// What every block instance is doing, in one vocabulary: a terminal reports
// it with OSC 7501, a structured agent session with its status. The Activity
// list shows them all, the ones waiting on you first.
import type { AgentStatus } from "../agentTranscript";

export type Activity = "idle" | "working" | "blocked" | "error" | "done";

export const ACTIVITIES: readonly Activity[] = ["idle", "working", "blocked", "error", "done"];

export function parseActivity(value: string): Activity | null {
  const word = value.trim().toLowerCase();
  return (ACTIVITIES as readonly string[]).includes(word) ? word as Activity : null;
}

/** A structured agent session's status as an activity. */
export function agentActivity(status: AgentStatus): Activity {
  switch (status) {
    case "starting":
    case "resuming":
    case "running":
      return "working";
    case "waiting_approval":
      return "blocked";
    case "error":
      return "error";
    case "done":
    case "canceled":
      return "done";
    default:
      return "idle";
  }
}

export interface ActivityItem {
  /** The block id the item opens (`block:agent:<id>`, `terminal:<id>`). */
  id: string;
  kind: "terminal" | "agent";
  title: string;
  activity: Activity;
  /** What the program said with its status, if anything. */
  message?: string;
  updatedMs: number;
  /** The workspace it is in, when that is not the one on screen. */
  target?: string;
}

const ORDER: Record<Activity, number> = { blocked: 0, error: 1, working: 2, done: 3, idle: 4 };

/** Blocked first, then errors, work under way, finished, idle; newest first within each. */
export function sortActivity(items: readonly ActivityItem[]): ActivityItem[] {
  return [...items].sort((left, right) => ORDER[left.activity] - ORDER[right.activity] || right.updatedMs - left.updatedMs);
}

/** How many items need you: blocked or in error. */
export function attentionCount(items: readonly ActivityItem[]): number {
  return items.filter((item) => item.activity === "blocked" || item.activity === "error").length;
}
