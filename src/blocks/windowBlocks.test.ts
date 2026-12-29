import { expect, test } from "nsh/test";
import { parseClientCommands } from "../clientCommands";
import {
  WINDOW_KINDS,
  blockIdOfDock,
  dockIdOfAny,
  dockIdOfBlock,
  publicIdOfDock,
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
    ["block:preview:docs/guide.md", null, "preview:docs/guide.md"],
    ["block:settings", null, "settings"],
  ];
  for (const [dock, opener, id] of cases) {
    expect(blockIdOfDock(dock, opener)).toBe(id);
    expect(dockIdOfBlock(id)).toBe(dock);
  }
  // The daemon's own blocks keep their ids, so the window doesn't report them.
  expect(blockIdOfDock("block:terminal:3")).toBe(null);
  expect(blockIdOfDock("block:agent:7")).toBe(null);
  expect(blockIdOfDock("block:pkg:tools.notes/board:1")).toBe(null);
  expect(blockIdOfDock("view:x.bin", "pkg:tools/x")).toBe(null);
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
    { id: "dock", kind: "dock", title: "Dock" },
    { id: "explorer", kind: "explorer", title: "Explorer" },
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
    tabs: () => [...open].map((id) => ({ id: publicIdOfDock(id) ?? id, title: id })),
    hidden: () => [],
    open: async (id, place, beside) => { events.push(`open ${id} ${place} ${beside}`); return id; },
    swap: async (id, into) => { events.push(`swap ${id} ${into}`); },
    reveal: async (dockId, path) => { events.push(`reveal ${dockId ?? "sidebar"} ${path}`); },
    explorerSelection: (dockId) => dockId ? [] : ["src/a.rs", "data"],
  };
}

test("any public block id maps to its dock id", () => {
  expect(dockIdOfAny("terminal:3")).toBe("block:terminal:3");
  expect(dockIdOfAny("agent:7")).toBe("block:agent:7");
  expect(dockIdOfAny("dev.outpost.counter/counter:2")).toBe("block:pkg:dev.outpost.counter/counter:2");
  expect(dockIdOfAny("editor:README.md")).toBe("README.md");
  expect(dockIdOfAny("nonsense")).toBe(null);
  expect(publicIdOfDock("block:terminal:3")).toBe("terminal:3");
  expect(publicIdOfDock("block:pkg:dev.outpost.counter/counter:2")).toBe("dev.outpost.counter/counter:2");
  expect(publicIdOfDock("README.md")).toBe("editor:README.md");
});

test("the dock block lists, opens, swaps and closes blocks", async () => {
  const h = host();
  expect(await runWindowCall(h, "dock", "list", {})).toEqual({
    tabs: [{ id: "editor:src/a.rs", title: "src/a.rs" }, { id: "settings", title: "block:settings" }],
    hidden: [],
    selected: "editor:src/a.rs",
  });
  expect(await runWindowCall(h, "dock", "open", { id: "terminal:2", place: "right" })).toEqual({ opened: "terminal:2" });
  expect(await runWindowCall(h, "dock", "swap", { id: "agent:1", into: "terminal:2" })).toEqual({ shown: "agent:1", hidden: "terminal:2" });
  expect(await runWindowCall(h, "dock", "focus", { id: "editor:src/a.rs" })).toEqual({ focused: true });
  expect(await runWindowCall(h, "dock", "close", { id: "settings" })).toEqual({ closed: true });
  expect(h.events).toEqual(["open terminal:2 right null", "swap agent:1 terminal:2", "focus src/a.rs"]);
  expect(JSON.parse(await windowCallResult(h, "dock", "focus", { id: "settings" })).ok).toBe(false);
  expect(JSON.parse(await windowCallResult(h, "dock", "open", {})).error).toBe("id must be a block id");
});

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

test("explorers fill the explorer role: reveal and selection", async () => {
  const h = host();
  expect(await runWindowCall(h, "explorer", "reveal", { path: "./src/a.rs" })).toEqual({ revealed: "src/a.rs" });
  expect(await runWindowCall(h, "explorer", "selection", {})).toEqual({ paths: ["src/a.rs", "data"] });
  expect(h.events).toEqual(["reveal sidebar src/a.rs"]);
  expect(JSON.parse(await windowCallResult(h, "explorer", "reveal", { path: "../etc" })).ok).toBe(false);
  expect(WINDOW_KINDS.find((kind) => kind.kind === "explorer")?.roles).toEqual(["explorer"]);
  expect(WINDOW_KINDS.find((kind) => kind.kind === "preview")?.roles).toEqual(["preview"]);
  expect(WINDOW_KINDS.filter((kind) => kind.roles?.includes("viewer")).map((kind) => kind.kind)).toEqual(["editor", "table", "image", "hex", "ansi", "archive", "pdf", "word", "sheet", "large"]);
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
