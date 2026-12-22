import { expect, test } from "nsh/test";
import { buttonArgs, parseFormView } from "./extensionBlock";
import { extensionBlockKey, parseBlockId, parseExtensionBlockKey } from "./registry";
import { chooseOpener, extensionOpeners, isExtensionOpener, BUILT_IN_OPENERS, TABLE_OPENER } from "./openers";
import { parseExtensionList, runnableExtensionBlocks, runnableExtensionOpeners } from "../extensions";

test("reads a form view and drops what it does not know", () => {
  const view = parseFormView({
    title: "Notes",
    items: [
      { type: "text", text: "Two notes", style: "heading" },
      { type: "list", items: ["first", { label: "second", detail: "today" }, 7, { nope: 1 }] },
      { type: "table", columns: ["a", "b"], rows: [["1", 2, "extra"], ["3"]] },
      { type: "input", name: "note", label: "New note" },
      { type: "button", label: "Add", method: "add", args: { kind: "todo" }, primary: true },
      { type: "image", path: "pic.png" },
      { type: "chart", data: [] },
      { type: "button", label: "No method" },
    ],
  });
  expect(view?.title).toBe("Notes");
  expect(view?.items.map((item) => item.type)).toEqual(["text", "list", "table", "input", "button", "image"]);
  expect(view?.items[1]).toEqual({ type: "list", items: [{ label: "first" }, { label: "second", detail: "today" }, { label: "7" }] });
  expect(view?.items[2]).toEqual({ type: "table", columns: ["a", "b"], rows: [["1", "2"], ["3", ""]] });
  expect(parseFormView({ text: "no items" })).toBe(null);
  expect(parseFormView("[]")).toBe(null);
});

test("a button sends its args, the inputs and the opened file", () => {
  const button = { type: "button" as const, label: "Add", method: "add", args: { kind: "todo" }, primary: false };
  expect(buttonArgs(button, { note: "buy milk" }, "a.note")).toEqual({ kind: "todo", inputs: { note: "buy milk" }, path: "a.note" });
  expect(buttonArgs(button, {})).toEqual({ kind: "todo", inputs: {} });
});

test("extension block keys round-trip, with and without a file", () => {
  expect(extensionBlockKey("user.notes", "board")).toBe("user.notes/board");
  expect(parseExtensionBlockKey("user.notes/board@docs/a:b.note")).toEqual({ extension: "user.notes", block: "board", path: "docs/a:b.note" });
  expect(parseExtensionBlockKey("user.notes/board")).toEqual({ extension: "user.notes", block: "board" });
  expect(parseExtensionBlockKey("nonsense")).toBe(null);
  expect(parseBlockId("block:ext:user.notes/board@x.csv")).toEqual({ kind: "ext", key: "user.notes/board@x.csv" });
});

const list = JSON.stringify({
  type: "extensions",
  entries: [
    {
      id: "user.notes",
      name: "Notes",
      version: "1.0.0",
      description: "",
      source: "user",
      enabled: true,
      trusted_required: false,
      contributes: {
        commands: [],
        blocks: [{ id: "board", title: "Board", run: ["./board"], view: "form", methods: [{ name: "add", description: "Adds" }] }],
        openers: [{ id: "csv", title: "Notes table", block: "board", extensions: [".CSV"], globs: [], priority: 90 }],
      },
    },
  ],
});

test("extension openers run only when trusted and can win over a built-in", () => {
  const entries = parseExtensionList(list);
  expect(entries[0]!.contributes.blocks[0]!.run).toEqual(["./board"]);
  expect(runnableExtensionBlocks(entries, false)).toEqual([]);
  expect(runnableExtensionOpeners(entries, false)).toEqual([]);
  const openers = extensionOpeners(runnableExtensionOpeners(entries, true));
  expect(openers[0]!.id).toBe("ext:user.notes/csv");
  expect(isExtensionOpener(openers[0]!.id)).toBe(true);
  expect(chooseOpener({ path: "data/a.csv", kind: "text" }, [...BUILT_IN_OPENERS, ...openers])?.id).toBe("ext:user.notes/csv");
  expect(chooseOpener({ path: "data/a.csv", kind: "text" }, [...BUILT_IN_OPENERS, ...openers], { "*.csv": TABLE_OPENER })?.id).toBe(TABLE_OPENER);
  expect(chooseOpener({ path: "data/a.tsv", kind: "text" }, [...BUILT_IN_OPENERS, ...openers])?.id).toBe(TABLE_OPENER);
});
