// Not a *.test.tsx file, so plain `nsh test` leaves it out: it needs the
// running app, on the demo project scripts/linux-debug/app.sh makes.
import { expect, open, test } from "nsh/test";

const out = "/tmp/live";

test("viewers: table, image, hex, broken link, Open With", async () => {
  const app = await open("../../App.tsx");
  await app.waitFor("id:entry-data");
  await app.press("id:entry-data");
  await app.waitFor("id:entry-data/cities.csv");

  await app.press("id:entry-data/cities.csv");
  await app.waitFor("id:table-row-1");
  await app.wait(300);
  await app.screenshot(`${out}/20-table.png`);
  await app.press("id:table-viewer-bar-forward");
  await app.waitFor("id:table-row-201");
  await app.wait(200);
  await app.screenshot(`${out}/21-table-page-2.png`);

  await app.press("id:entry-data/dunes.png");
  await app.waitFor("id:image-viewer-image");
  await app.wait(300);
  await app.screenshot(`${out}/22-image.png`);

  await app.press("id:entry-data/photo.txt");
  await app.waitFor("id:image-viewer-image");
  await app.wait(200);
  await app.screenshot(`${out}/23-txt-that-is-an-image.png`);

  await app.press("id:entry-data/firmware.bin");
  await app.waitFor("id:hex-line-0");
  await app.wait(200);
  await app.screenshot(`${out}/24-hex.png`);

  await app.press("id:entry-data/dangling");
  await app.waitFor("id:broken-link-view");
  await app.screenshot(`${out}/25-broken-link.png`);

  await app.press("id:entry-data/logo.svg");
  await app.waitFor("id:image-viewer-image");
  await app.wait(200);
  await app.screenshot(`${out}/26-svg.png`);

  await app.press("id:entry-data/cities.csv");
  await app.waitFor("id:table-viewer");
  await app.rightClick("id:entry-data/cities.csv");
  await app.chooseMenuItem("Open With > Text editor");
  await app.waitFor("id:file-view");
  await app.wait(200);
  await app.screenshot(`${out}/27-csv-as-text.png`);
  expect(app.value("id:file-view")?.startsWith("city,country,population")).toBe(true);
});
