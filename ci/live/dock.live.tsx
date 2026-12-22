// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app, on the demo project scripts/linux-debug/app.sh makes.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("dock: blocks as tabs, pane cards, drag to dock", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  if (!app.shows("id:entry-src/main.rs")) await app.press("id:entry-src");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:editor-tab-src/main.rs");

  await app.press("id:open-settings");
  await app.waitFor("id:editor-tab-block:settings");
  await app.wait(300);
  await app.screenshot(`${out}/30-settings-as-tab.png`);

  // Into the middle of the editor group: one group, settings as its tab.
  await app.dragAndHold("id:editor-tab-block:settings", { x: -280, y: 300 });
  await app.wait(250);
  await app.screenshot(`${out}/31-drop-highlight-centre.png`);
  await app.drop();
  await app.wait(400);
  await app.screenshot(`${out}/32-merged.png`);
  // Then to the right edge: a split, settings on the right.
  await app.dragAndHold("id:editor-tab-block:settings", { x: 560, y: 300 });
  await app.wait(250);
  await app.screenshot(`${out}/33-drop-highlight-right.png`);
  await app.drop();
  await app.wait(400);
  await app.screenshot(`${out}/34-split.png`);

  await app.press("id:settings-category-interface");
  await app.press("id:settings-local-panes-compact");
  await app.wait(400);
  await app.screenshot(`${out}/35-compact-panes.png`);
  await app.press("id:settings-local-panes-comfortable");

  await app.press("id:editor-tab-src/main.rs");
  expect(app.shows("id:file-view")).toBe(true);
});
