// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app, on the demo project scripts/linux-debug/app.sh makes.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("dock: blocks as tabs, pane cards, drag to dock", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:editor-tab-README.md");
  if (!app.shows("id:entry-src/main.rs")) await app.press("id:entry-src");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:editor-tab-src/main.rs");

  await app.press("id:open-settings");
  await app.waitFor("id:editor-tab-block:settings");
  await app.wait(300);
  await app.screenshot(`${out}/30-settings-as-tab.png`);

  await app.dragAndHold("id:editor-tab-block:settings", { x: 520, y: 260 });
  await app.wait(250);
  await app.screenshot(`${out}/31-drop-highlight.png`);
  await app.drop();
  await app.wait(400);
  await app.screenshot(`${out}/32-split.png`);

  await app.press("id:settings-category-interface");
  await app.press("id:settings-local-panes-compact");
  await app.wait(400);
  await app.screenshot(`${out}/33-compact-panes.png`);
  await app.press("id:settings-local-panes-comfortable");

  await app.press("id:editor-tab-README.md");
  expect(app.shows("id:file-view")).toBe(true);
});
