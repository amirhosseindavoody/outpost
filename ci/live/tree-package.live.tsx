// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a trusted workspace with
// docs/examples/packages/demo.tree in .outpost/packages, src/main.rs, a
// README.md that starts "# Demo project", and
// `{"roles":{"explorer":"demo.tree/tree"}}` in .outpost/settings.json.
// The package's tree, built on the public API only, takes over Reveal in
// Explorer, opens folders and opens files.
import { open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

test("a file explorer built on the public API takes over Reveal in Explorer", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-README.md", { timeout: 60_000 });
  if (!app.shows("id:entry-src/main.rs")) await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs", { timeout: 15_000 });
  await app.press("id:entry-src/main.rs");
  await app.waitUntil(() => app.shows("id:file-view"), { timeout: 15_000 });
  if (!app.shows("id:palette-query")) await app.press("id:open-command-palette");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Reveal active file");
  await app.waitFor("id:palette-reveal-active-file", { timeout: 10_000 });
  await app.press("id:palette-reveal-active-file");
  await app.waitUntil(() => says(app, "Selected: src/main.rs"), { timeout: 30_000 });
  await app.screenshot(`${out}/t1-revealed.png`);

  // Clicking a file in the package's tree opens it through workspace.open.
  let block = "";
  await app.waitUntil(() => {
    for (let n = 1; n < 40 && !block; n++) if (app.shows(`id:pkg-block-demo-tree-tree-${n}`)) block = `pkg-block-demo-tree-tree-${n}`;
    return block !== "";
  }, { timeout: 10_000 });
  await app.press(`id:${block} >> text:README.md`);
  await app.waitUntil(() => says(app, "# Demo project"), { timeout: 15_000 });
  await app.screenshot(`${out}/t2-opened.png`);
}, 120_000);
