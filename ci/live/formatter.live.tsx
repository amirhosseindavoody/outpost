// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace that
// holds docs/examples/packages/demo.format in .outpost/packages and a
// data/messy.txt with trailing spaces. Format Document must go to the
// package's formatter block, not a language server.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("Format Document asks the package's formatter block", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  if (!app.shows("id:entry-data/messy.txt")) await app.press("id:entry-data");
  await app.waitFor("id:entry-data/messy.txt", { timeout: 15_000 });
  await app.press("id:entry-data/messy.txt");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("first   "), { timeout: 15_000 });
  await app.press("id:tab-actions");
  await app.chooseMenuItem("Format Document");
  await app.waitUntil(() => app.value("id:file-view") === "first\nsecond\n", { timeout: 20_000 });
  await app.screenshot(`${out}/f1-formatted.png`);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-packages");
  await app.waitUntil(() => app.texts().some((line) => line.includes("Tidy text formats .note, .txt")), { timeout: 10_000 });
  expect(app.shows("id:pkg-roles-demo.format")).toBe(true);
}, 120_000);
