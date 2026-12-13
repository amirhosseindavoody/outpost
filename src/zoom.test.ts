import { expect, test } from "nsh/test";
import { resolveEffectiveSettings, zoomedFontSize } from "./settings";

test("content zoom changes editor and terminal size only", () => {
  const settings = resolveEffectiveSettings(
    JSON.stringify({ appearance: { contentZoom: 150, uiZoom: 120 }, editor: { fontSize: 13 }, terminal: { fontSize: 13 } }),
    "{}",
  );
  expect(settings.contentZoom).toBe(150);
  expect(settings.uiZoom).toBe(120);
  expect(settings.editorFontSize).toBe(zoomedFontSize(13, 150));
  expect(settings.terminalFontSize).toBe(20);
  expect(settings.editorFontSize).not.toBe(settings.uiZoom);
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
