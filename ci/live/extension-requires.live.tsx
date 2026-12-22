// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace with an
// extension in .outpost/extensions/demo.needy that requires
// program:surely-missing-tool.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("an extension that needs a program the host lacks is greyed out and left out of the palette", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-extensions");
  await app.waitFor("id:extension-needs-demo.needy", { timeout: 10_000 });
  expect(says(app, "Needs surely-missing-tool on the host, so it can't run here.")).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/r1-greyed-out.png`);
  await app.keyboard.press("escape");
  await app.keyboard.press("mod+shift+p");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Needy");
  await app.wait(500);
  expect(says(app, "Needy: Go")).toBe(false);
  await app.screenshot(`${out}/r2-not-in-palette.png`);
}, 120_000);
