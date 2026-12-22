// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace, with the
// mock ACP agent (`outpostd --agent-mock acp`) configured as "Mock" and a
// session of it started from the CLI, which waits on a permission request.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a session's permission request started from the CLI shows in the window", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:prompt-bar", { timeout: 20_000 });
  expect(app.texts()).toContain("Mock asks");
  await app.wait(300);
  await app.screenshot(`${out}/95-prompt-bar.png`);
  await app.press("id:prompt-option-allow-once");
  await app.waitUntil(() => !app.shows("id:prompt-bar"), { timeout: 10_000 });
  await app.wait(300);
  await app.screenshot(`${out}/96-prompt-answered.png`);
});
