// Not a *.test.tsx file, so plain `nsh test` leaves it out: the second step
// after resume-before.live.tsx and a daemon restart. It waits for the shell
// that replaces the lost one, checks its Resume bar and presses Resume.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("offers and runs the resume command after the daemon restarts", async () => {
  const app = await open("../../App.tsx");
  await app.waitUntil(
    () => app.texts().includes("Restart shell") || app.texts().includes("The previous shell ran"),
    { timeout: 30_000 },
  );
  await app.screenshot(`${out}/90-after-restart.png`);
  if (!app.texts().includes("The previous shell ran")) await app.press("text:Restart shell");
  await app.waitFor("text:The previous shell ran", { timeout: 15_000 });
  expect(app.texts().some((text) => text.includes("RESUMED"))).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/91-resume-offer.png`);
  await app.press("text:Resume");
  await app.waitUntil(() => app.texts().some((text) => text.includes("RESUMED-42")), { timeout: 15_000 });
  await app.wait(300);
  await app.screenshot(`${out}/92-resumed.png`);
});
