import { expect, test } from "nsh/test";
import {
  DARK_THEME_NAME,
  LIGHT_THEME_NAME,
  listThemes,
  mergeTheme,
  readThemeSources,
  resolveThemeColors,
  terminalPalette,
  validateTheme,
  type TerminalColors,
} from "./themes";

const light = {
  background: "#ffffff",
  primary: "#416fd2",
  git: { added: "#1b7f55", modified: "#8f5a12" },
};
const dark = {
  background: "#0f1011",
  primary: "#638fee",
  git: { added: "#4cb782", modified: "#f2c94c" },
};

test("mergeTheme ignores unknown keys and non-string values", () => {
  const merged = mergeTheme(light, {
    background: "#111111",
    primary: 12,
    missing: "#abcdef",
    git: { added: "#00ff00", extra: "nope", modified: 4 },
  });
  expect(merged.background).toBe("#111111");
  expect(merged.primary).toBe("#416fd2");
  expect(merged.git.added).toBe("#00ff00");
  expect(merged.git.modified).toBe("#8f5a12");
  expect("missing" in merged).toBe(false);
  expect("extra" in merged.git).toBe(false);
  expect(light.background).toBe("#ffffff");
  expect(light.git.added).toBe("#1b7f55");
});

test("validateTheme reports structural errors and keeps unknown color keys", () => {
  expect(validateTheme({ outpost: 1, name: "Ocean", extends: "dark", colors: { nope: 1 } }, light)).toEqual([]);
  expect(validateTheme([], light)).toEqual(["Theme must be a JSON object"]);
  const errors = validateTheme({
    outpost: 2,
    name: "",
    extends: "blue",
    colors: { background: 1, git: { added: false } },
  }, light);
  expect(errors).toContain("outpost must be 1");
  expect(errors).toContain("name must be a non-empty string");
  expect(errors).toContain('extends must be "light" or "dark"');
  expect(errors).toContain("colors.background must be a string");
  expect(errors).toContain("colors.git.added must be a string");
});

test("lists built-in themes and shows invalid user themes with their error", () => {
  const entries = listThemes([
    { file: "b.json", text: "{" },
    {
      file: "a.json",
      text: JSON.stringify({ outpost: 1, name: "Ocean", extends: "dark", colors: { background: "#001122" } }),
    },
    {
      file: "c.json",
      text: JSON.stringify({ outpost: 1, name: LIGHT_THEME_NAME, extends: "light" }),
    },
  ], light);
  expect(entries.map((entry) => entry.name)).toEqual([LIGHT_THEME_NAME, DARK_THEME_NAME, "Ocean", "b.json", LIGHT_THEME_NAME]);
  expect(entries[0]?.error).toBe(null);
  expect(entries[1]?.error).toBe(null);
  expect(entries[2]?.error).toBe(null);
  expect(entries[2]?.extends).toBe("dark");
  expect(entries[3]?.error && entries[3].error.length > 0).toBe(true);
  expect(entries[4]?.error).toContain("already used");
});

test("resolveThemeColors falls back to light and applies a valid override", () => {
  const ocean = {
    file: "ocean.json",
    text: JSON.stringify({
      outpost: 1,
      name: "Ocean",
      extends: "dark",
      colors: { background: "#001122", git: { added: "#22aa88" } },
    }),
  };
  expect(resolveThemeColors("", [], light, dark)).toBe(light);
  expect(resolveThemeColors("Dark", [], light, dark)).toBe(dark);
  expect(resolveThemeColors("Missing", [ocean], light, dark)).toBe(light);
  expect(resolveThemeColors("Ocean", [{ file: "bad.json", text: "{" }], light, dark)).toBe(light);
  const resolved = resolveThemeColors("Ocean", [ocean], light, dark);
  expect(resolved.background).toBe("#001122");
  expect(resolved.primary).toBe(dark.primary);
  expect(resolved.git.added).toBe("#22aa88");
  expect(resolved.git.modified).toBe(dark.git.modified);
  expect(dark.git.added).toBe("#4cb782");
});

test("readThemeSources keeps file and text pairs", () => {
  expect(readThemeSources(JSON.stringify([
    { file: "ocean.json", text: "{\"outpost\":1}" },
    { file: 1, text: "nope" },
  ]))).toEqual([{ file: "ocean.json", text: "{\"outpost\":1}" }]);
  expect(readThemeSources("[]")).toEqual([]);
});

test("a theme sets terminal colors by name and the rest keep the base's", () => {
  const names = [
    "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
  ] as const;
  const terminal = { background: "", foreground: "", ...Object.fromEntries(names.map((name, index) => [name, `#0000${index.toString(16)}0`])) } as TerminalColors;
  const base = { ...dark, foreground: "#f7f8f8", terminal };
  const merged = mergeTheme(base, { background: "#001122", terminal: { red: "#ff5555", brightWhite: "#eeeeee", purple: "#123456" } });
  const palette = terminalPalette(merged);
  expect(palette.background).toBe("#001122");
  expect(palette.foreground).toBe("#f7f8f8");
  expect(palette.ansi.length).toBe(16);
  expect(palette.ansi[0]).toBe("#000000");
  expect(palette.ansi[1]).toBe("#ff5555");
  expect(palette.ansi[15]).toBe("#eeeeee");
  expect("purple" in merged.terminal).toBe(false);
  expect(terminalPalette(mergeTheme(base, { terminal: { background: "#111111" } })).background).toBe("#111111");

  const theme = (colors: unknown) => ({ outpost: 1, name: "Ocean", extends: "dark", colors });
  expect(validateTheme(theme({ terminal: { red: "#f55" } }), base)).toEqual([]);
  expect(validateTheme(theme({ terminal: ["#f55"] }), base)).toEqual(["colors.terminal must be an object"]);
  expect(validateTheme(theme({ terminal: { red: "reddish", blue: 4 } }), base)).toEqual([
    "colors.terminal.red must be a color such as #1b7f55",
    "colors.terminal.blue must be a string",
  ]);
});
