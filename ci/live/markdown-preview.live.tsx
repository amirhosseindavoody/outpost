// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a workspace with a README.md
// and data/dunes.png (app.sh demo makes both).
// The Markdown preview is a block of its own: it opens beside the file,
// follows the text as it is typed, and Mod+Shift+M goes between the two.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("the Markdown preview opens beside its file and follows the text", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  await app.press("id:entry-README.md");
  await app.waitFor("id:markdown-open-preview", { timeout: 15_000 });
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:markdown-preview", { timeout: 15_000 });
  expect(app.shows("id:block-preview-README-md")).toBe(true);
  await app.screenshot(`${out}/m1-beside.png`);

  // Typing in the source shows up in the preview at once, before any save.
  await app.type("id:file-view-README.md", "\n## Typed just now\n");
  await app.waitUntil(() => says(app, "Typed just now"), { timeout: 10_000 });
  await app.screenshot(`${out}/m2-typed.png`);

  // An image of the workspace shows, and one that isn't there leaves its text.
  await app.type("id:file-view-README.md", "\n![dunes](data/dunes.png)\n\n![no such picture](data/none.png)\n");
  await app.waitFor("id:markdown-image-shown", { timeout: 15_000 });
  await app.waitUntil(() => says(app, "no such picture"), { timeout: 10_000 });
  expect(app.count("id:markdown-image-shown")).toBe(1);
  await app.screenshot(`${out}/m3-image.png`);

  // Clicking the source's tab selects it again.
  await app.press("id:editor-tab-README.md");
  await app.waitFor("id:file-view", { timeout: 10_000 });
}, 120_000);
