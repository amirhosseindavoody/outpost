// The zoom shortcuts in the whole window.
import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";
import { zoomedConfig } from "./src/state/zoom";

async function start(appearance: Record<string, unknown> = {}, native: Record<string, unknown> = {}) {
  const stubs = modules();
  const saved = { json: JSON.stringify({ appearance }) };
  const payload = () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: saved.json });
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WindowHost.clientConfig": payload,
        "WindowHost.clientConfigUpdate": (json: string) => { saved.json = json; return payload(); },
        ...native,
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  const zooms = () => {
    const now = (JSON.parse(saved.json) as { appearance?: Record<string, number> }).appearance ?? {};
    return [now.contentZoom ?? 100, now.uiZoom ?? 100];
  };
  const until = (content: number, ui: number) => app.waitUntil(() => zooms()[0] === content && zooms()[1] === ui);
  return { app, until, saved, height: (id: string) => app.layout("id:" + id)!.height, width: (id: string) => app.layout("id:" + id)!.width };
}

test("the plus key zooms the text, and with Shift the whole window", async () => {
  const { app, until, height, width } = await start();
  const row = height("entry-README.md");
  const sidebar = width("sidebar-panel");
  expect(height("status-bar")).toBe(22);

  await app.keyboard.press("mod+=");
  await until(110, 100);
  expect(height("status-bar")).toBe(22);
  expect(height("entry-README.md")).toBe(row);

  for (let presses = 0; presses < 5; presses++) await app.keyboard.press("mod+shift+=");
  await until(110, 150);
  await app.waitUntil(() => height("status-bar") === 33);
  expect(height("entry-README.md")).toBe(row * 1.5);
  expect(Math.abs(width("sidebar-panel") - sidebar * 1.5) <= 1).toBe(true);

  await app.keyboard.press("mod+shift+-");
  await app.keyboard.press("mod+-");
  await app.keyboard.press("mod+-");
  await until(90, 140);

  await app.keyboard.press("mod+0");
  await until(100, 100);
  await app.waitUntil(() => height("status-bar") === 22);
  expect(width("sidebar-panel")).toBe(sidebar);
});

test("the number pad's plus, which Windows reports with Shift, zooms the text", async () => {
  const { app, until } = await start({}, { "WindowHost.numberPadPlus": () => true });
  await app.keyboard.press("mod+shift+=");
  await until(110, 100);
});

test("a window opens at the zoom it was left at", async () => {
  // A value, not a function: the app reads it as it starts, without waiting.
  const { height } = await start({ uiZoom: 130 }, { "WindowHost.clientUiZoom": 130 });
  expect(height("status-bar")).toBe(29);
});

test("a zoom leaves the other settings alone and is not written at 100%", () => {
  const plus = (json: string) => JSON.parse(zoomedConfig(json, (zoom, kind) => kind === "uiZoom" ? zoom + 10 : zoom));
  expect(plus(`{"theme":"Ocean","appearance":{"panes":"compact","contentZoom":120}}`))
    .toEqual({ theme: "Ocean", appearance: { panes: "compact", contentZoom: 120, uiZoom: 110 } });
  expect(plus(`{"appearance":{"uiZoom":90}}`)).toEqual({});
  expect(plus(`{"appearance":{"uiZoom":200}}`)).toEqual({ appearance: { uiZoom: 200 } });
});
