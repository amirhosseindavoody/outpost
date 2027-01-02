import { expect, test } from "nsh/test";
import { fileOfWorkspace, isVirtualBufferPath, isWebUrl, lookupCommand, parseClientCommands, pathInsideWorkspace, virtualBufferPath, isShowableBlockId } from "./clientCommands";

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

test("maps an absolute path inside the workspace root", () => {
  expect(pathInsideWorkspace("/home/dev/project", "/home/dev/project/src/main.rs")).toBe("src/main.rs");
  expect(pathInsideWorkspace("/home/dev/project/", "/home/dev/project/src/./main.rs")).toBe("src/main.rs");
  expect(pathInsideWorkspace("/home/dev/project", "/home/dev/project/src/../README.md")).toBe("README.md");
  expect(pathInsideWorkspace("/home/dev/project", "/home/dev/project")).toBe(null);
  expect(pathInsideWorkspace("/home/dev/project", "/home/dev/project-extra/file")).toBe(null);
  expect(pathInsideWorkspace("/home/dev/project", "/home/dev/project/../../etc/passwd")).toBe(null);
  expect(pathInsideWorkspace("/home/dev/project", "src/main.rs")).toBe(null);
  expect(pathInsideWorkspace("C:/work/app", "C:\\work\\app\\src\\main.rs")).toBe("src/main.rs");
});

test("looks up a palette action by id", () => {
  const commands = [
    { id: "zoom-reset", label: "Reset zoom" },
    { id: "save", label: "Save file" },
  ];
  expect(lookupCommand(commands, "zoom-reset")?.label).toBe("Reset zoom");
  expect(lookupCommand(commands, "missing")).toBe(undefined);
});

test("names a file as the workspace does, and by its full path outside", () => {
  expect(fileOfWorkspace("/home/dev/project", "/home/dev/project/src/main.rs")).toBe("src/main.rs");
  expect(fileOfWorkspace("/home/dev/project", "src/main.rs")).toBe("src/main.rs");
  expect(fileOfWorkspace("/home/dev/project", "/etc/hosts")).toBe("/etc/hosts");
  expect(fileOfWorkspace("/home/dev/project", "../other/notes.md")).toBe("/home/dev/other/notes.md");
  expect(fileOfWorkspace("C:\\work\\app", "c:\\temp\\log.txt")).toBe("c:\\temp\\log.txt");
});

test("names virtual buffers with an outpost prefix", () => {
  expect(virtualBufferPath("Note", [])).toBe("outpost: Note");
  expect(virtualBufferPath("Note", ["outpost: Note"])).toBe("outpost: Note (2)");
  expect(isVirtualBufferPath("outpost: Note")).toBe(true);
  expect(isVirtualBufferPath("src/main.rs")).toBe(false);
});

test("rejects a command queue with an unknown command", () => {
  expect(() => parseClientCommands(JSON.stringify({
    type: "client_commands",
    commands: [{ id: 1, command: { type: "close" } }],
  }))).toThrow("Invalid client commands");
  expect(() => parseClientCommands("{")).toThrow("Invalid client commands");
});

test("a web link to offer is http or https only", () => {
  const parsed = parseClientCommands(JSON.stringify({ type: "client_commands", commands: [{ id: 1, command: { type: "open_url", url: "https://example.com/a" } }] }));
  expect(parsed).toEqual([{ id: 1, command: { type: "open_url", url: "https://example.com/a" } }]);
  expect(isWebUrl("http://localhost:3000")).toBe(true);
  expect(isWebUrl("javascript:alert(1)")).toBe(false);
  expect(isWebUrl("file:///etc/passwd")).toBe(false);
  expect(isWebUrl("https://a b")).toBe(false);
  expect(() => parseClientCommands(JSON.stringify({ type: "client_commands", commands: [{ id: 2, command: { type: "open_url", url: "file:///x" } }] }))).toThrow();
});

test("a block to show is a terminal or agent session, beside another when it says so", () => {
  const raw = (command: unknown) => JSON.stringify({ type: "client_commands", commands: [{ id: 3, command }] });
  expect(parseClientCommands(raw({ type: "show_block", id: "terminal:1a-2", beside: "agent:s9" }))).toEqual([
    { id: 3, command: { type: "show_block", id: "terminal:1a-2", beside: "agent:s9" } },
  ]);
  expect(parseClientCommands(raw({ type: "show_block", id: "agent:s9", beside: "files" }))[0].command).toEqual({ type: "show_block", id: "agent:s9", beside: null });
  expect(isShowableBlockId("ext:demo/board")).toBe(false);
  expect(() => parseClientCommands(raw({ type: "show_block", id: "workspace" }))).toThrow();
});
