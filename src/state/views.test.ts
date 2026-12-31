import { expect, test } from "nsh/test";
import { defaultViewLayout, extractViewLayout, moveBeside, moveToBar, moveToSecond, stackOf, updateViewLayoutDoc, type ViewPlaces } from "./views";

const start = (): ViewPlaces => ({ left: [["explorer"], ["git"], ["agents"], ["search"], ["tours"]], right: ["workspaces"] });

test("a view dropped on another one goes above or below it", () => {
  const below = moveBeside(start(), ["git"], "explorer", true);
  expect(below.left).toEqual([["explorer", "git"], ["agents"], ["search"], ["tours"]]);
  expect(moveBeside(below, ["search"], "git", false).left[0]).toEqual(["explorer", "search", "git"]);
  expect(moveBeside(start(), ["search"], "workspaces", true)).toEqual({ left: [["explorer"], ["git"], ["agents"], ["tours"]], right: ["workspaces", "search"] });
  expect(moveBeside(start(), ["workspaces"], "explorer", true)).toEqual({ left: [["explorer", "workspaces"], ["git"], ["agents"], ["search"], ["tours"]], right: [] });
});

test("a view dropped on itself stays where it is", () => {
  const places = start();
  expect(moveBeside(places, ["git"], "git", true)).toBe(places);
  expect(moveToBar(places, ["git"])).toBe(places);
  expect(moveToBar(places, ["git"], "git", true)).toBe(places);
});

test("a stack changes its order", () => {
  const places: ViewPlaces = { left: [["explorer", "git", "search"]], right: [] };
  expect(moveBeside(places, ["search"], "explorer", false).left).toEqual([["search", "explorer", "git"]]);
  expect(moveBeside(places, ["explorer"], "search", true).left).toEqual([["git", "search", "explorer"]]);
});

test("the second sidebar takes one view, or all that share an icon", () => {
  const places: ViewPlaces = { left: [["explorer", "git"], ["agents"]], right: [] };
  expect(moveToSecond(places, ["git"])).toEqual({ left: [["explorer"], ["agents"]], right: ["git"] });
  expect(moveToSecond(places, ["explorer", "git"])).toEqual({ left: [["agents"]], right: ["explorer", "git"] });
});

test("a view goes back to the activity bar, at the end or beside an icon", () => {
  expect(moveToBar(start(), ["workspaces"])).toEqual({ left: [...start().left, ["workspaces"]], right: [] });
  expect(moveToBar(start(), ["workspaces"], "explorer", true).left.slice(0, 3)).toEqual([["explorer"], ["workspaces"], ["git"]]);
  expect(moveToBar(start(), ["search"], "explorer", false).left.map((group) => group[0])).toEqual(["search", "explorer", "git", "agents", "tours"]);
  const stacked: ViewPlaces = { left: [["explorer", "git"], ["agents"]], right: [] };
  expect(moveToBar(stacked, ["git"]).left).toEqual([["explorer"], ["agents"], ["git"]]);
  expect(moveToBar(stacked, ["git"], "explorer", false).left).toEqual([["git"], ["explorer"], ["agents"]]);
  expect(moveToBar(stacked, ["explorer", "git"], "agents", true).left).toEqual([["agents"], ["explorer", "git"]]);
});

test("a view's stack is the group it is in", () => {
  expect(stackOf({ left: [["explorer", "git"]], right: ["workspaces", "search"] }, "git")).toEqual(["explorer", "git"]);
  expect(stackOf({ left: [["explorer", "git"]], right: ["workspaces", "search"] }, "search")).toEqual(["workspaces", "search"]);
});

test("the layout comes back from state.json as it was saved", () => {
  const layout = { ...defaultViewLayout(), left: [["explorer" as const, "git" as const], ["agents" as const], ["search" as const], ["tours" as const]], folded: ["git" as const], heights: { explorer: 300 }, width: 260, hidden: true };
  const doc = updateViewLayoutDoc('{"workspaceRail":[{"name":"a","target":"/a"}]}', layout);
  expect(extractViewLayout(doc)).toEqual(layout);
  expect(JSON.parse(doc).workspaceRail).toEqual([{ name: "a", target: "/a" }]);
  expect(updateViewLayoutDoc(doc, defaultViewLayout())).toBe('{"workspaceRail":[{"name":"a","target":"/a"}]}');
});

test("a file with nothing, too little or nonsense in it still places every view once", () => {
  expect(extractViewLayout("")).toEqual(defaultViewLayout());
  expect(extractViewLayout("{oops")).toEqual(defaultViewLayout());
  const layout = extractViewLayout(JSON.stringify({ views: {
    left: [["git", "git", "mail"], "search", ["agents"], []], right: ["explorer", "git"], folded: ["mail", "git"], heights: { git: "tall", agents: 120.4 }, width: 9000, hidden: "yes",
  } }));
  expect(layout).toEqual({ left: [["agents"], ["search"], ["tours"]], right: ["explorer", "git", "workspaces"], folded: ["git"], heights: { agents: 120 }, width: 480, hidden: false });
});
