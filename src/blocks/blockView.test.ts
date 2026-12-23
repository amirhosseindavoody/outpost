import { expect, test } from "nsh/test";
import { isShowableBlockId } from "../clientCommands";
import { isPackageKind } from "./daemon";
import { actionArgs, parseBlockView } from "./blockView";

test("a package block's tree parses every item kind and drops the rest", () => {
  const tree = parseBlockView({
    title: "Counter",
    items: [
      { type: "markdown", text: "**hi**" },
      { type: "code", text: "fn main() {}", language: "rust" },
      { type: "code", text: "x", language: "bad lang!" },
      { type: "list", items: ["plain", { label: "row", detail: "d", method: "focus", args: { id: "editor:a" } }, { label: "bad", method: "No!" }] },
      { type: "tree", nodes: [{ label: "src", children: [{ label: "main.rs", method: "open", args: { path: "src/main.rs" } }] }] },
      { type: "toolbar", items: [{ type: "button", label: "Add", method: "increment", primary: true }, { label: "no method" }] },
      { type: "hologram" },
    ],
  });
  expect(tree?.title).toBe("Counter");
  expect(tree?.items.map((item) => item.type)).toEqual(["markdown", "code", "code", "list", "tree", "toolbar"]);
  const code = tree!.items[2];
  expect(code.type === "code" && code.language).toBe("");
  const list = tree!.items[3];
  expect(list.type === "list" && list.items).toEqual([
    { label: "plain" },
    { label: "row", detail: "d", action: { method: "focus", args: { id: "editor:a" } } },
    { label: "bad" },
  ]);
  const nodes = tree!.items[4];
  expect(nodes.type === "tree" && nodes.nodes[0].children[0].action).toEqual({ method: "open", args: { path: "src/main.rs" } });
  const toolbar = tree!.items[5];
  expect(toolbar.type === "toolbar" && toolbar.items.length).toBe(1);
  expect(parseBlockView({ items: "nope" })).toBe(null);
  expect(parseBlockView(null)).toBe(null);
});

test("actions send their own arguments and the inputs", () => {
  expect(actionArgs({ method: "add", args: { n: 1 } }, { title: "x" })).toEqual({ n: 1, inputs: { title: "x" } });
});

test("package kinds and their blocks are told apart from the daemon's", () => {
  expect(isPackageKind("dev.outpost.counter/counter")).toBe(true);
  expect(isPackageKind("terminal")).toBe(false);
  expect(isPackageKind("ext:a/b")).toBe(false);
  expect(isShowableBlockId("dev.outpost.counter/counter:3")).toBe(true);
  expect(isShowableBlockId("dev.outpost.counter/counter")).toBe(false);
  expect(isShowableBlockId("terminal:2")).toBe(true);
});
