import { expect, test } from "nsh/test";
import { agentSetupLine, parseAgentSetup, setupOn } from "./agentSetup";

const response = JSON.stringify({
  type: "agent_setup",
  agents: [
    { name: "Claude Code", present: true, skill_path: "/h/.claude/skills/outpost/SKILL.md", skill: true, hook_path: "/h/.claude/settings.json", hook: true },
    { name: "Codex, OpenCode and Pi", present: false, skill_path: "/h/.agents/skills/outpost/SKILL.md", skill: true, hook_path: "/h/.codex/hooks.json", hook: false },
    { name: 3 },
  ],
  changed: ["added the skill", 4],
});

test("reads the daemon's agent setup", () => {
  const setup = parseAgentSetup(response)!;
  expect(setup.agents.length).toBe(2);
  expect(setup.changed).toEqual(["added the skill"]);
  expect(setup.agents[1].hookPath).toBe("/h/.codex/hooks.json");
  expect(parseAgentSetup("nope")).toBe(null);
  expect(parseAgentSetup("{}")).toBe(null);
});

test("the switch is on when installed agents have both and the others have the skill", () => {
  const setup = parseAgentSetup(response)!;
  expect(setupOn(setup)).toBe(true);
  setup.agents[0].hook = false;
  expect(setupOn(setup)).toBe(false);
  expect(setupOn(null)).toBe(false);
});

test("says what each agent has", () => {
  const setup = parseAgentSetup(response)!;
  expect(agentSetupLine(setup.agents[0])).toBe("Claude Code: skill and session hook installed");
  expect(agentSetupLine(setup.agents[1])).toContain("once the agent is installed here");
  expect(agentSetupLine({ ...setup.agents[0], skill: false, hook: false })).toBe("Claude Code: not set up");
});
