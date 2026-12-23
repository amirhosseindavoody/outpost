// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a workspace that holds the
// example package docs/examples/packages/demo.notes in
// .outpost/packages/demo.notes and a data/todo.note file. It trusts the
// workspace, then checks each thing a package's blocks add to the window:
// the sidebar section, the opener, a view with an input and buttons, a
// palette command and its key, and Settings ▸ Packages.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("a package's blocks add a sidebar section, an opener, palette commands and keys", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  if (app.shows("id:status-trust") && says(app, "Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !says(app, "Restricted"), { timeout: 10_000 });
  }
  // The sidebar block started with the workspace and lists the notes files.
  await app.waitFor("id:pkg-sidebar-demo-notes-recent", { timeout: 30_000 });
  await app.waitUntil(() => says(app, "data/todo.note"), { timeout: 30_000 });
  await app.screenshot(`${out}/n1-sidebar.png`);

  // A .note file opens in the board, a block of the package's kind.
  if (!app.shows("id:entry-data/todo.note")) await app.press("id:entry-data");
  await app.press("id:entry-data/todo.note");
  await app.waitUntil(() => says(app, "Notes in data/todo.note"), { timeout: 30_000 });
  // The board's test ids carry its instance number.
  let board = "";
  await app.waitUntil(() => {
    for (let n = 1; n < 40 && !board; n++) if (app.shows(`id:pkg-block-demo-notes-board-${n}-input-note`)) board = `pkg-block-demo-notes-board-${n}`;
    return board !== "";
  }, { timeout: 10_000 });
  await app.type(`id:${board}-input-note`, "Buy milk");
  await app.press(`id:${board}-button-add`);
  await app.waitUntil(() => says(app, "Buy milk (me)"), { timeout: 15_000 });
  await app.screenshot(`${out}/n2-board.png`);

  // The palette command calls the board's summary method; text opens in a buffer.
  if (!app.shows("id:palette-query")) await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Show the notes");
  await app.waitFor("id:palette-package-method-demo.notes/board-summary", { timeout: 10_000 });
  await app.press("id:palette-package-method-demo.notes/board-summary");
  await app.waitUntil(() => says(app, "- Buy milk (me)"), { timeout: 15_000 });
  await app.screenshot(`${out}/n3-summary.png`);

  // Settings ▸ Packages lists it, with its key, and turning it off removes the sidebar section.
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-packages");
  await app.waitFor("id:package-row-workspace-demo.notes", { timeout: 10_000 });
  expect(says(app, "mod+alt+n runs Show the notes")).toBe(true);
  await app.screenshot(`${out}/n4-settings.png`);
  await app.press("id:package-enabled-workspace-demo.notes");
  await app.waitUntil(() => !app.shows("id:pkg-sidebar-demo-notes-recent"), { timeout: 15_000 });
  await app.press("id:package-enabled-workspace-demo.notes");
  await app.waitFor("id:pkg-sidebar-demo-notes-recent", { timeout: 30_000 });
}, 240_000);
