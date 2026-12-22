import { expect, test } from "nsh/test";
import { answeredElsewhere, barPrompts, parsePrompts, promptKey } from "./prompts";

const json = JSON.stringify([
  {
    session: "a1",
    agent: "Claude Code",
    session_title: "Tidy the README",
    request_id: "7",
    title: "Run cargo test",
    options: [{ id: "allow-once", name: "Allow once", kind: "allow_once" }, { id: "reject", name: "Reject", kind: "reject_once" }],
  },
  { session: "", request_id: "8" },
  { session: "b2", agent: "Codex", session_title: "", request_id: "9", title: "Edit lib.rs", options: [{ id: 3 }] },
]);

test("reads prompts and drops malformed ones", () => {
  const prompts = parsePrompts(json);
  expect(prompts.map(promptKey)).toEqual(["a1/7", "b2/9"]);
  expect(prompts[0].options.map((option) => option.name)).toEqual(["Allow once", "Reject"]);
  expect(prompts[1].options).toEqual([]);
  expect(parsePrompts("not json")).toEqual([]);
});

test("the bar leaves out the session the window shows", () => {
  const prompts = parsePrompts(json);
  expect(barPrompts(prompts, "a1").map(promptKey)).toEqual(["b2/9"]);
  expect(barPrompts(prompts, null).length).toBe(2);
});

test("tells an answer that lost the race from other failures", () => {
  expect(answeredElsewhere(new Error("no pending permission request 7"))).toBe(true);
  expect(answeredElsewhere(new Error("daemon unavailable"))).toBe(false);
});
