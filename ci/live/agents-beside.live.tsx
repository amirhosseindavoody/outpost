// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). While it runs, a shell in the
// workspace folder starts a terminal with `outpost block new terminal --show`,
// then has that terminal run `outpost block new terminal --beside`.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a block started with --show opens in the dock, and --beside opens next to it", async () => {
  const app = await open("../../App.tsx");
  // The first terminal shows in the dock: its tab offers Move to Panel.
  await app.waitFor("label:Move to Panel", { timeout: 60_000 });
  await app.wait(800);
  await app.screenshot(`${out}/b1-shown-in-dock.png`);
  // The second one, started from inside the first, opens in a group beside it.
  // Each shell names its tab (OSC 0) as user@host: folder.
  const shells = () => app.texts().filter((text) => text.includes("@") && text.includes(": ")).length;
  const before = shells();
  await app.waitUntil(() => shells() > before, { timeout: 90_000 });
  await app.wait(1500);
  await app.screenshot(`${out}/b2-opened-beside.png`);
  expect(shells()).toBeGreaterThan(before);
});
