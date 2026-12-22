// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app, on the demo project scripts/linux-debug/app.sh makes, with a
// daemon config that lists outpostd's mock agent (see the agents step below).
import { open, test } from "nsh/test";

const out = "/tmp/live";

test("explorer and agent sessions as blocks", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md");

  // A second explorer in the dock, started at data/.
  if (!app.shows("id:entry-data/cities.csv")) await app.press("id:entry-data");
  await app.rightClick("id:entry-data");
  await app.chooseMenuItem("Open in New Explorer");
  await app.waitFor("id:files-1-entry-data/cities.csv");
  await app.wait(300);
  await app.screenshot(`${out}/40-explorer-block.png`);
  await app.press("id:files-1-up");
  await app.waitFor("id:files-1-entry-README.md");
  await app.press("id:files-1-entry-src");
  await app.press("id:files-1-entry-src/main.rs");
  await app.waitFor("id:editor-tab-src/main.rs");
  await app.press("id:editor-tab-block:files:1");
  await app.wait(300);
  await app.screenshot(`${out}/41-explorer-block-up.png`);

  // Two agent sessions, side by side.
  await app.press("id:tab-agents");
  for (const prompt of ["Tidy the README", "Fix the build"]) {
    await app.press("id:agent-new-session");
    await app.waitFor("id:agent-prompt");
    await app.type("id:agent-prompt", prompt);
    await app.press("id:agent-start");
    await app.waitUntil(() => app.texts().filter((text) => text === prompt).length > 1, { timeout: 20_000 });
  }
  await app.wait(500);
  await app.screenshot(`${out}/42-two-sessions-as-tabs.png`);
  await app.rightClick("id:agent-manager >> text:Tidy the README");
  await app.chooseMenuItem("Open to the Side");
  await app.wait(600);
  await app.screenshot(`${out}/43-two-sessions-side-by-side.png`);
});
