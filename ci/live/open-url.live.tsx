// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) and a terminal that has just run
// `$BROWSER https://example.com/from-terminal`.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a terminal's web link waits in a bar until it is opened, copied or dismissed", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:url-offer", { timeout: 15_000 });
  expect(app.texts()).toContain("https://example.com/from-terminal");
  await app.wait(300);
  await app.screenshot(`${out}/95-url-offer.png`);
  await app.press("id:url-offer-copy");
  await app.waitUntil(() => !app.shows("id:url-offer"));
});
