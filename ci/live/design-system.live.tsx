// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app.
// Drives the running app (nsh test --attach) through the design system's
// first users, for scripts/linux-debug/app.sh drive. Screenshots go to
// $LIVE_OUT (default /tmp).
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("design system: palette, Settings > Interface, animation off", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");

  await app.press("id:top-command-trigger");
  await app.screenshot(`${out}/10-palette-entering.png`);
  await app.waitFor("id:command-palette");
  await app.wait(400);
  await app.screenshot(`${out}/11-palette.png`);
  await app.type("id:palette-query", "settings");
  await app.wait(200);
  await app.screenshot(`${out}/12-palette-filtered.png`);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:command-palette"));

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-interface");
  await app.waitFor("id:settings-local-animation");
  await app.wait(300);
  await app.screenshot(`${out}/13-settings-interface.png`);
  await app.press("id:settings-local-animation-off");
  await app.press("id:settings-save");
  await app.waitFor("id:settings-status");
  await app.wait(200);
  await app.screenshot(`${out}/14-animation-off-saved.png`);
  await app.press("id:settings-category-editor");
  await app.waitFor("id:settings-local-word-wrap");
  await app.press("id:settings-local-word-wrap");
  await app.screenshot(`${out}/15-switch-pressed.png`);
  await app.press("id:settings-local-word-wrap");
  await app.press("id:close-file-block:settings");

  await app.press("id:top-command-trigger");
  await app.screenshot(`${out}/16-palette-no-motion.png`);
  await app.waitFor("id:command-palette");
  await app.keyboard.press("Escape");

  await app.press("id:project-switcher");
  await app.wait(300);
  await app.screenshot(`${out}/17-workspace-popover.png`);
  await app.keyboard.press("Escape");
  expect(app.shows("id:entry-README.md")).toBe(true);
});
