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
  await app.waitUntil(() => !app.shows("id:activity-list"));
  // The shell names its tab (OSC 0); its menu moves it into the dock.
  const title = app.texts().find((text) => text.includes("@") && text.includes(": "))!;
  await app.rightClick(`text:${title}`);
  await app.chooseMenuItem("Move to Editor Area");
  await app.waitFor("label:Move to Panel");
  await app.wait(500);
  await app.screenshot(`${out}/61-terminal-in-dock.png`);
  await app.press("label:Move to Panel");
  await app.waitUntil(() => !app.shows("label:Move to Panel"));
  await app.wait(300);
  await app.screenshot(`${out}/62-terminal-back-in-panel.png`);
});
