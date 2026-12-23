import { expect, test } from "nsh/test";
import { parseClientCommands } from "../clientCommands";
import {
  WINDOW_KINDS,
  blockIdOfDock,
  dockIdOfBlock,
  runWindowCall,
  textBetween,
  windowBlockInstances,
  windowCallResult,
  type WindowBlockHost,
} from "./windowBlocks";

test("dock ids map to block ids and back", () => {
  const cases: Array<[string, string | null, string]> = [
    ["src/main.rs", null, "editor:src/main.rs"],
    ["untitled:2", null, "editor:untitled:2"],
    ["view:data/cities.csv", "dev.outpost.table", "table:data/cities.csv"],
    ["view:logo.png", "dev.outpost.image", "image:logo.png"],
    ["block:diff:work:src/a.rs", null, "diff:work:src/a.rs"],
    ["block:files:2", null, "explorer:2"],
    ["block:settings", null, "settings"],
  ];
  for (const [dock, opener, id] of cases) {
    expect(blockIdOfDock(dock, opener)).toBe(id);
    expect(dockIdOfBlock(id)).toBe(dock);
  }
  // The daemon's own blocks keep their ids, so the window doesn't report them.
  expect(blockIdOfDock("block:terminal:3")).toBe(null);
  expect(blockIdOfDock("block:agent:7")).toBe(null);
  expect(blockIdOfDock("block:ext:tools.notes/board")).toBe(null);
  expect(blockIdOfDock("view:x.bin", "ext:tools/x")).toBe(null);
  expect(dockIdOfBlock("terminal:3")).toBe(null);
});

test("instances are one per block, with their kind", () => {
  const blocks = windowBlockInstances([
    { dockId: "README.md", title: "README.md" },
    { dockId: "README.md", title: "README.md" },
    { dockId: "block:settings", title: "Settings" },
    { dockId: "block:terminal:1", title: "bash" },
  ]);
  expect(blocks).toEqual([
    { id: "editor:README.md", kind: "editor", title: "README.md" },
    { id: "settings", kind: "settings", title: "Settings" },
  ]);
  for (const kind of WINDOW_KINDS) {
    expect(kind.methods.some((method) => method.name === "describe")).toBe(true);
    for (const method of kind.methods) expect(method.input_schema.type).toBe("object");
  }
});

function host(): WindowBlockHost & { events: string[] } {
  const events: string[] = [];
  const open = new Set(["src/a.rs", "block:settings"]);
  return {
    events,
    isOpen: (id) => open.has(id),
    title: (id) => id,
    selected: () => "src/a.rs",
    focus: (id) => events.push(`focus ${id}`),
    close: (id) => { open.delete(id); return true; },
    buffer: (path) => path === "src/a.rs" ? { text: "fn main() {\n    hi();\n}\n", dirty: true, revision: 4 } : null,
    selections: () => [{ anchor: { line: 1, column: 4 }, head: { line: 1, column: 8 } }],
    goto: (path, line, column) => events.push(`goto ${path} ${line}:${column}`),
    save: async () => true,
  };
}

test("calls read and move the editor through the window", async () => {
  const h = host();
  expect(await runWindowCall(h, "editor:src/a.rs", "text", {})).toEqual({ text: "fn main() {\n    hi();\n}\n", dirty: true, revision: 4, truncated: false });
  expect(await runWindowCall(h, "editor:src/a.rs", "selection", {})).toEqual({
    selections: [{ anchor: { line: 2, column: 5 }, head: { line: 2, column: 9 }, text: "hi()" }],
  });
  expect(await runWindowCall(h, "editor:src/a.rs", "goto", { line: 3 })).toEqual({ line: 3, column: 1 });
  expect(h.events).toEqual(["goto src/a.rs 3:1"]);
  expect(await runWindowCall(h, "editor:src/a.rs", "describe", {})).toEqual({
    id: "editor:src/a.rs", kind: "editor", title: "src/a.rs", path: "src/a.rs", selected: true,
  });
  expect(await runWindowCall(h, "settings", "close", {})).toEqual({ closed: true });
  expect(JSON.parse(await windowCallResult(h, "settings", "focus", {}))).toEqual({ ok: false, error: "this window shows no block settings" });
  expect(JSON.parse(await windowCallResult(h, "settings", "text", {})).ok).toBe(false);
  expect(JSON.parse(await windowCallResult(h, "editor:src/a.rs", "save", {}))).toEqual({ ok: true, value: { saved: true } });
});

test("selected text spans lines in either direction", () => {
  const text = "ab\ncd\nef";
  expect(textBetween(text, { line: 0, column: 1 }, { line: 2, column: 1 })).toBe("b\ncd\ne");
  expect(textBetween(text, { line: 2, column: 1 }, { line: 0, column: 1 })).toBe("b\ncd\ne");
});

test("block_call client commands parse with their arguments", () => {
  const raw = JSON.stringify({ commands: [{ id: 3, command: { type: "block_call", id: "editor:src/a.rs", method: "goto", args: { line: 2 } } }] });
  expect(parseClientCommands(raw)).toEqual([{ id: 3, command: { type: "block_call", id: "editor:src/a.rs", method: "goto", args: { line: 2 } } }]);
  const bad = JSON.stringify({ commands: [{ id: 3, command: { type: "block_call", id: "editor:a", method: "Goto!" } }] });
  expect(() => parseClientCommands(bad)).toThrow();
});
