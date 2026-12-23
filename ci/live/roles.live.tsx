// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace that
// holds a package whose kind fills the explorer role, chosen with
// `{"roles":{"explorer":"<package>/<kind>"}}` in .outpost/settings.json.
// Reveal in Explorer must then call that kind's reveal, not the sidebar.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("Reveal in Explorer goes to the kind chosen for the explorer role", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  if (app.shows("id:status-trust") && says(app, "Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !says(app, "Restricted"), { timeout: 10_000 });
  }
  await app.press("id:entry-README.md");
  await app.waitUntil(() => says(app, "README.md"), { timeout: 15_000 });
  if (!app.shows("id:palette-query")) await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Reveal active file");
  await app.waitFor("id:palette-reveal-active-file", { timeout: 10_000 });
  await app.press("id:palette-reveal-active-file");
  await app.waitUntil(() => says(app, "Revealed README.md"), { timeout: 30_000 });
  await app.screenshot(`${out}/r1-reveal.png`);

  // Settings ▸ Packages says which role the kind can fill.
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-packages");
  await app.waitUntil(() => says(app, "Reveal tree can be the explorer"), { timeout: 10_000 });
  expect(says(app, "roles.explorer")).toBe(true);
  await app.screenshot(`${out}/r2-settings.png`);
}, 180_000);
