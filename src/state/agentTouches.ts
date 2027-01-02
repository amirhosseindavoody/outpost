// What agent sessions did to the workspace's files (protocol 49), for the
// explorer: a mark on each file a session read or edited in the last 15
// minutes, fading as it ages, and a badge on the folders where a session that
// is working or waiting for approval has been. Also the explorer's selection,
// which the window reports so agents can ask for it with
// `outpost block call files selection`.
import type { Host } from "../host";

export type AgentTouch = { path: string; session: string; kind: "read" | "edited"; at_ms: number };
/** A session as the explorer needs it: its id, name and status. */
export type TouchSession = { id: string; title: string; status: string };

export type AgentTouches = { now_ms: number; touches: AgentTouch[]; sessions: TouchSession[] };

export type FileMark = {
  kind: "read" | "edited";
  /** 1 for a touch just now, down to 0.35 at the end of the window. */
  strength: number;
  /** Who touched it, for the tooltip, newest first. */
  sessions: string[];
};

export type FolderBadge = "blocked" | "working";

export const TOUCH_WINDOW_MS = 15 * 60 * 1000;

type Native = {
  agentTouches?: () => Promise<string>;
  selectionSet?: (paths: string[]) => Promise<void>;
};

function native(host: Host): Native {
  return host as unknown as Native;
}

export function agentTouchesAvailable(host: Host): boolean {
  return typeof native(host).agentTouches === "function";
}

export async function agentTouches(host: Host): Promise<AgentTouches> {
  const fn = native(host).agentTouches;
  if (typeof fn !== "function") return { now_ms: Date.now(), touches: [], sessions: [] };
  return parseAgentTouches(await fn());
}

/** Tells the daemon what the explorer has selected; older daemons ignore it. */
export async function reportSelection(host: Host, paths: string[]): Promise<void> {
  const fn = native(host).selectionSet;
  if (typeof fn === "function") await fn(paths);
}

export function parseAgentTouches(text: string): AgentTouches {
  const value = JSON.parse(text) as unknown;
  if (!value || typeof value !== "object") return { now_ms: Date.now(), touches: [], sessions: [] };
  const record = value as Record<string, unknown>;
  const now = typeof record.now_ms === "number" ? record.now_ms : Date.now();
  const list = Array.isArray(record.touches) ? record.touches : [];
  const touches: AgentTouch[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const touch = item as Record<string, unknown>;
    if (typeof touch.path !== "string" || typeof touch.session !== "string" || typeof touch.at_ms !== "number") continue;
    if (touch.kind !== "read" && touch.kind !== "edited") continue;
    touches.push({ path: touch.path, session: touch.session, kind: touch.kind, at_ms: touch.at_ms });
  }
  const sessions: TouchSession[] = [];
  for (const item of Array.isArray(record.sessions) ? record.sessions : []) {
    if (!item || typeof item !== "object") continue;
    const session = item as Record<string, unknown>;
    if (typeof session.id !== "string" || typeof session.status !== "string") continue;
    sessions.push({ id: session.id, title: typeof session.title === "string" ? session.title : "", status: session.status });
  }
  return { now_ms: now, touches, sessions };
}

/** The sessions the window knows, with the newer status the touch list brings. */
export function mergeTouchSessions(known: readonly TouchSession[], fromTouches: readonly TouchSession[]): TouchSession[] {
  const merged = new Map(known.map((session) => [session.id, session]));
  for (const session of fromTouches) merged.set(session.id, { ...merged.get(session.id), ...session, title: session.title || merged.get(session.id)?.title || "" });
  return [...merged.values()];
}

/**
 * The mark for each touched file. An edit wins over a read; the strength
 * follows the newest touch. `elapsed` is how long ago the list was read, so
 * marks keep fading between reads.
 */
export function fileMarks(touches: AgentTouches, sessions: readonly TouchSession[], elapsed = 0): Map<string, FileMark> {
  const names = new Map(sessions.map((session) => [session.id, session.title || "Agent session"]));
  const marks = new Map<string, FileMark>();
  for (const touch of touches.touches) {
    const age = touches.now_ms - touch.at_ms + Math.max(0, elapsed);
    if (age > TOUCH_WINDOW_MS) continue;
    const strength = 1 - 0.65 * Math.min(1, Math.max(0, age) / TOUCH_WINDOW_MS);
    const name = names.get(touch.session) ?? "Agent session";
    const mark = marks.get(touch.path);
    if (!mark) {
      marks.set(touch.path, { kind: touch.kind, strength, sessions: [name] });
      continue;
    }
    if (touch.kind === "edited") mark.kind = "edited";
    mark.strength = Math.max(mark.strength, strength);
    if (!mark.sessions.includes(name)) mark.sessions.push(name);
  }
  return marks;
}

function parents(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * The folders that hold a file a busy session touched in the window: blocked
 * when one of those sessions waits for approval, else working.
 */
export function folderBadges(touches: AgentTouches, sessions: readonly TouchSession[], elapsed = 0): Map<string, FolderBadge> {
  const status = new Map(sessions.map((session) => [session.id, session.status]));
  const badges = new Map<string, FolderBadge>();
  for (const touch of touches.touches) {
    if (touches.now_ms - touch.at_ms + Math.max(0, elapsed) > TOUCH_WINDOW_MS) continue;
    const state = status.get(touch.session);
    const badge: FolderBadge | null = state === "waiting_approval" ? "blocked"
      : state === "running" || state === "starting" || state === "resuming" ? "working"
        : null;
    if (!badge) continue;
    for (const folder of parents(touch.path)) {
      if (badges.get(folder) !== "blocked") badges.set(folder, badge);
    }
  }
  return badges;
}

/** The text a prompt gets for files mentioned from the explorer. */
export function mentionText(draft: string, paths: readonly string[]): string {
  const mentions = paths.map((path) => (/\s/.test(path) ? `@"${path}"` : `@${path}`)).join(" ");
  if (!mentions) return draft;
  if (!draft) return `${mentions} `;
  return /\s$/.test(draft) ? `${draft}${mentions} ` : `${draft} ${mentions} `;
}
