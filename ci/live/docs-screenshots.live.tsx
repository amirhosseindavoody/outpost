// Not a *.test.tsx file, so plain `nsh test` leaves it out: it takes the
// screenshots in docs/images from the running app. Run it on a Linux debug
// session (docs/windows-debug.md) after `scripts/linux-debug/docs-demo.sh`,
// which makes the demo workspace, configures the mock agent as "Mock", starts
// the app and drives its terminals from outside the window.
import { open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;

const out = "/tmp/live/docs";
const says = (app: App, words: string) => app.texts().some((text) => text.includes(words));

async function shot(app: App, name: string) {
  await app.wait(600);
  await app.screenshot(`${out}/${name}.png`);
}

async function palette(app: App, query: string) {
  await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", query);
  await app.wait(300);
  await app.keyboard.press("Enter");
}

async function openPath(app: App, path: string) {
  if (!app.shows("id:explorer-tree")) await app.press("id:tab-explorer");
  await app.waitFor("id:explorer-tree");
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    if (!app.shows(`id:entry-${parts.slice(0, i + 1).join("/")}`)) await app.press(`id:entry-${folder}`);
  }
  await app.waitFor(`id:entry-${path}`);
  await app.press(`id:entry-${path}`);
  // A file tab's id is its path; a viewer's is `view:<path>`; an extension
  // block opened on a file has a block id, so only wait for something to open.
  await app.waitUntil(() => app.shows(`id:editor-tab-${path}`) || app.shows(`id:editor-tab-view:${path}`) || says(app, `: ${path.split("/").pop()}`), { timeout: 15_000 });
  await app.wait(800);
}

test("the window: explorer, editor, terminal panel and status bar", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  if (app.shows("id:status-trust") && says(app, "Restricted")) {
    await shot(app, "ui-trust-restricted");
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !says(app, "Restricted"), { timeout: 10_000 });
  }
  await openPath(app, "README.md");
  await openPath(app, "src/tides.py");
  await palette(app, "New terminal");
  // docs-demo.sh types into the first terminal it finds.
  await app.waitUntil(() => says(app, "Start the demo"), { timeout: 60_000 });
  await shot(app, "ui-window");
}, 180_000);

test("the sidebar views", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:tab-source-control");
  await app.waitFor("id:source-control-panel");
  await app.wait(1500);
  await shot(app, "sidebar-source-control");
  await app.press("id:activity-search");
  await app.waitFor("id:ws-search-query");
  await app.type("id:ws-search-query", "tide");
  await app.keyboard.press("Enter");
  await app.wait(2000);
  await shot(app, "sidebar-search");
  await app.press("id:tab-tours");
  await shot(app, "sidebar-tours");
  await app.press("id:tab-explorer");
}, 120_000);

test("the palette and quick open", async () => {
  const app = await open("../../App.tsx");
  await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "terminal");
  await shot(app, "palette");
  await app.keyboard.press("Escape");
  await app.press("id:open-quick-open");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "main");
  await shot(app, "quick-open");
  await app.keyboard.press("Escape");
}, 60_000);

test("viewers picked by the opener registry", async () => {
  const app = await open("../../App.tsx");
  await openPath(app, "data/cities.csv");
  await shot(app, "viewer-table");
  await openPath(app, "data/dunes.png");
  await shot(app, "viewer-image");
  await openPath(app, "data/firmware.bin");
  await shot(app, "viewer-hex");
  await openPath(app, "data/sample.zip");
  await shot(app, "viewer-archive");
  await openPath(app, "data/colors.log");
  await shot(app, "viewer-colored-output");
  await app.rightClick("id:editor-tab-view:data/colors.log");
  await shot(app, "dock-tab-menu");
  await app.keyboard.press("Escape");
}, 180_000);

test("the dock: blocks as tabs and split groups", async () => {
  const app = await open("../../App.tsx");
  await openPath(app, "src/main.rs");
  await app.press("id:open-settings");
  await app.waitFor("id:editor-tab-block:settings");
  await app.dragAndHold("id:editor-tab-block:settings", { x: 560, y: 300 });
  await shot(app, "dock-drop-target");
  await app.drop();
  await app.wait(500);
  await shot(app, "dock-split");
  await palette(app, "Open a new explorer");
  await app.wait(1500);
  await shot(app, "dock-explorer-block");
}, 120_000);

