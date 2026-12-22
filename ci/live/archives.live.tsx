// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a workspace with the files of
// docs/fixtures/edge-cases in edge/.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a zip opens as a folder, a log shows its colors, a cut-short image says so", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-edge");
  if (!app.shows("id:entry-edge/sample.zip")) await app.press("id:entry-edge");
  await app.waitFor("id:entry-edge/sample.zip");
  await app.press("id:entry-edge/sample.zip");
  await app.waitFor("id:files-archive-entry-src", { timeout: 10_000 });
  expect(app.shows("id:files-archive-entry-escape.txt")).toBe(true);
  await app.press("id:files-archive-entry-src");
  await app.waitFor("id:files-archive-entry-src/main.rs");
  await app.press("id:files-archive-entry-src/main.rs");
  await app.waitUntil(() => app.texts().some((text) => text.includes("main.rs · sample.zip")), { timeout: 10_000 });
  await app.press("id:editor-tab-view:edge/sample.zip");
  await app.wait(300);
  await app.screenshot(`${out}/96-archive.png`);
  await app.rightClick("id:files-archive-entry-src/main.rs");
  await app.chooseMenuItem("Extract next to the archive");
  await app.waitFor("id:entry-edge/main.rs", { timeout: 10_000 });

  await app.press("id:entry-edge/colors.log");
  await app.waitFor("id:ansi-viewer");
  await app.waitFor("id:ansi-line-4");
  await app.wait(300);
  await app.screenshot(`${out}/97-colors.png`);

  await app.press("id:entry-edge/truncated.png");
  await app.waitFor("id:image-viewer-error", { timeout: 10_000 });
  expect(app.texts().some((text) => text.includes("cut short"))).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/98-truncated.png`);
});
