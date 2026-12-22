// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). Turns Settings > Agents > Teach
// agents to use outpost on and off; the run checks the files in $HOME after
// each step.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));

const out = "/tmp/live";

test("Settings > Agents teaches agents to use outpost, and forgets it", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-scope-daemon");
  await app.press("id:settings-category-agents");
  await app.waitFor("id:settings-agent-setup-claude", { timeout: 10_000 });
  expect(says(app, "Claude Code: not set up")).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/a1-agents-off.png`);

  await app.press("id:settings-agent-setup-switch");
  await app.waitFor("id:settings-agent-setup-message", { timeout: 10_000 });
  await app.waitUntil(() => says(app, "Claude Code: skill and session hook installed"));
  expect(says(app, "added the skill")).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/a2-agents-on.png`);
});

test("turning it off removes outpost's files", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:settings-agent-setup-claude", { timeout: 10_000 });
  await app.press("id:settings-agent-setup-switch");
  await app.waitUntil(() => says(app, "Claude Code: not set up"));
  await app.wait(300);
  await app.screenshot(`${out}/a3-agents-off-again.png`);
});
