import { expect, test } from "nsh/test";
import { resolveEffectiveSettings, zoomedFontSize } from "./settings";

test("the editor and the terminal take both zooms", () => {
  const settings = resolveEffectiveSettings(
    JSON.stringify({ appearance: { contentZoom: 150, uiZoom: 120 }, editor: { fontSize: 13 }, terminal: { fontSize: 13 } }),
    "{}",
  );
  expect(settings.contentZoom).toBe(150);
  expect(settings.uiZoom).toBe(120);
  expect(settings.editorFontSize).toBe(zoomedFontSize(13, 180));
  expect(settings.terminalFontSize).toBe(23);
});

test("drops a zoom outside 80 to 200", () => {
  const settings = resolveEffectiveSettings(
    JSON.stringify({ appearance: { contentZoom: 70, uiZoom: 240 } }),
    "{}",
  );
  expect(settings.contentZoom).toBe(100);
  expect(settings.uiZoom).toBe(100);
  expect(settings.editorFontSize).toBe(13);
});
