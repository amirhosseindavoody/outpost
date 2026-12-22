// Settings ▸ Agents ▸ "Teach agents to use outpost": what the daemon reports
// about the skill and session hook it installs for each coding agent on its
// host (see outpostd's agent_setup.rs), read into a switch and a line each.

export interface AgentSetupEntry {
  name: string;
  /** The agent's own folder exists on the host. */
  present: boolean;
  skillPath: string;
  skill: boolean;
  hookPath: string | null;
  /** null: the agent has no hooks file. */
  hook: boolean | null;
}

export interface AgentSetup {
  agents: AgentSetupEntry[];
  changed: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The daemon's `agent_setup` response, or null when it isn't one. */
export function parseAgentSetup(raw: string): AgentSetup | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value.agents)) return null;
  const agents = value.agents.flatMap((item): AgentSetupEntry[] => {
    if (!isRecord(item) || typeof item.name !== "string" || typeof item.skill_path !== "string") return [];
    return [{
      name: item.name,
      present: item.present === true,
      skillPath: item.skill_path,
      skill: item.skill === true,
      hookPath: typeof item.hook_path === "string" ? item.hook_path : null,
      hook: typeof item.hook === "boolean" ? item.hook : null,
    }];
  });
  const changed = Array.isArray(value.changed) ? value.changed.filter((line): line is string => typeof line === "string") : [];
  return { agents, changed };
}

/** The switch is on when every agent has the skill, and every agent that is installed has the hook. */
export function setupOn(setup: AgentSetup | null): boolean {
  if (!setup || setup.agents.length === 0) return false;
  return setup.agents.every((agent) => agent.skill && (!agent.present || agent.hook !== false));
}

/** One line for an agent: what it has, in plain words. */
export function agentSetupLine(agent: AgentSetupEntry): string {
  if (agent.skill && agent.hook === true) return `${agent.name}: skill and session hook installed`;
  if (agent.skill && !agent.present) return `${agent.name}: skill installed; the hook is added once the agent is installed here`;
  if (agent.skill) return `${agent.name}: skill installed, session hook missing`;
  if (agent.hook === true) return `${agent.name}: session hook installed, skill missing`;
  return `${agent.name}: not set up`;
}
