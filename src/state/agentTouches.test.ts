import { expect, test } from "nsh/test";
import { fileMarks, folderBadges, mentionText, mergeTouchSessions, parseAgentTouches, TOUCH_WINDOW_MS } from "./agentTouches";

const now = 1_700_000_000_000;
const touches = parseAgentTouches(JSON.stringify({
  type: "agent_touches",
  now_ms: now,
  touches: [
    { path: "src/main.rs", session: "a", kind: "read", at_ms: now - 1000 },
    { path: "src/main.rs", session: "b", kind: "edited", at_ms: now - TOUCH_WINDOW_MS / 2 },
    { path: "docs/guide/intro.md", session: "b", kind: "read", at_ms: now - 2000 },
    { path: "old.txt", session: "a", kind: "edited", at_ms: now - TOUCH_WINDOW_MS - 1 },
    { path: 4, session: "a", kind: "read", at_ms: now },
    { path: "x", session: "a", kind: "looked", at_ms: now },
  ],
  sessions: [{ id: "b", title: "Review", status: "waiting_approval" }, { id: 3 }],
}));
const sessions = [
  { id: "a", title: "Fix the build", status: "idle" },
  { id: "b", title: "", status: "waiting_approval" },
];

test("reads the daemon's touches and drops malformed ones", () => {
  expect(touches.now_ms).toBe(now);
  expect(touches.touches.length).toBe(4);
  expect(parseAgentTouches("null").touches).toEqual([]);
  expect(touches.sessions).toEqual([{ id: "b", title: "Review", status: "waiting_approval" }]);
  expect(mergeTouchSessions([{ id: "a", title: "A", status: "idle" }, { id: "b", title: "Old", status: "running" }], touches.sessions))
    .toEqual([{ id: "a", title: "A", status: "idle" }, { id: "b", title: "Review", status: "waiting_approval" }]);
});

test("a file read and edited is marked edited, at its newest touch's strength", () => {
  const marks = fileMarks(touches, sessions);
  const main = marks.get("src/main.rs")!;
  expect(main.kind).toBe("edited");
  expect(main.strength > 0.99).toBe(true);
  expect(main.sessions).toEqual(["Fix the build", "Agent session"]);
  expect(marks.has("old.txt")).toBe(false);
  // Fifteen minutes later every mark has faded out.
  expect(fileMarks(touches, sessions, TOUCH_WINDOW_MS).size).toBe(0);
  expect(fileMarks(touches, sessions, TOUCH_WINDOW_MS / 2).get("src/main.rs")!.strength < 0.7).toBe(true);
});

test("folders where a busy session works get a badge, blocked first", () => {
  const badges = folderBadges(touches, sessions);
  expect(badges.get("src")).toBe("blocked");
  expect(badges.get("docs")).toBe("blocked");
  expect(badges.get("docs/guide")).toBe("blocked");
  expect(badges.has("")).toBe(false);
  const working = folderBadges(touches, [{ id: "a", title: "", status: "running" }, { id: "b", title: "", status: "done" }]);
  expect(working.get("src")).toBe("working");
  expect(working.has("docs")).toBe(false);
});

test("mentions add @paths to a draft", () => {
  expect(mentionText("", ["src/main.rs"])).toBe("@src/main.rs ");
  expect(mentionText("Look at", ["a.rs", "my file.md"])).toBe('Look at @a.rs @"my file.md" ');
  expect(mentionText("Look at ", ["a.rs"])).toBe("Look at @a.rs ");
  expect(mentionText("x", [])).toBe("x");
});
