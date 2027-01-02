// The daemon's blocks (protocol 41): its terminals, agent sessions, files and
// window, and the dock layout it keeps for every client of a workspace.
import type { Host } from "../host";

export type DaemonBlock = { id: string; kind: string; title: string; activity?: string };

type Answer = { type: string; message?: string; [key: string]: unknown };

async function ask(host: Host, request: Record<string, unknown>): Promise<Answer> {
  if (typeof host.blockRequest !== "function") throw new Error("this host has no block requests");
  const answer = JSON.parse(await host.blockRequest(JSON.stringify(request))) as Answer;
  if (answer.type === "error") throw new Error(answer.message ?? "block request failed");
  return answer;
}

export async function daemonBlocks(host: Host): Promise<DaemonBlock[]> {
  const answer = await ask(host, { type: "block_list" });
  return Array.isArray(answer.blocks) ? answer.blocks as DaemonBlock[] : [];
}

export type DaemonKind = { kind: string; title: string; description: string; creatable: boolean; window?: boolean };

/** Every block kind the workspace has: the daemon's, packages' and windows'. */
export async function daemonBlockKinds(host: Host): Promise<DaemonKind[]> {
  const answer = await ask(host, { type: "block_kinds" });
  return Array.isArray(answer.kinds) ? answer.kinds as DaemonKind[] : [];
}

/** Whether `kind` is a package's (`<package>/<kind>`). */
export function isPackageKind(kind: string): boolean {
  return /^[a-z][a-z0-9._-]*\/[a-z][a-z0-9-]*$/.test(kind);
}

/** Starts a block of `kind` and returns its id. */
export async function newBlock(host: Host, kind: string, args: Record<string, unknown> = {}): Promise<string> {
  const answer = await ask(host, { type: "block_new", kind, args });
  const value = answer.value as { id?: unknown } | undefined;
  if (typeof value?.id !== "string") throw new Error(`no ${kind} block started`);
  return value.id;
}

export async function callBlock(host: Host, id: string, method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const answer = await ask(host, { type: "block_call", id, method, args });
  return answer.value;
}

/** The dock layout the daemon keeps for this workspace, or null. */
export async function daemonLayout(host: Host): Promise<unknown | null> {
  const answer = await ask(host, { type: "layout_get" });
  return answer.layout ?? null;
}

const layouts = new WeakMap<Host, { pending?: ReturnType<typeof setTimeout>; lastSent: string }>();

/** Saves the dock layout on the daemon, a second after the last change, so another window of the workspace can start from it. */
export function saveDaemonLayout(host: Host, layout: unknown) {
  const saved = layouts.get(host) ?? { lastSent: "" };
  layouts.set(host, saved);
  const json = JSON.stringify(layout ?? null);
  if (json === saved.lastSent) return;
  clearTimeout(saved.pending);
  saved.pending = setTimeout(() => {
    saved.lastSent = json;
    void ask(host, { type: "layout_set", layout: layout ?? null }).catch(() => {
      // An older daemon has no layout store; the layout stays in client state.
      saved.lastSent = "";
    });
  }, 1000);
}
