import { open, test } from "nsh/test";

test("an answer from the workspace before the editor reports an undo changes nothing", async () => {
  const app = await open("../testing/VimProbe.tsx", { platform: "linux" });
  await app.press("id:focus");
  for (const key of "dd") await app.keyboard.press(key);
  await app.press("id:report");
  await app.waitUntil(() => app.shows(JSON.stringify("two\nthree\n")));
  for (const key of "dd") await app.keyboard.press(key);
  await app.press("id:report");
  await app.waitUntil(() => app.shows(JSON.stringify("three\n")));
  await app.keyboard.press("u");
  await app.press("id:answer");
  await app.press("id:report");
  await app.keyboard.press("u");
  await app.press("id:report");
  await app.waitUntil(() => app.shows(JSON.stringify("one\ntwo\nthree\n")));
});
