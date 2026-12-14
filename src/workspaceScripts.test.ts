import { expect, test } from "nsh/test";
import { parseWorkspaceCommands, workspaceCommandActionId, workspaceCommandInput } from "./workspaceScripts";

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
