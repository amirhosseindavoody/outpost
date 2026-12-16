import { expect, test } from "nsh/test";
import {
  agentAcceptsModel,
  agentModelChoices,
  agentsForPicker,
  emptyTranscript,
  isAgentTrustError,
  parseConfiguredAgents,
  permissionDenies,
  presentAgentDiff,
  reduceAgentEvents,
  relativeAge,
  sessionTitleText,
  type AgentEvent,
  type ConfiguredAgent,
} from "./agentTranscript";

function event(seq: number, body: AgentEvent["body"]): AgentEvent {
  return { seq, session_id: "s", body };
}

test("assistant and thought deltas append until another row breaks the run", () => {
  const first = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "assistant_text", text: "Hel" }),
    event(2, { type: "status", status: "running" }),
    event(3, { type: "assistant_text", text: "lo" }),
    event(4, { type: "thought", text: "Checking " }),
    event(5, { type: "thought", text: "the file." }),
    event(6, { type: "assistant_text", text: " Done." }),
  ]);
  expect(first.status).toBe("running");
  expect(first.lastSeq).toBe(6);
  expect(first.items.map((item) => item.kind === "assistant" || item.kind === "thought" ? item.text : item.kind)).toEqual([
    "Hello",
    "Checking the file.",
    " Done.",
  ]);

  const replay = reduceAgentEvents(first, [
    event(3, { type: "assistant_text", text: "lo" }),
    event(6, { type: "assistant_text", text: " Done." }),
    event(7, { type: "assistant_text", text: " More." }),
  ]);
  expect(replay.items.filter((item) => item.kind === "assistant").map((item) => item.kind === "assistant" ? item.text : "")).toEqual([
    "Hello",
    " Done. More.",
  ]);
  expect(replay.lastSeq).toBe(7);
});

test("a later tool update replaces command output from before approval", () => {
  const started = reduceAgentEvents(emptyTranscript(), [
    event(1, {
      type: "tool_call",
      id: "tool-1",
      title: "Run `python3 -m pytest`",
      kind: "execute",
      status: "in_progress",
      command: "python3 -m pytest",
      output: "Not in allowlist: python3",
    }),
  ]);
  const finished = reduceAgentEvents(started, [
    event(2, {
      type: "tool_call",
      id: "tool-1",
      title: "Run `python3 -m pytest`",
      kind: "execute",
      status: "failed",
      output: "Exit code: 1\n\nNo module named pytest",
    }),
  ]);
  const tool = finished.items[0];
  expect(tool?.kind).toBe("tool");
  if (tool?.kind === "tool") {
    expect(tool.output).toBe("Exit code: 1\n\nNo module named pytest");
    expect(tool.command).toBe("python3 -m pytest");
    expect(tool.status).toBe("failed");
  }
});

test("a completed tool clears a repeated approval note after permission resolves", () => {
  const note = "Not in allowlist: python3";
  const transcript = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "pending" }),
    event(2, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "in_progress" }),
    event(3, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "pending", output: note }),
    event(4, { type: "permission_request", request_id: "p1", tool_call_id: "tool-1", title: "Run python3", options: [{ id: "allow", name: "Allow", kind: "allow_once" }] }),
    event(5, { type: "permission_resolved", request_id: "p1", option_id: "allow" }),
    event(6, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "completed", output: note }),
  ]);
  const tool = transcript.items[0];
  expect(tool?.kind).toBe("tool");
  if (tool?.kind === "tool") expect(tool.output).toBe(undefined);

  const completionFirst = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "pending", output: note }),
    event(2, { type: "permission_request", request_id: "p1", tool_call_id: "tool-1", title: "Run python3", options: [{ id: "allow", name: "Allow", kind: "allow_once" }] }),
    event(3, { type: "tool_call", id: "tool-1", title: "Run python3", kind: "execute", status: "completed", output: note }),
    event(4, { type: "permission_resolved", request_id: "p1", option_id: "allow" }),
  ]);
  const completedTool = completionFirst.items[0];
  expect(completedTool?.kind).toBe("tool");
  if (completedTool?.kind === "tool") expect(completedTool.output).toBe(undefined);
});

test("tool calls merge by id and keep a command the later snapshot omits", () => {
  const started = reduceAgentEvents(emptyTranscript(), [
    event(1, {
      type: "tool_call",
      id: "tool-1",
      title: "Run echo",
      kind: "execute",
      status: "in_progress",
      command: "echo hi",
      locations: ["README.md"],
    }),
  ]);
  const finished = reduceAgentEvents(started, [
    event(2, {
      type: "tool_call",
      id: "tool-1",
      title: "Run echo",
      kind: "execute",
      status: "completed",
      output: "hi",
      diff: "--- a/README.md\n+++ b/README.md\n# Old\n---\n# New",
    }),
    event(3, {
      type: "tool_call",
      id: "tool-2",
      title: "Read",
      kind: "read",
      status: "completed",
    }),
  ]);
  const tools = finished.items.filter((item) => item.kind === "tool");
  expect(tools).toHaveLength(2);
  const echo = tools[0];
  expect(echo?.kind).toBe("tool");
  if (echo?.kind === "tool") {
    expect(echo.command).toBe("echo hi");
    expect(echo.output).toBe("hi");
    expect(echo.status).toBe("completed");
    expect(echo.locations).toEqual(["README.md"]);
    expect(echo.diff).toContain("README.md");
    expect(echo.key).toBe("tool:1");
  }
});

