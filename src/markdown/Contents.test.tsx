import { open, test } from "nsh/test";

test("the list of headings reads the file once per change, and never for a caret that moves", async () => {
  const app = await open("../testing/ContentsProbe.tsx", { platform: "linux" });
  const state = async (expected: string) => {
    await app.press("id:count");
    await app.waitFor("text:" + expected);
  };
  await app.waitFor("id:markdown-heading-1 >> id:markdown-heading-active");
  await state("line 1, read 1, jumped 0");

  for (let moves = 0; moves < 9; moves++) await app.press("id:down");
  await app.waitFor("id:markdown-heading-10 >> id:markdown-heading-active");
  await state("line 10, read 1, jumped 0");

  // A line added above: the same rows, one line further down.
  await app.press("id:above");
  await app.waitFor("id:markdown-heading-7 >> id:markdown-heading-active");
  await app.press("id:markdown-heading-11");
  await state("line 10, read 2, jumped 11");
});
