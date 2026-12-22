// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). The first of two steps around a
// daemon restart: it opens a terminal in the panel. The driver then has that
// terminal print an OSC 7577 command, stops outpostd, and runs
// resume-after.live.tsx.
import { open, test } from "nsh/test";

test("opens a terminal before the daemon restarts", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:new-terminal", { timeout: 20_000 });
  await app.press("id:new-terminal");
  await app.wait(1500);
});
