import { expect, test, type App, type TouchAction } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

/** Rests a finger on `selector` for `ms`, after moving it down by `by`, and gives the labels of the menu that opened. */
async function touch(app: App, selector: string, ms: number, by = 0) {
  const down: TouchAction[] = [{ type: "down", target: selector }];
  if (by) down.push({ type: "move", position: { x: 40, y: by } });
  await app.touch([{ id: 1, actions: [...down, { type: "pause", duration: ms }] }]);
  const held = app.menu();
  if (held) await app.closeMenu();
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  return held?.map((entry) => entry.label) ?? null;
}

test("a held finger opens the menus of rows and tabs, and a tap opens the file", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 1100, height: 720, modules: modules() });
  await app.waitFor("id:entry-README.md");
  const row = await touch(app, "id:entry-README.md", 650);
  expect(row?.some((label) => label?.startsWith("Rename"))).toBe(true);
  // Lifting the finger after the menu opens nothing, and neither does a scroll.
  await app.wait(50);
  expect(app.shows("id:file-view")).toBe(false);
  expect(await touch(app, "id:entry-README.md", 650, 40)).toBe(null);

  await app.wait(150);
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  const tab = await touch(app, "id:editor-tab-README.md", 650);
  expect(tab?.length ?? 0).toBeGreaterThan(3);
  expect(app.shows("id:file-view")).toBe(true);
});
