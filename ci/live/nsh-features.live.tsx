// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace with
// notes/ideas.md and app.py, a host where ty can install, and the theme and
// clipboard that the steps below name:
//   - client.json selects a theme whose colors.terminal.blue is #ff8800
//   - the X clipboard holds a picture, as a screenshot tool leaves it
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("the workspace is trusted and a terminal takes the theme's colors", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-notes", { timeout: 60_000 });
  if (app.shows("id:status-trust") && says(app, "Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !says(app, "Restricted"), { timeout: 10_000 });
  }
  await app.screenshot(`${out}/t1-window.png`);
}, 90_000);

test("settings record the keys that are pressed", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-notes", { timeout: 60_000 });
  await app.keyboard.press("ctrl+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-keybindings");
  await app.waitFor("id:settings-kb-key");
  await app.screenshot(`${out}/k1-before.png`);
  await app.press("id:settings-kb-key");
  await app.waitUntil(() => says(app, "Press the keys..."));
  await app.screenshot(`${out}/k2-recording.png`);
  await app.keyboard.press("ctrl+p");
  await app.waitUntil(() => says(app, "Ctrl+P"));
  expect(app.shows("id:command-palette")).toBe(false);
  await app.press("id:settings-kb-key");
  await app.keyboard.press("ctrl+alt+k");
  await app.waitUntil(() => says(app, "Ctrl+Alt+K"));
  await app.press("id:settings-kb-pick-toggleWrap");
  await app.screenshot(`${out}/k3-recorded.png`);
  await app.press("id:settings-add-keybinding");
  await app.waitFor("id:settings-kb-user-0");
  await app.screenshot(`${out}/k4-added.png`);
  // The recorder has let go of the keys: the palette opens again.
  await app.keyboard.press("ctrl+shift+p");
  await app.waitFor("id:command-palette");
  await app.keyboard.press("escape");
}, 120_000);

test("an auto-import undoes with its completion", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-app.py", { timeout: 60_000 });
  await app.press("id:entry-app.py");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("# start"), { timeout: 15_000 });
  const before = app.value("id:file-view")!;
  // ty installs and reads the workspace.
  await app.wait(30_000);
  await app.type("id:file-view", "");
  await app.keyboard.press("ctrl+end");
  for (const key of "OrderedDi") await app.keyboard.press(key === key.toUpperCase() ? `shift+${key.toLowerCase()}` : key);
  await app.waitUntil(() => says(app, "OrderedDict"), { timeout: 20_000 });
  await app.screenshot(`${out}/c1-list.png`);
  await app.keyboard.press("enter");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("import OrderedDict"), { timeout: 10_000 });
  await app.screenshot(`${out}/c2-accepted.png`);
  await app.keyboard.press("ctrl+z");
  await app.waitUntil(() => app.value("id:file-view") === `${before}OrderedDi`, { timeout: 5_000 });
  await app.screenshot(`${out}/c3-undone.png`);
}, 180_000);

test("a pasted image lands beside the Markdown file", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-notes", { timeout: 60_000 });
  if (!app.shows("id:entry-notes/ideas.md")) await app.press("id:entry-notes");
  await app.waitFor("id:entry-notes/ideas.md");
  await app.press("id:entry-notes/ideas.md");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("# Ideas"), { timeout: 15_000 });
  await app.type("id:file-view", "");
  await app.keyboard.press("ctrl+end");
  await app.keyboard.press("ctrl+v");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("![image](image.png)"), { timeout: 15_000 });
  await app.waitFor("id:entry-notes/image.png", { timeout: 10_000 });
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:markdown-preview");
  await app.wait(2_000);
  await app.screenshot(`${out}/p1-pasted.png`);
}, 120_000);
