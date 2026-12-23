// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) in a trusted workspace with the
// sample package docs/examples/packages/dev.outpost.counter copied into the
// user's packages folder. It opens Counter from the palette, presses its
// buttons, and presses a block in its list, which focuses that block's tab
// through a call the package makes to the window.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a package block runs on its own, pushes its view and calls other blocks", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-data", { timeout: 60_000 });
  if (app.shows("id:status-trust") && app.texts().includes("Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !app.texts().includes("Restricted"), { timeout: 10_000 });
  }
  await app.wait(1500);
  if (!app.shows("id:palette-query")) await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Open Counter");
  await app.press("id:palette-package-block-dev.outpost.counter/counter");
  await app.waitUntil(() => app.texts().includes("Count: 0"), { timeout: 30_000 });
  // Its program read the workspace's top folder through the files block.
  await app.waitUntil(() => app.texts().includes("Top folder"), { timeout: 30_000 });
  await app.screenshot(`${out}/p1-counter.png`);
  await app.press("label:Add one");
  await app.waitUntil(() => app.texts().includes("Count: 1"), { timeout: 10_000 });
  await app.press("label:Add one");
  await app.waitUntil(() => app.texts().includes("Count: 2"), { timeout: 10_000 });
  await app.screenshot(`${out}/p2-counted.png`);
  // A shell outside opened README.md in the editor and asked the block to
  // refresh; pressing its row asks the window to focus that block.
  await app.waitUntil(() => app.texts().includes("editor:README.md"), { timeout: 60_000 });
  await app.press("text:editor:README.md");
  await app.waitUntil(() => app.texts().includes("A small project for trying outpost by hand."), { timeout: 20_000 });
  await app.screenshot(`${out}/p3-focused-editor.png`);
  expect(app.texts().some((text) => text.includes("A small project"))).toBe(true);
}, 240_000);
