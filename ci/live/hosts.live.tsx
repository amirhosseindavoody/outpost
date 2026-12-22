// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) and a second saved workspace named
// "Other" whose root has notes.txt (see docs/windows-debug.md).
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a second workspace beside this one: preview, copy by menu and by drag", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  await app.press("id:open-command-palette");
  await app.type("id:palette-query", "Open another workspace beside");
  await app.press("id:palette-open-host");
  await app.chooseMenuItem("Other");
  await app.waitFor("id:files-host-1-entry-notes.txt", { timeout: 15_000 });
  await app.press("id:files-host-1-entry-notes.txt");
  await app.waitUntil(() => app.texts().some((text) => text.includes("notes.txt · Other")), { timeout: 10_000 });
  await app.wait(300);
  await app.screenshot(`${out}/90-host-preview.png`);

  await app.press("id:editor-tab-block:files:host-1");
  await app.rightClick("id:files-host-1-entry-notes.txt");
  await app.chooseMenuItem("Copy to demo9");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Copied 1 file(s)")), { timeout: 10_000 });
  await app.waitFor("id:entry-notes.txt", { timeout: 10_000 });

  // Drag README.md from a workspace explorer in the dock onto the other host's tree:
  // the workspace explorer goes to the right half, the host's stays on the left.
  await app.rightClick("id:entry-src");
  await app.chooseMenuItem("Open in New Explorer");
  await app.waitFor("id:files-2");
  await app.press("id:files-2-up");
  await app.waitFor("id:files-2-entry-README.md");
  await app.dragAndHold("id:editor-tab-block:files:2", { x: 560, y: 300 });
  await app.wait(300);
  await app.drop();
  // The left half shows the tab used last there: bring the host's explorer forward.
  await app.press("id:editor-tab-block:files:host-1");
  await app.waitFor("id:files-host-1");
  await app.wait(500);
  await app.screenshot(`${out}/91-host-side-by-side.png`);
  await app.dragAndHold("id:files-2-entry-README.md", { x: -450, y: 40 });
  await app.wait(300);
  await app.screenshot(`${out}/92-host-dragging.png`);
  await app.drop();
  await app.waitUntil(() => app.texts().some((text) => text.includes("README.md on Other")), { timeout: 10_000 });
  await app.wait(500);
  await app.screenshot(`${out}/93-host-copied.png`);
  expect(app.shows("id:files-host-1-entry-README.md")).toBe(true);
});
