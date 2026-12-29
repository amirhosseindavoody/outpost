import { expect, test } from "nsh/test";
import { inNewGroup, moveTab, withoutTab, type TerminalGroup } from "./groups";

type Tab = { id: string };
const groups = (...sets: string[]): TerminalGroup<Tab>[] => sets.map((set, index) => ({ key: index + 1, tabs: [...set].map((id) => ({ id })), active: set[0]! }));
const shown = (list: TerminalGroup<Tab>[] | null) => list?.map((group) => group.tabs.map((tab) => tab.id).join("") + ":" + group.active).join(" ");
const first = (tabs: Tab[]) => tabs[0]?.id ?? null;

test("a split opens beside the focused group, up to four", () => {
  expect(shown(inNewGroup(groups("a", "b"), { id: "x" }, "a", 9))).toBe("a:a x:x b:b");
  expect(shown(inNewGroup(groups("a", "b", "c", "d"), { id: "x" }, "d", 9))).toBe("ax:x b:b c:c d:d");
});

test("a tab moves on to the next group or to one of its own", () => {
  expect(shown(moveTab(groups("ab", "c", "d"), "a", false, 9, first))).toBe("b:b ca:a d:d");
  expect(shown(moveTab(groups("ab", "c"), "c", false, 9, first))).toBe("abc:c");
  expect(shown(moveTab(groups("ab", "c"), "a", true, 9, first))).toBe("b:b a:a c:c");
  expect(shown(moveTab(groups("ab"), "b", false, 9, first))).toBe("a:a b:b");
  expect(moveTab(groups("a", "b"), "a", true, 9, first)).toBe(null);
  expect(moveTab(groups("a"), "z", false, 9, first)).toBe(null);
});

test("closing the last tab of a group closes the group", () => {
  expect(shown(withoutTab(groups("ab", "c"), "c", first))).toBe("ab:a");
  expect(shown(withoutTab(groups("ab", "c"), "a", first))).toBe("b:b c:c");
});