test("a restarted agent can reuse a tool id without changing its earlier card", () => {
  const tool = { type: "tool_call", id: "item_0", title: "Run command", kind: "execute", status: "completed" } as const;
  const transcript = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "user_message", text: "First prompt" }),
    event(2, { ...tool, output: "First result" }),
    event(3, { type: "user_message", text: "Follow-up" }),
    event(4, { ...tool, output: "Second result" }),
  ]);
  expect(transcript.items.flatMap((item) => item.kind === "tool" ? [item.output] : [])).toEqual([
    "First result", "Second result",
  ]);
});

test("a permission stays pending until it resolves, and a missing option denies it", () => {
  const pending = reduceAgentEvents(emptyTranscript(), [
    event(1, {
      type: "permission_request",
      request_id: "p1",
      tool_call_id: "tool-1",
      title: "Run echo",
      options: [
        { id: "allow-once", name: "Allow", kind: "allow_once" },
        { id: "allow-always", name: "Allow always", kind: "allow_always" },
        { id: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    }),
  ]);
  const card = pending.items[0];
  expect(card?.kind).toBe("permission");
  if (card?.kind === "permission") {
    expect(card.resolved).toBe(false);
    expect(card.options.map((option) => option.name)).toEqual(["Allow", "Allow always", "Reject"]);
  }

  const waiting = reduceAgentEvents(pending, [
    event(2, { type: "status", status: "waiting_approval" }),
  ]);
  const allowed = reduceAgentEvents(waiting, [
    event(3, { type: "permission_resolved", request_id: "p1", option_id: "allow-once" }),
  ]);
  expect(allowed.status).toBe("running");
  const allowedCard = allowed.items[0];
  expect(allowedCard?.kind).toBe("permission");
  if (allowedCard?.kind === "permission") {
    expect(allowedCard.resolved).toBe(true);
    expect(allowedCard.optionId).toBe("allow-once");
    expect(permissionDenies(allowedCard.optionId, allowedCard.options)).toBe(false);
  }

  const denied = reduceAgentEvents(pending, [
    event(4, { type: "permission_resolved", request_id: "p1" }),
    event(5, {
      type: "permission_request",
      request_id: "p2",
      title: "Write the file?",
      options: [{ id: "allow-once", name: "Allow", kind: "allow_once" }],
    }),
  ]);
  const rows = denied.items.filter((item) => item.kind === "permission");
  expect(rows.map((item) => item.kind === "permission" ? [item.requestId, item.resolved, item.optionId ?? ""] : [])).toEqual([
    ["p1", true, ""],
    ["p2", false, ""],
  ]);
  const first = rows[0];
  if (first?.kind === "permission") expect(permissionDenies(first.optionId, first.options)).toBe(true);
});

test("the same error is one row, fails the session, and titles it from the prompt", () => {
  const message = "session/new failed: Invalid request: Workspace Trust Required: /tmp/demo is not trusted (-32600)";
  const folded = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "user_message", text: "Explain the readme\nsecond line" }),
    event(2, { type: "error", message }),
    event(3, { type: "status", status: "starting" }),
    event(4, { type: "error", message }),
  ]);
  expect(folded.items.filter((item) => item.kind === "error")).toHaveLength(1);
  expect(folded.status).toBe("error");
  expect(folded.lastSeq).toBe(4);
  expect(sessionTitleText("New session", folded.items)).toBe("Explain the readme");
  expect(sessionTitleText("", folded.items)).toBe("Explain the readme");
  expect(sessionTitleText("Kept", folded.items)).toBe("Kept");
  expect(isAgentTrustError(message)).toBe(true);
  expect(isAgentTrustError("agent process exited")).toBe(false);
  const long = "x".repeat(90);
  expect(sessionTitleText("New session", [{ kind: "user", key: "user:1", text: long }])).toBe(`${"x".repeat(80)}…`);
  const different = reduceAgentEvents(folded, [
    event(5, { type: "error", message: "agent process exited" }),
  ]);
  expect(different.items.filter((item) => item.kind === "error")).toHaveLength(2);
});

