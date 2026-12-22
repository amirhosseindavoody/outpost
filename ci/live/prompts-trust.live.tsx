// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). It trusts the workspace so that
// the driver can start agent sessions; prompts.live.tsx follows.
import { open, test } from "nsh/test";

test("trusts the workspace for agent sessions", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-src", { timeout: 20_000 });
  if (app.shows("id:status-trust") && app.texts().includes("Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !app.texts().includes("Restricted"), { timeout: 10_000 });
  }
});
