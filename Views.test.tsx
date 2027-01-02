// The views of the activity bar in the whole window: the list of workspaces,
// and moving a view by dragging its icon or its header.
import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

const rail = [
  { name: "project", target: "dev@lab:/home/dev/project" },
  { name: "Docs", target: "/home/me/docs" },
  { name: "Trainer", target: "dev@gpu:/srv/trainer" },
];

async function start(state: Record<string, unknown> = {}) {
  const saved = { json: JSON.stringify({ workspaceRail: rail, ...state }) };
  const opened: string[] = [];
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WindowHost.clientState": () => saved.json,
        "WindowHost.clientStateUpdate": (json: string) => (saved.json = json),
        "WorkspaceHost.gitStatus": () => JSON.stringify({ repo: true, branch: "main", entries: [{ path: "README.md", index: " ", worktree: "M", untracked: false }] }),
        "WorkspaceHost.openTarget": (target: string) => {
          opened.push(target);
          const [host, root] = target.includes("@") ? target.split(":") : [null, target];
          return JSON.stringify({ root, host, entries: [{ name: "README.md", kind: "file" }] });
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.waitFor("id:workspace-list-open-Docs");
  const views = () => JSON.parse(saved.json).views;
  const x = (id: string) => app.layout(id)!.x;
  const y = (id: string) => app.layout(id)!.y;
  return { app, views, opened, x, y };
}

test("the workspaces are in sight from the start, whatever the first sidebar shows", async () => {
  const { app, x, views } = await start();
  expect(app.shows("id:second-sidebar")).toBe(true);
  expect(x("id:workspace-list")).toBeGreaterThan(900);
  await app.press("id:activity-search");
  await app.waitFor("id:search-panel");
  expect(app.shows("id:workspace-list-open-Trainer")).toBe(true);
  await app.press("id:toggle-sidebar");
  expect(app.shows("id:workspace-list-open-Trainer")).toBe(true);
  expect(views()).toBe(undefined);
});

test("a press on a workspace opens it, and the list stays where it is", async () => {
  const { app, opened } = await start();
  await app.press("id:workspace-list-open-Docs");
  await app.waitUntil(() => opened.includes("/home/me/docs"));
  await app.waitUntil(() => app.accessibility("id:workspace-list-open-Docs")?.selected === true);
  expect(app.shows("id:workspace-list-open-project")).toBe(true);
});

test("a workspace is added, renamed and removed in the list", async () => {
  const { app } = await start();
  await app.press("id:workspace-list-add");
  await app.type("id:folder-picker-input", "/home/me/notes");
  await app.press("id:folder-picker-target");
  await app.waitUntil(() => app.accessibility("id:workspace-list-open-notes")?.selected === true);
  await app.press("id:workspace-list-open-Docs");
  await app.waitUntil(() => app.accessibility("id:workspace-list-open-Docs")?.selected === true);
  await app.press("id:workspace-list-edit-notes");
  await app.clear("id:workspace-name");
  await app.type("id:workspace-name", "Notes");
  await app.press("id:workspace-save");
  await app.waitFor("id:workspace-list-open-Notes");
  expect(app.shows("id:workspace-name")).toBe(false);
  await app.press("id:workspace-list-remove-Notes");
  await app.waitUntil(() => !app.shows("id:workspace-list-open-Notes"));
});

test("an icon dragged onto the explorer stacks its view there, and the header folds it", async () => {
  const { app, views, y } = await start();
  const explorer = app.layout("id:view-section-explorer")!;
  const icon = app.layout("id:view-icon-git")!;
  await app.dragAndHold("id:view-icon-git", { x: explorer.x + 100 - icon.x, y: explorer.y + explorer.height * 0.8 - icon.y });
  await app.waitFor("id:view-drop-below-explorer");
  await app.waitFor("id:view-chip");
  await app.drop();
  await app.waitFor("id:source-control-panel");
  expect(app.shows("id:view-drop-below-explorer")).toBe(false);
  expect(app.shows("id:entry-README.md")).toBe(true);
  expect(y("id:source-control-panel")).toBeGreaterThan(y("id:explorer-tree"));
  expect(app.shows("id:tab-source-control")).toBe(false);
  await app.waitUntil(() => views()?.left[0].join() === "explorer,git");
  await app.press("id:view-fold-git");
  await app.waitUntil(() => app.layout("id:view-section-git")!.height <= 33);
  await app.waitUntil(() => views().folded.join() === "git");
  // Asking for the view unfolds it.
  await app.keyboard.press("mod+shift+g");
  await app.waitUntil(() => app.layout("id:view-section-git")!.height > 100);
});

test("a view dragged to the second sidebar stays there while the first one changes", async () => {
  const { app, views, x } = await start();
  await app.drag("id:view-icon-search", "id:view-section-workspaces");
  await app.waitUntil(() => views()?.right.includes("search"));
  expect(x("id:search-panel")).toBeGreaterThan(900);
  expect(app.shows("id:activity-search")).toBe(false);
  await app.press("id:tab-source-control");
  await app.waitFor("id:source-control-panel");
  expect(app.shows("id:search-panel")).toBe(true);
  expect(app.shows("id:workspace-list")).toBe(true);
});

test("a header dragged to the activity bar gives its view an icon again", async () => {
  const { app, views, x } = await start();
  await app.drag("id:view-header-workspaces", "id:view-icon-explorer");
  await app.waitFor("id:tab-workspaces");
  expect(app.shows("id:second-sidebar")).toBe(false);
  expect(app.shows("id:toggle-second-sidebar")).toBe(false);
  expect(x("id:workspace-list")).toBeLessThan(100);
  expect(views().right).toEqual([]);
  // With the second sidebar empty, the right edge of the window opens it.
  const icon = app.layout("id:tab-workspaces")!;
  await app.dragAndHold("id:view-icon-workspaces", { x: 1150 - icon.x, y: 200 });
  await app.waitFor("id:view-drop-second");
  await app.drop();
  await app.waitFor("id:second-sidebar");
  await app.waitUntil(() => views() === undefined || views().right.join() === "workspaces");
  expect(app.shows("id:entry-README.md")).toBe(true);
});

test("the line between two views shares out their height, and a typed commit message moves with its view", async () => {
  const { app, views } = await start({ views: { left: [["explorer", "git"], ["agents"], ["search"], ["tours"]], right: ["workspaces"] } });
  await app.waitFor("id:sc-commit-message");
  await app.type("id:sc-commit-message", "Half a thought");
  const before = app.layout("id:view-section-git")!.height;
  await app.drag("Resize the views", { x: 0, y: -120 });
  await app.waitUntil(() => app.layout("id:view-section-git")!.height > before + 80);
  await app.waitUntil(() => views().heights.git > before + 80);
  await app.drag("id:view-header-git", "id:view-section-workspaces");
  await app.waitUntil(() => views().right.includes("git"));
  expect(views().heights.git).toBe(undefined);
  await app.waitUntil(() => app.value("id:sc-commit-message") === "Half a thought");
});

test("icons change places in the bar", async () => {
  const { app, views, y } = await start();
  const search = app.layout("id:view-icon-search")!;
  const explorer = app.layout("id:view-icon-explorer")!;
  await app.drag("id:view-icon-search", { x: 0, y: explorer.y + 4 - (search.y + search.height / 2) });
  await app.waitUntil(() => views()?.left[0].join() === "search");
  expect(y("id:activity-search")).toBeLessThan(y("id:tab-explorer"));
  // The sidebar goes on showing what it showed.
  expect(app.shows("id:entry-README.md")).toBe(true);
});

test("Escape drops nothing", async () => {
  const { app, views } = await start();
  await app.dragAndHold("id:view-icon-git", "id:view-section-explorer");
  await app.waitFor("id:view-chip");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:view-chip"));
  await app.drop();
  await app.wait(200);
  expect(app.shows("id:tab-source-control")).toBe(true);
  expect(app.shows("id:view-drop-above-explorer") || app.shows("id:view-drop-below-explorer")).toBe(false);
  expect(views()).toBe(undefined);
});

test("the saved places come back, and one command resets them", async () => {
  const { app, views, x, y } = await start({ views: { left: [["agents"], ["explorer", "workspaces"]], right: ["git"], folded: [], heights: {}, width: 300, hidden: false } });
  await app.waitFor("id:source-control-panel");
  expect(Math.abs(app.layout("id:second-sidebar")!.width - 300)).toBeLessThanOrEqual(4);
  expect(y("id:workspace-list")).toBeGreaterThan(y("id:explorer-tree"));
  // The views that the file does not name follow.
  expect(app.shows("id:activity-search")).toBe(true);
  await app.keyboard.press("mod+alt+b");
  await app.waitUntil(() => !app.shows("id:source-control-panel"));
  await app.waitUntil(() => views().hidden === true);
  await app.keyboard.press("mod+shift+p");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Reset the places");
  await app.keyboard.press("Enter");
  await app.waitFor("id:tab-source-control");
  await app.waitUntil(() => views() === undefined);
  expect(x("id:workspace-list")).toBeGreaterThan(900);
});

test("the menu of an icon moves its view without a drag", async () => {
  const { app, views } = await start();
  await app.rightClick("id:view-icon-git");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  await app.chooseMenuItem("Move to the second sidebar");
  await app.waitUntil(() => views()?.right.join() === "workspaces,git");
  await app.waitFor("id:source-control-panel");
  await app.rightClick("id:view-header-git");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  await app.chooseMenuItem("Move to the activity bar");
  await app.waitFor("id:tab-source-control");
});
