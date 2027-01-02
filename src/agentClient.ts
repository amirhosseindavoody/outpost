import type { Host } from "./host";
import type { AgentEvent, AgentSessionInfo } from "./agentTranscript";

type AgentHost = {
  agentList?: () => Promise<string>;
  agentListAll?: () => Promise<string>;
  agentAttach?: (id: string, after: number) => Promise<string>;
  agentPermission?: (id: string, requestId: string, optionId: string | null) => Promise<string>;
  agentCancel?: (id: string) => Promise<string>;
  agentClose?: (id: string) => Promise<void>;
  agentFork?: (id: string, beforeSeq: number) => Promise<string>;
  agentSideQuestion?: (id: string, text: string) => Promise<string>;
};

function agentHost(host: Host): AgentHost {
  return host as AgentHost;
}

/** True when this build can drive structured agent sessions. */
export function structuredAgentsAvailable(host: Host): boolean {
  const api = agentHost(host);
  return typeof api.agentList === "function" && typeof api.agentAttach === "function";
}

export async function listAgentSessions(host: Host): Promise<AgentSessionInfo[]> {
  const raw = await agentHost(host).agentList?.();
  const parsed: unknown = JSON.parse(raw || "[]");
  return Array.isArray(parsed) ? parsed as AgentSessionInfo[] : [];
}

/** The agent sessions of one workspace on the connected host. */
export type AgentWorkspaceSessions = {
  root: string;
  sessions: AgentSessionInfo[];
};

/** True when the daemon bridge can list the sessions of every workspace. */
export function allWorkspaceAgentsAvailable(host: Host): boolean {
  return typeof agentHost(host).agentListAll === "function";
}

/** Every workspace on the connected host that has agent sessions, sorted by root. */
export async function listAllAgentSessions(host: Host): Promise<AgentWorkspaceSessions[]> {
  const list = agentHost(host).agentListAll;
  if (typeof list !== "function") throw new Error("This build cannot list sessions from other workspaces");
  const parsed: unknown = JSON.parse(await list() || "[]");
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((group): group is AgentWorkspaceSessions => (
    typeof group?.root === "string" && Array.isArray(group?.sessions)
  ));
}

export async function attachAgentSession(host: Host, id: string, after: number): Promise<{
  session: AgentSessionInfo;
  events: AgentEvent[];
}> {
  const raw = await agentHost(host).agentAttach?.(id, after);
  const parsed = JSON.parse(raw || "{}") as { session?: AgentSessionInfo; events?: AgentEvent[] };
  if (!parsed.session) throw new Error("Agent session is gone");
  return { session: parsed.session, events: Array.isArray(parsed.events) ? parsed.events : [] };
}

export async function answerAgentPermission(
  host: Host,
  id: string,
  requestId: string,
  optionId?: string,
): Promise<AgentSessionInfo> {
  return JSON.parse(await agentHost(host).agentPermission?.(id, requestId, optionId ?? null) || "{}") as AgentSessionInfo;
}

export async function cancelAgentSession(host: Host, id: string): Promise<AgentSessionInfo> {
  return JSON.parse(await agentHost(host).agentCancel?.(id) || "{}") as AgentSessionInfo;
}

export async function closeAgentSession(host: Host, id: string): Promise<void> {
  await agentHost(host).agentClose?.(id);
}

/** True when the daemon bridge can fork sessions and ask side questions. */
export function agentForkAvailable(host: Host): boolean {
  return typeof agentHost(host).agentFork === "function" && typeof agentHost(host).agentSideQuestion === "function";
}

/** Starts an idle copy of the conversation. `beforeSeq` keeps only earlier events. */
export async function forkAgentSession(host: Host, id: string, beforeSeq?: number): Promise<AgentSessionInfo> {
  const fork = agentHost(host).agentFork;
  if (typeof fork !== "function") throw new Error("This build cannot fork agent sessions");
  return JSON.parse(await fork(id, beforeSeq ?? 0) || "{}") as AgentSessionInfo;
}

/** Asks a question in a side session. Its answer is not added to `id`. */
export async function askAgentSideQuestion(host: Host, id: string, text: string): Promise<AgentSessionInfo> {
  const ask = agentHost(host).agentSideQuestion;
  if (typeof ask !== "function") throw new Error("This build cannot ask side questions");
  return JSON.parse(await ask(id, text) || "{}") as AgentSessionInfo;
}
