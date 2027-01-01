import { expect, test } from "nsh/test";
import { emptyTranscript, reduceAgentEvents, type AgentEventBody, type Transcript } from "../agentTranscript";
import { chatRows, durationText, openPlan, rowsWith, runningStep, stepSeconds, tokensText, workCounts } from "./activity";

function after(state: Transcript, ...bodies: AgentEventBody[]): Transcript {
  return reduceAgentEvents(state, bodies.map((body, index) => ({ seq: state.lastSeq + index + 1, session_id: "s", body })));
}

const call = (id: string, kind: "read" | "edit" | "execute", path?: string): AgentEventBody => ({
  type: "tool_call", id, title: id, kind, status: "completed", ...(path ? { locations: [path] } : {}),
});

test("what an agent does between two messages is one row with its steps", () => {
  const first = after(emptyTranscript(),
    { type: "user_message", text: "Fix it" },
    { type: "thought", text: "Hm" },
    call("a", "read", "a.ts"),
    call("b", "read", "a.ts"),
    call("c", "read", "b.ts"),
    call("d", "execute"),
    { type: "assistant_text", text: "Done" },
    call("e", "edit", "a.ts"),
    { type: "done", stop_reason: "end_turn" },
  );
  const rows = chatRows(first.items);
  expect(rows.map((row) => row.key)).toEqual(["user:1", "work:thought:2", "assistant:7", "work:tool:8"]);
  const work = rows[1];
  if (work?.kind !== "work") throw new Error("no work row");
  expect(workCounts(work.steps)).toEqual([{ what: "read", count: 2 }, { what: "ran", count: 1 }]);

  // Only the rows that changed are new objects.
  const next = chatRows(after(first, { type: "user_message", text: "And this" }, { type: "assistant_text", text: "Yes" }).items, rows);
  expect(next.slice(0, 4).every((row, index) => row === rows[index])).toBe(true);
  expect(next.length).toBe(6);
});

test("a request that waits has no row, and one that was refused has a step", () => {
  const options = [{ id: "yes", name: "Allow", kind: "allow_once" }, { id: "no", name: "Deny", kind: "reject_once" }];
  const waiting = after(emptyTranscript(),
    { type: "user_message", text: "Go" },
    { type: "permission_request", request_id: "p", title: "Run rm", options },
    { type: "question", request_id: "q", message: "Which one?" },
  );
  expect(chatRows(waiting.items).length).toBe(1);
  const allowed = after(waiting, { type: "permission_resolved", request_id: "p", option_id: "yes" });
  expect(chatRows(allowed.items).length).toBe(1);
  const denied = after(waiting,
    { type: "permission_resolved", request_id: "p", option_id: "no" },
    { type: "question_answered", request_id: "q", action: "accept", answers: [{ title: "Name", answer: "b" }] },
  );
  expect(chatRows(denied.items).map((row) => row.kind)).toEqual(["item", "work", "item"]);
});

test("the plan shows above the message box while the turn runs", () => {
  const entries = [{ content: "One", status: "in_progress" }];
  const planned = after(emptyTranscript(), { type: "user_message", text: "Go" }, { type: "plan", entries });
  const plan = openPlan(planned.items, true);
  expect(plan?.entries).toEqual(entries);
  expect(chatRows(planned.items, [], plan).length).toBe(1);
  expect(openPlan(planned.items, false)).toBe(null);
  expect(chatRows(planned.items).length).toBe(2);
  expect(openPlan(after(planned, { type: "user_message", text: "Next" }).items, true)).toBe(null);
});

test("times, tokens and search are plain text", () => {
  const ran = after(emptyTranscript(),
    { type: "tool_call", id: "t", title: "Run tests", kind: "execute", status: "in_progress", command: "pixi run test", started_ms: 1000 });
  const row = chatRows(ran.items)[0];
  const step = row?.kind === "work" ? runningStep(row.steps) : null;
  if (!step) throw new Error("nothing runs");
  expect(stepSeconds(step, 1500)).toBe(null);
  expect(stepSeconds(step, 76_000)).toBe(75);
  expect([5, 75, 120, 3600, 3720].map(durationText)).toEqual(["5s", "1m 15s", "2m", "1h", "1h 2m"]);
  expect([12, 84_210, 1_000_000, 1_250_000].map(tokensText)).toEqual(["12", "84k", "1M", "1.3M"]);
  expect(rowsWith(chatRows(ran.items), "PIXI")).toEqual([0]);
  expect(rowsWith(chatRows(ran.items), " ")).toEqual([]);
});