test("settings", async () => {
  const app = await open("../../App.tsx");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-scope-local");
  await app.press("id:settings-category-editor");
  await shot(app, "settings-local-editor");
  await app.press("id:settings-category-interface");
  await shot(app, "settings-interface");
  await app.press("id:settings-category-extensions");
  await app.wait(1000);
  await shot(app, "settings-extensions");
  await app.press("id:settings-scope-daemon");
  await app.press("id:settings-category-agents");
  await app.wait(1500);
  await shot(app, "settings-daemon-agents");
  await app.press("id:settings-scope-workspace");
  await shot(app, "settings-workspace");
}, 120_000);

test("an extension block opened on a file", async () => {
  const app = await open("../../App.tsx");
  await openPath(app, "data/todo.note");
  await app.waitUntil(() => says(app, "Notes in data/todo.note"), { timeout: 20_000 });
  await shot(app, "extension-form-block");
}, 60_000);

test("an agent session: conversation, changes, artifacts, side question, fork", async () => {
  const app = await open("../../App.tsx");
  await palette(app, "Close all tabs");
  await app.wait(500);
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-new-session", { timeout: 20_000 });
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-pick-agent");
  await app.press("id:agent-pick-agent");
  await app.press("id:agent-choice-Mock");
  await app.type("id:agent-prompt", "make-changes to the readme and the notes");
  await shot(app, "agent-new-session");
  await app.press("id:agent-start");
  await app.waitFor("id:agent-tab-changes", { timeout: 30_000 });
  await app.wait(4000);
  await shot(app, "agent-conversation");
  await app.press("id:agent-tab-changes");
  await shot(app, "agent-changes");
  await app.press("id:agent-tab-artifacts");
  await shot(app, "agent-artifacts");
  await app.press("id:agent-tab-chat");
  await app.press("id:agent-side-toggle");
  await app.type("id:agent-follow-up", "Which files did you change?");
  await app.press("id:agent-send");
  await app.waitUntil(() => says(app, "Side answer"), { timeout: 30_000 });
  await shot(app, "agent-side-question");
  await app.press("id:agent-side-close");
  await app.press("id:agent-fork");
  await app.waitUntil(() => says(app, "This fork"), { timeout: 20_000 });
  await app.type("id:agent-follow-up", "Run the tests");
  await app.press("id:agent-send");
  // The open session shows its own request; the bar at the top shows it in
  // every other view.
  await app.waitFor("id:agent-permission-option-allow-once", { timeout: 30_000 });
  await shot(app, "agent-permission");
  await openPath(app, "README.md");
  await app.waitFor("id:prompt-bar", { timeout: 15_000 });
  await shot(app, "prompt-bar");
  await app.press("id:prompt-option-allow-once");
  await app.press("id:tab-agents");
  await app.wait(3000);
  await shot(app, "agent-fork-tree");
  await app.press("id:tab-explorer");
  await app.wait(1500);
  await shot(app, "explorer-agent-marks");
}, 240_000);

test("terminal activity, ports and a link from a terminal", async () => {
  const app = await open("../../App.tsx");
  // docs-demo.sh has the terminal report a blocked state, listen on a port
  // and open a link once it sees explorer-agent-marks.png.
  await app.waitUntil(() => app.shows("id:status-ports"), { timeout: 90_000 });
  await app.press("id:status-ports");
  await app.wait(1500);
  await shot(app, "ports-block");
  await app.waitUntil(() => says(app, "waiting"), { timeout: 60_000 });
  await app.press("id:status-activity");
  await app.waitFor("id:activity-list", { timeout: 10_000 });
  await shot(app, "activity-block");
  await app.waitFor("id:url-offer", { timeout: 60_000 });
  await shot(app, "url-offer");
  await app.press("id:url-offer-dismiss");
}, 240_000);

test("the workspace rail, a terminal in the dock, an extension that can't run", async () => {
  const app = await open("../../App.tsx");
  await palette(app, "Close all tabs");
  await app.wait(500);
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-rail");
  await shot(app, "ui-workspace-rail");
  await app.keyboard.press("Escape");
  await app.wait(300);
  const title = app.texts().find((text) => text.includes("@") && text.includes(": "))!;
  await app.rightClick(`text:${title}`);
  await app.chooseMenuItem("Move to Editor Area");
  await app.waitFor("label:Move to Panel", { timeout: 10_000 });
  await shot(app, "terminal-in-dock");
  await app.press("label:Move to Panel");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-scope-local");
  await app.press("id:settings-category-extensions");
  await app.press("id:reload-extensions");
  await app.waitUntil(() => says(app, "Graph view"), { timeout: 10_000 });
  await shot(app, "settings-extension-requires");
}, 90_000);
