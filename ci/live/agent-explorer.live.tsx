// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace with the
// mock ACP agent configured as "Mock". While it runs, a shell starts a
// session that edits README.md, docs/notes.md and old.txt ("make-changes"),
// then prompts it again so it waits on a permission request.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("the explorer marks files an agent edited and folders where a blocked session works", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-agent-README.md", { timeout: 60_000 });
  await app.wait(500);
  await app.screenshot(`${out}/e1-edited-marks.png`);
  await app.waitFor("id:entry-agent-badge-docs", { timeout: 60_000 });
  await app.wait(500);
  await app.screenshot(`${out}/e2-blocked-badge.png`);
  // Select README.md, so agents can ask for the selection.
  await app.press("id:entry-README.md");
  await app.wait(1500);
  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Mention in Agent Session > make-changes");
  await app.waitUntil(() => app.texts().includes("make-changes"), { timeout: 10_000 });
  await app.wait(1500);
  await app.screenshot(`${out}/e3-mentioned-in-session.png`);
  expect(app.shows("id:entry-agent-badge-docs")).toBe(true);
}, 120_000);
