// The app on the real Windows desktop host. A real host takes no stand-ins for the
// native module and the runner has no daemon to reach, so this checks what Windows does
// with nothing to connect to: the portable bundle loads, the window draws its text in
// the bundled fonts, and a failed connection is reported and can be retried. The
// workspace flows are in windows.test.tsx, which runs headless.
import { expect, open, test } from "nsh/test";

const SHOTS = "target/ui-screenshots";

test("Windows host: the app starts, reports that no workspace is reachable, and retries", async () => {
  const app = await open("../App.tsx", { width: 1280, height: 820 });
  await app.waitFor("id:retry-connection", { timeout: 90000 });
  expect(app.texts()).toContain("Workspace unavailable");
  const error = app.texts().find((text) => text.length > 0 && text !== "Workspace unavailable" && text !== "Retry connection");
  console.log(`HOST error shown: ${error}`);
  await app.screenshot(`${SHOTS}/host-01-unavailable.png`);

  await app.press("id:retry-connection");
  await app.waitFor("id:retry-connection", { timeout: 90000 });
  expect(app.texts()).toContain("Workspace unavailable");
  await app.screenshot(`${SHOTS}/host-02-retried.png`);
}, 240000);
