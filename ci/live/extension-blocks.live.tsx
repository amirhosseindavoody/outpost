// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a workspace that has the demo
// extension in .outpost/extensions/demo.notes and a data/todo.note file.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a workspace extension's opener, form block and tui block", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-data");
  if (app.shows("id:status-trust") && app.texts().includes("Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !app.texts().includes("Restricted"), { timeout: 10_000 });
  }
  if (!app.shows("id:entry-data/todo.note")) await app.press("id:entry-data");
  await app.waitFor("id:entry-data/todo.note");
  await app.press("id:entry-data/todo.note");
  const block = "id:ext-block-demo-notes-board-data-todo-note";
  await app.waitFor(block, { timeout: 15_000 });
  await app.waitUntil(() => app.texts().includes("Notes in data/todo.note"), { timeout: 15_000 });
  expect(app.texts()).toContain("buy milk");
  await app.wait(300);
  await app.screenshot(`${out}/80-extension-form.png`);

  await app.type("id:ext-block-demo-notes-board-data-todo-note-input-note", "water the plants");
  await app.press("id:ext-block-demo-notes-board-data-todo-note-button-add");
  await app.waitUntil(() => app.texts().includes("water the plants"), { timeout: 15_000 });
  expect(app.texts()).toContain("3 notes");
  await app.wait(300);
  await app.screenshot(`${out}/81-extension-form-added.png`);

  await app.press("id:open-command-palette");
  await app.type("id:palette-query", "Open Clock");
  await app.press("id:palette-extension-block-demo.notes-clock");
  // The clock runs in a shell in the dock; the terminal surface draws it.
  await app.waitUntil(() => app.texts().some((text) => text.includes("block: ext:demo.notes/clock")), { timeout: 15_000 });
  expect(app.texts()).toContain("Clock");
  await app.wait(2500);
  await app.screenshot(`${out}/82-extension-tui.png`);
});
