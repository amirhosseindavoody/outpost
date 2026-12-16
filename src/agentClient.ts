import { WorkspaceHost } from "outpost-native";
import type { AgentBackend, AgentEvent, AgentSessionInfo } from "./agentTranscript";

type AgentHost = {
  agentList?: () => Promise<string>;
  agentStart?: (
    agent: string,
    model: string | null,
    cwd: string | null,
    prompt: string,
    backend: string | null,
  ) => Promise<string>;
  agentAttach?: (id: string, after: number) => Promise<string>;
  agentPrompt?: (id: string, text: string) => Promise<string>;
  agentPermission?: (id: string, requestId: string, optionId: string | null) => Promise<string>;
  agentCancel?: (id: string) => Promise<string>;
  agentClose?: (id: string) => Promise<void>;
  agentHostInfo?: (commandsJson: string) => Promise<string>;
};

function host(): AgentHost {
  return WorkspaceHost as AgentHost;
}

/** True when this build can drive structured agent sessions. */
export function structuredAgentsAvailable(): boolean {
  const api = host();
  return typeof api.agentList === "function" && typeof api.agentAttach === "function";
}

export async function listAgentSessions(): Promise<AgentSessionInfo[]> {
  const raw = await host().agentList?.();
  const parsed: unknown = JSON.parse(raw || "[]");
  return Array.isArray(parsed) ? parsed as AgentSessionInfo[] : [];
}

export async function startAgentSession(input: {
  agent: string;
  model?: string;
  cwd?: string;
  prompt: string;
  backend?: AgentBackend;
}): Promise<AgentSessionInfo> {
  const raw = await host().agentStart?.(
    input.agent,
    input.model?.trim() || null,
    input.cwd?.trim() || null,
    input.prompt,
    input.backend ?? null,
  );
  return JSON.parse(raw || "{}") as AgentSessionInfo;
}

export async function attachAgentSession(id: string, after: number): Promise<{
  session: AgentSessionInfo;
  events: AgentEvent[];
}> {
  const raw = await host().agentAttach?.(id, after);
  const parsed = JSON.parse(raw || "{}") as { session?: AgentSessionInfo; events?: AgentEvent[] };
  if (!parsed.session) throw new Error("Agent session is gone");
  return { session: parsed.session, events: Array.isArray(parsed.events) ? parsed.events : [] };
}

export async function promptAgentSession(id: string, text: string): Promise<AgentSessionInfo> {
  return JSON.parse(await host().agentPrompt?.(id, text) || "{}") as AgentSessionInfo;
}

export async function answerAgentPermission(
  id: string,
  requestId: string,
  optionId?: string,
): Promise<AgentSessionInfo> {
  return JSON.parse(await host().agentPermission?.(id, requestId, optionId ?? null) || "{}") as AgentSessionInfo;
}

export async function cancelAgentSession(id: string): Promise<AgentSessionInfo> {
  return JSON.parse(await host().agentCancel?.(id) || "{}") as AgentSessionInfo;
}

export async function closeAgentSession(id: string): Promise<void> {
  await host().agentClose?.(id);
}

export type AgentHostInfo = {
  found: string[];
  mock: boolean;
  local: boolean;
};

export async function loadAgentHostInfo(commands: readonly string[]): Promise<AgentHostInfo> {
  const probe = host().agentHostInfo;
  if (typeof probe !== "function") return { found: [...commands], mock: false, local: true };
  const parsed = JSON.parse(await probe(JSON.stringify(commands))) as Partial<AgentHostInfo>;
  return {
    found: Array.isArray(parsed.found) ? parsed.found.filter((item) => typeof item === "string") : [...commands],
    mock: parsed.mock === true,
    local: parsed.local !== false,
  };
}
