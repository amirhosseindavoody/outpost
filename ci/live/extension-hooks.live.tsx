// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) with the demo.hooks extension
// installed (extension-install.live.tsx). The run checks the event
// handler's log.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("an extension's key runs its command with its settings", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.keyboard.press("mod+shift+y");
  await app.waitUntil(() => says(app, "hello from settings"), { timeout: 15_000 });
  await app.wait(300);
  await app.screenshot(`${out}/k1-key-ran-command.png`);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-extensions");
  await app.waitUntil(() => says(app, "Keys: mod+shift+y runs Say hello"), { timeout: 10_000 });
  expect(says(app, "Runs on: file_saved, agent_status, terminal_exit")).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/k2-keys-and-events.png`);
}, 120_000);
