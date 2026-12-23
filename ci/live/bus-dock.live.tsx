// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) in a trusted workspace, with a
// shell outside driving the window's dock block while this test watches:
// it opens a terminal to the right, swaps an agent-less terminal into its
// place and back, and follows file.saved on the bus while README.md is saved.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("the dock block opens, swaps and brings back blocks for scripts", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-data", { timeout: 60_000 });
  if (app.shows("id:status-trust") && app.texts().includes("Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !app.texts().includes("Restricted"), { timeout: 10_000 });
  }
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.texts().some((text) => text.includes("A small project")), { timeout: 20_000 });
  // The shell sees the editor block, opens a terminal to its right and
  // writes BUS-ONE in it.
  await app.waitUntil(() => app.texts().some((text) => text.includes("BUS-ONE")), { timeout: 90_000 });
  await app.screenshot(`${out}/d1-opened-right.png`);
  // It swaps a second terminal into the first one's place.
  await app.waitUntil(() => app.texts().some((text) => text.includes("BUS-TWO")), { timeout: 60_000 });
  await app.waitUntil(() => !app.texts().some((text) => text.includes("BUS-ONE")), { timeout: 20_000 });
  await app.screenshot(`${out}/d2-swapped.png`);
  // And swaps the first back, still running: its earlier output is there.
  await app.waitUntil(() => app.texts().some((text) => text.includes("BUS-ONE")), { timeout: 60_000 });
  await app.screenshot(`${out}/d3-back.png`);
  expect(app.texts().some((text) => text.includes("BUS-TWO"))).toBe(false);
}, 300_000);
