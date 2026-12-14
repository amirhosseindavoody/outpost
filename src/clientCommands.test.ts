import { expect, test } from "nsh/test";
import { parseClientCommands } from "./clientCommands";

test("parses queued open, run, and show commands", () => {
  const commands = parseClientCommands(JSON.stringify({
    type: "client_commands",
    commands: [
      { id: 7, command: { type: "open", path: "/ws/src/main.rs", line: 12, column: null, wait: true } },
      { id: 8, command: { type: "run_action", action: "workbench.action.files.save" } },
      { id: 9, command: { type: "show_buffer", title: "Note", text: "hello" } },
    ],
  }));
  expect(commands).toEqual([
    { id: 7, command: { type: "open", path: "/ws/src/main.rs", line: 12, column: null, wait: true } },
    { id: 8, command: { type: "run_action", action: "workbench.action.files.save" } },
    { id: 9, command: { type: "show_buffer", title: "Note", text: "hello" } },
  ]);
});

test("rejects a command queue with an unknown command", () => {
  expect(() => parseClientCommands(JSON.stringify({
    type: "client_commands",
    commands: [{ id: 1, command: { type: "close" } }],
  }))).toThrow("Invalid client commands");
  expect(() => parseClientCommands("{")).toThrow("Invalid client commands");
});
