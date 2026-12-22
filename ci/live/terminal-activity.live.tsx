// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). Run it with a shell open that
// has printed an OSC 7501 status (see docs/windows-debug.md).
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a terminal's OSC 7501 status shows in Activity, and the terminal moves into the dock", async () => {
  const app = await open("../../App.tsx");
  await app.waitUntil(() => app.texts().includes("1 waiting"), { timeout: 15_000 });
  await app.press("id:status-activity");
  await app.waitFor("id:activity-group-blocked");
  await app.wait(300);
  await app.screenshot(`${out}/60-activity-list.png`);
  expect(app.texts()).toContain("Approve the migration?");
  await app.press("id:activity-close");
  const tab = app.texts().find((text) => /^bash \d+$|^\S+ \d+$/.test(text));
  const id = tab?.split(" ").pop() ?? "1";
  await app.rightClick(`id:terminal-tab-${id}`);
  await app.chooseMenuItem("Move to Editor Area");
  await app.waitFor(`id:block-terminal-${id}`);
  await app.wait(500);
  await app.screenshot(`${out}/61-terminal-in-dock.png`);
  await app.press(`id:terminal-block-to-panel-${id}`);
  await app.waitFor(`id:terminal-tab-${id}`);
  await app.wait(300);
  await app.screenshot(`${out}/62-terminal-back-in-panel.png`);
});
