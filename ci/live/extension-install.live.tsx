// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) and a Git repository with an
// extension that the daemon can clone over ssh (EXT_URL in the run below
// is runner@localhost:/tmp/ext.git).
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("Settings installs an extension from Git, and saves its settings", async () => {
  const app = await open("../../App.tsx");
  app.onDialog((dialog) => (dialog.title?.startsWith("Install") ? "Install" : dialog.title?.startsWith("Update") ? "Update" : null));
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-extensions");
  await app.waitFor("id:ext-install-url", { timeout: 10_000 });
  await app.type("id:ext-install-url", "runner@localhost:/tmp/ext.git");
  await app.wait(200);
  await app.screenshot(`${out}/i1-install-card.png`);
  await app.press("id:ext-install");
  await app.waitUntil(() => says(app, "Installed."), { timeout: 60_000 });
  expect(app.dialogs()[0]!.title).toBe("Install this extension?");
  await app.waitFor("id:ext-from-demo.hooks");
  if (!app.shows("id:ext-settings-form-demo.hooks")) await app.press("id:ext-settings-demo.hooks");
  await app.waitFor("id:ext-settings-form-demo.hooks");
  await app.clear("id:ext-setting-demo.hooks-greeting");
  await app.type("id:ext-setting-demo.hooks-greeting", "hello from settings");
  await app.type("id:ext-setting-demo.hooks-token", "s3cret-token");
  await app.press("id:ext-settings-save-demo.hooks");
  await app.waitUntil(() => says(app, "Saved."), { timeout: 10_000 });
  await app.wait(300);
  await app.screenshot(`${out}/i2-installed-with-settings.png`);
  expect(app.shows("id:ext-setting-clear-demo.hooks-token")).toBe(true);
}, 120_000);
