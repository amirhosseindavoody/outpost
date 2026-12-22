// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app (scripts/linux-debug/app.sh) and a terminal of the workspace
// running `python3 -m http.server 8765`.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("a server in a terminal shows as a port, and opens on localhost", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:status-ports", { timeout: 20_000 });
  await app.press("id:status-ports");
  await app.waitFor("id:port-8765");
  expect(app.texts().some((text) => text.startsWith("8765"))).toBe(true);
  await app.wait(300);
  await app.screenshot(`${out}/99-ports.png`);
  await app.press("id:port-8765-copy");
  await app.waitUntil(() => app.texts().includes("Copied http://localhost:8765/"));
});
