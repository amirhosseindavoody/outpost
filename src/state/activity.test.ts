import { expect, test } from "nsh/test";
import { agentActivity, attentionCount, parseActivity, sortActivity } from "./activity";

test("activity: parsing, agent statuses and the list's order", () => {
  expect(parseActivity(" Blocked ")).toBe("blocked");
  expect(parseActivity("asleep")).toBe(null);
  expect(agentActivity("waiting_approval")).toBe("blocked");
  expect(agentActivity("running")).toBe("working");
  expect(agentActivity("canceled")).toBe("done");
  const items = sortActivity([
    { id: "a", kind: "terminal", title: "build", activity: "working", updatedMs: 5 },
    { id: "b", kind: "agent", title: "fix", activity: "blocked", updatedMs: 1 },
    { id: "c", kind: "terminal", title: "test", activity: "error", updatedMs: 2 },
    { id: "d", kind: "agent", title: "old", activity: "blocked", updatedMs: 9 },
    { id: "e", kind: "terminal", title: "shell", activity: "idle", updatedMs: 10 },
  ]);
  expect(items.map((item) => item.id)).toEqual(["d", "b", "c", "a", "e"]);
  expect(attentionCount(items)).toBe(3);
});
