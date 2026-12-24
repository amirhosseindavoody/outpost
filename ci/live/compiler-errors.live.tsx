// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) on a workspace that is a
// Rust package with an error-free src/main.rs, on a host with cargo. The
// borrow error is one only `cargo check` finds, so rust-analyzer has it after
// a save and not before.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
const says = (app: App, words: string) => app.texts().some((line) => line.includes(words));
const out = "/tmp/live";

const broken = "fn twice() { let text = String::new(); drop(text); drop(text); }\n";
const error = "use of moved value: `text`";

test("a compiler error shows after a save and clears after the fix", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-src", { timeout: 60_000 });
  if (app.shows("id:status-trust") && says(app, "Restricted")) {
    await app.press("id:status-trust");
    await app.chooseMenuItem("Trust workspace");
    await app.waitUntil(() => !says(app, "Restricted"), { timeout: 10_000 });
  }
  if (!app.shows("id:entry-src/main.rs")) await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs", { timeout: 15_000 });
  await app.press("id:entry-src/main.rs");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("fn main"), { timeout: 15_000 });
  const fine = app.value("id:file-view")!;
  if (!app.shows("id:problems-panel")) await app.press("id:status-problems");
  await app.waitFor("id:problems-panel");
  await app.waitUntil(() => says(app, "No problems"), { timeout: 60_000 });
  // rust-analyzer installs, loads the package and runs its first check.
  await app.wait(20_000);
  await app.screenshot(`${out}/c1-fine.png`);

  await app.type("id:file-view", broken);
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes(broken.trim()), { timeout: 10_000 });
  await app.wait(3_000);
  expect(says(app, error)).toBe(false);
  await app.screenshot(`${out}/c2-before-save.png`);
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => says(app, error) && says(app, "rustc"), { timeout: 30_000 });
  // The next refreshes must leave it there.
  await app.wait(3_000);
  expect(says(app, error)).toBe(true);
  await app.screenshot(`${out}/c3-after-save.png`);

  // Undo may take the typed line back a word at a time.
  for (let step = 0; step < 40 && app.value("id:file-view") !== fine; step++) {
    await app.keyboard.press("mod+z");
    await app.wait(100);
  }
  expect(app.value("id:file-view")).toBe(fine);
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => says(app, "No problems"), { timeout: 30_000 });
  await app.wait(3_000);
  expect(says(app, "No problems")).toBe(true);
  await app.screenshot(`${out}/c4-fixed.png`);
}, 240_000);