test("plan rows update in place and empty deltas do not open a bubble", () => {
  const planned = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "assistant_text", text: "" }),
    event(2, { type: "plan", entries: [{ content: "Update the readme", status: "pending" }] }),
    event(3, { type: "plan", entries: [{ content: "Update the readme", status: "completed", priority: "high" }] }),
    event(4, { type: "error", message: "boom" }),
    event(5, { type: "done", stop_reason: "end_turn" }),
  ]);
  expect(planned.items.map((item) => item.kind)).toEqual(["plan", "error", "done"]);
  const plan = planned.items[0];
  expect(plan?.kind).toBe("plan");
  if (plan?.kind === "plan") expect(plan.entries).toEqual([{ content: "Update the readme", status: "completed", priority: "high" }]);
  expect(reduceAgentEvents(planned, [])).toBe(planned);
});

test("the picker keeps commands on PATH and shows mock only in mock mode", () => {
  const configured = parseConfiguredAgents(JSON.stringify({
    agents: [
      { name: "Codex", command: "codex", backend: "codex", models: ["gpt"] },
      { name: "Missing", command: "not-installed" },
      { name: "Mock ACP", command: "/usr/bin/outpostd", args: ["--agent-mock", "acp"], backend: "acp" },
    ],
  }));
  expect(parseConfiguredAgents("{}").map((agent) => agent.name)).toEqual([
    "Codex",
    "Claude Code",
    "Claude Code ACP",
    "Cursor",
    "Cursor Agent",
    "Gemini",
    "GitHub Copilot",
  ]);
  const foundBuiltins = new Set(["codex", "agent", "gemini", "claude-code-acp"]);
  expect(agentsForPicker(parseConfiguredAgents("{}"), foundBuiltins, false).map((agent) => [agent.name, agent.command, agent.backend])).toEqual([
    ["Codex", "codex", "codex"],
    ["Claude Code ACP", "claude-code-acp", "acp"],
    ["Cursor", "agent", "acp"],
    ["Gemini", "gemini", "acp"],
  ]);
  expect(parseConfiguredAgents(JSON.stringify({
    agents: [{ name: "Only", command: "only" }],
  })).map((agent) => agent.name)).toEqual(["Only"]);
  const found = new Set(["codex"]);
  expect(agentsForPicker(configured, found, false).map((agent) => agent.name)).toEqual(["Codex"]);
  const mocked = agentsForPicker(configured, found, true);
  expect(mocked.map((agent) => agent.name)).toEqual(["Codex", "Mock ACP"]);
  expect(agentsForPicker(configured, found, true, false).map((agent) => agent.name)).toEqual(["Codex"]);
  expect(agentsForPicker(configured, new Set(["/usr/bin/outpostd"]), true, false).map((agent) => agent.name)).toEqual(["Mock ACP"]);
  expect(agentsForPicker([], new Set(), true, false)).toEqual([]);
  const [copilot] = agentsForPicker(parseConfiguredAgents("{}"), new Set(["copilot"]), false, false);
  expect(copilot?.name).toBe("GitHub Copilot");
  expect(copilot?.backend).toBe("acp");
  const synthetic = agentsForPicker(
    configured.filter((agent) => agent.name !== "Mock ACP"),
    found,
    true,
  );
  expect(synthetic.some((agent: ConfiguredAgent) => agent.syntheticMock)).toBe(true);
});

test("Copilot uses the model IDs reported by the latest session", () => {
  const [copilot] = agentsForPicker(parseConfiguredAgents("{}"), new Set(["copilot"]), false);
  if (!copilot) throw new Error("missing Copilot default");
  expect(agentAcceptsModel(copilot)).toBe(true);
  expect(agentModelChoices(copilot, [])).toEqual([]);
  const reported = [
    { agent: copilot.name, command: "copilot", updated_ms: 2, available_models: ["auto", "fake-local", "auto"] },
    { agent: copilot.name, command: "copilot", updated_ms: 1, available_models: ["old-model"] },
    { agent: copilot.name, command: "copilot", updated_ms: 3 },
    { agent: "Custom", command: "copilot", updated_ms: 4, available_models: ["other-model"] },
  ];
  expect(agentModelChoices(copilot, reported)).toEqual(["auto", "fake-local"]);
  expect(agentModelChoices({ ...copilot, models: ["configured"] }, reported)).toEqual(["configured"]);
});

test("relative time and diff presentation stay pure", () => {
  expect(relativeAge(1_000, 1_000)).toEqual({ unit: "now" });
  expect(relativeAge(0, 5 * 60_000)).toEqual({ unit: "minutes", count: 5 });
  expect(relativeAge(0, 3 * 3_600_000)).toEqual({ unit: "hours", count: 3 });
  expect(relativeAge(0, 2 * 86_400_000)).toEqual({ unit: "days", count: 2 });

  const pair = presentAgentDiff("--- a/README.md\n+++ b/README.md\n# Old\n---\n# New");
  expect(pair).toEqual({ mode: "texts", oldText: "# Old", newText: "# New" });
  const patch = presentAgentDiff("--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n");
  expect(patch.mode).toBe("patch");
  const lines = presentAgentDiff("--- a/README.md\n+++ b/README.md\n-old\n+new");
  expect(lines.mode).toBe("lines");
});
