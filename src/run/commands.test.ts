import { expect, test } from "nsh/test";
import {
  newCommandId,
  parseEnvLines,
  parseWorkspaceCommands,
  runFileInput,
  withCommand,
  workspaceCommandActionId,
  workspaceCommandInput,
} from "./commands";

test("parses workspace commands and skips invalid entries", () => {
  const commands = parseWorkspaceCommands(JSON.stringify([
    { id: "lint", title: "Lint", command: "npm test" },
    { id: "build", title: " Build ", command: "npm run build", cwd: "packages/app" },
    { id: "lint", title: "Again", command: "npm test" },
    { id: "", title: "Missing id", command: "echo" },
    { id: "bad id", title: "Spaces", command: "echo" },
    { title: "No id", command: "echo" },
    { id: "no-command", title: "Nope" },
    { id: "no-title", command: "echo" },
    { id: "bad-cwd", title: "Bad cwd", command: "echo", cwd: 3 },
    { id: "empty-cwd", title: "Empty cwd", command: "echo", cwd: "  " },
    "nope",
    null,
  ]));
  expect(commands).toEqual([
    { id: "lint", title: "Lint", command: "npm test" },
    { id: "build", title: "Build", command: "npm run build", cwd: "packages/app" },
    { id: "empty-cwd", title: "Empty cwd", command: "echo" },
  ]);
  expect(workspaceCommandActionId("lint")).toBe("run:lint");
  expect(workspaceCommandInput(commands[0]!)).toBe("npm test\r");
  expect(workspaceCommandInput(commands[1]!)).toBe("cd 'packages/app' && npm run build\r");
  expect(workspaceCommandInput({ id: "q", title: "Q", command: "echo 'hi'" })).toBe("echo 'hi'\r");
  expect(workspaceCommandInput({
    id: "q",
    title: "Q",
    command: "echo",
    cwd: "O'Brien",
  })).toBe("cd 'O'\\''Brien' && echo\r");
});

test("returns no commands for invalid documents and missing fields", () => {
  expect(parseWorkspaceCommands("")).toEqual([]);
  expect(parseWorkspaceCommands("{")).toEqual([]);
  expect(parseWorkspaceCommands("{}")).toEqual([]);
  expect(parseWorkspaceCommands("null")).toEqual([]);
  expect(parseWorkspaceCommands(JSON.stringify({ id: "lint", title: "Lint", command: "npm test" }))).toEqual([]);
  expect(parseWorkspaceCommands(JSON.stringify([
    { id: "blank", title: "   ", command: "echo" },
    { id: "blank-cmd", title: "Blank", command: "   " },
  ]))).toEqual([]);
});

test("a command's variables reach the whole command in any shell", () => {
  const [command] = parseWorkspaceCommands(JSON.stringify([
    { id: "serve", title: "Serve", command: "make && ./serve", cwd: "web", env: { PORT: 8080, "bad name": "x", NOTE: "it's" } },
  ]));
  expect(command!.env).toEqual({ PORT: "8080", NOTE: "it's" });
  expect(workspaceCommandInput(command!)).toBe("cd 'web' && env PORT='8080' NOTE='it'\\''s' sh -c 'make && ./serve'\r");
});

test("runs Python and shell files with the program they name", () => {
  expect(runFileInput("tools/report.py", "import sys")).toBe("python3 'tools/report.py'\r");
  expect(runFileInput("a.sh", "")).toBe("bash 'a.sh'\r");
  expect(runFileInput("a.sh", "#!/bin/sh\necho")).toBe("sh 'a.sh'\r");
  expect(runFileInput("bin/tool", "#!/usr/bin/env python3.12\n")).toBe("python3.12 'bin/tool'\r");
  expect(runFileInput("-x.fish", "")).toBe("fish './-x.fish'\r");
  expect(runFileInput("main.rs", "fn main() {}")).toBe(null);
  expect(runFileInput("app.sh", "#!/usr/bin/env node")).toBe(null);
});

test("saves a command and keeps what it can't read", () => {
  const first = withCommand("", { id: "a", title: "A", command: "make" });
  expect(JSON.parse(first)).toEqual([{ id: "a", title: "A", command: "make" }]);
  const mixed = JSON.stringify([{ id: "a", title: "A", command: "make" }, { later: true }]);
  expect(JSON.parse(withCommand(mixed, { id: "a", title: "A", command: "make all" }))).toEqual([
    { id: "a", title: "A", command: "make all" }, { later: true },
  ]);
  expect(() => withCommand("{}", { id: "a", title: "A", command: "make" })).toThrow();
  expect(newCommandId("Run the Tests!", [])).toBe("run-the-tests");
  expect(newCommandId("a", parseWorkspaceCommands(first))).toBe("a-2");
  expect(newCommandId("运行", [])).toBe("run");
  expect(parseEnvLines("A=1\n B = two words \nno\n=x")).toEqual({ env: { A: "1", B: "two words" }, wrong: ["no", "=x"] });
});
