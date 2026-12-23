// The daemon's blocks (protocol 41): its terminals, agent sessions, files and
// window, and the dock layout it keeps for every client of a workspace.
import { WorkspaceHost } from "outpost-native";

export type DaemonBlock = { id: string; kind: string; title: string; activity?: string };

type Answer = { type: string; message?: string; [key: string]: unknown };

async function ask(request: Record<string, unknown>): Promise<Answer> {
  const host = WorkspaceHost as unknown as { blockRequest?: (json: string) => Promise<string> };
  if (typeof host.blockRequest !== "function") throw new Error("this host has no block requests");
  const answer = JSON.parse(await host.blockRequest(JSON.stringify(request))) as Answer;
  if (answer.type === "error") throw new Error(answer.message ?? "block request failed");
  return answer;
}

export async function daemonBlocks(): Promise<DaemonBlock[]> {
  const answer = await ask({ type: "block_list" });
  return Array.isArray(answer.blocks) ? answer.blocks as DaemonBlock[] : [];
}

export type DaemonKind = { kind: string; title: string; description: string; creatable: boolean; window?: boolean };

/** Every block kind the workspace has: the daemon's, packages' and windows'. */
export async function daemonBlockKinds(): Promise<DaemonKind[]> {
  const answer = await ask({ type: "block_kinds" });
  return Array.isArray(answer.kinds) ? answer.kinds as DaemonKind[] : [];
}

/** Whether `kind` is a package's (`<package>/<kind>`). */
export function isPackageKind(kind: string): boolean {
  return /^[a-z][a-z0-9._-]*\/[a-z][a-z0-9-]*$/.test(kind);
}

/** Starts a block of `kind` and returns its id. */
export async function newBlock(kind: string, args: Record<string, unknown> = {}): Promise<string> {
  const answer = await ask({ type: "block_new", kind, args });
  const value = answer.value as { id?: unknown } | undefined;
  if (typeof value?.id !== "string") throw new Error(`no ${kind} block started`);
  return value.id;
}

export async function callBlock(id: string, method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const answer = await ask({ type: "block_call", id, method, args });
  return answer.value;
}

/** The dock layout the daemon keeps for this workspace, or null. */
export async function daemonLayout(): Promise<unknown | null> {
  const answer = await ask({ type: "layout_get" });
  return answer.layout ?? null;
}

let pending: ReturnType<typeof setTimeout> | undefined;
let lastSent = "";

/** Saves the dock layout on the daemon, a second after the last change, so another window of the workspace can start from it. */
export function saveDaemonLayout(layout: unknown) {
  const json = JSON.stringify(layout ?? null);
  if (json === lastSent) return;
  clearTimeout(pending);
  pending = setTimeout(() => {
    lastSent = json;
    void ask({ type: "layout_set", layout: layout ?? null }).catch(() => {
      // An older daemon has no layout store; the layout stays in client state.
      lastSent = "";
    });
  }, 1000);
}
