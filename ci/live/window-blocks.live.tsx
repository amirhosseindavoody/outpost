// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh). While it runs, a shell in the
// workspace opens README.md and data/cities.csv with `outpost open`, then
// lists and calls the window's blocks with `outpost block` (editor text,
// goto, selection; the table viewer's describe and close).
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("files the window shows are blocks that the CLI can list and call", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("text:README.md", { timeout: 60_000 });
  // The shell opens both files; the table viewer shows the CSV's header.
  await app.waitFor("text:population", { timeout: 120_000 });
  await app.wait(1500);
  await app.screenshot(`${out}/w1-two-blocks.png`);
  // goto line 3 in README.md selects its tab again.
  await app.waitFor("text:A small project for trying outpost by hand.", { timeout: 60_000 });
  await app.wait(4000);
  await app.screenshot(`${out}/w2-after-goto-and-close.png`);
  expect(app.texts().some((text) => text.includes("population"))).toBe(false);
}, 240_000);
