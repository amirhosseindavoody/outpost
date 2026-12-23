import { expect, test } from "nsh/test";
import { packageOpeners, chooseOpener, isPackageOpener, packageOpenerKind, TABLE_OPENER, BUILT_IN_OPENERS } from "./blocks/openers";
import {
  compileHighlighters,
  describeRequirements,
  flattenColorTokens,
  highlighterDecorations,
  isGitUrl,
  matchFileGlob,
  methodResultText,
  packageCommands,
  packageKeyBindings,
  packageLanguages,
  packageFormatterFor,
  packageKindsWithRole,
  packageOpenerKinds,
  packageSidebarKinds,
  parsePackageList,
  parsePackageSettings,
  resolveHighlighterColor,
  unmetRequirements,
  usablePackage,
} from "./packages";

const tokens = flattenColorTokens({
  primary: "#416fd2",
  foreground: "#282a30",
  subtle: "#6f737b",
  success: "#1b7f55",
  warning: "#8f5a12",
  info: "#1667c9",
  destructive: "#c0392f",
  git: { added: "#1b7f55" },
});

const reply = JSON.stringify({
  type: "packages",
  packages: [
    {
      id: "dev.notes", name: "Notes", version: "1.0.0", description: "", source: "user", path: "/p/dev.notes", enabled: true,
      installed_from: "https://example.com/notes.git",
      settings: [{ key: "token", title: "Token", type: "secret" }, { key: "loud", title: "Loud", type: "switch", default: true }],
      kinds: [
        { kind: "board", title: "Notes board", show: "view", run: ["./board"],
          methods: [{ name: "add", description: "Adds a note", palette: "Add a note", key: "mod+shift+n" }, { name: "clear" }],
          opens: { extensions: ["note"], globs: [], priority: 80 } },
        { kind: "recent", title: "Recent notes", show: "view", place: "sidebar", run: ["./recent"], roles: ["explorer"],
          methods: [{ name: "reveal" }, { name: "selection" }] },
        { kind: "watch", title: "Watcher", show: "none", autostart: true, subscribe: ["file.saved"], run: ["./watch"],
          languages: [{ id: "note", extensions: [".note"], filenames: [], mapsTo: "markdown" }],
          highlighters: [{ id: "todo", pattern: "TODO|FIXME", scope: "*.rs", color: "#ff8800" }, { id: "bad", pattern: "(", color: "keyword" }] },
        { kind: "clock", title: "Clock", show: "terminal", run: ["./clock"], opens: { extensions: ["clock"], globs: [], priority: 10 } },
      ],
    },
    { id: "off.tools", name: "Off", version: "1", description: "", source: "user", path: "/p/off", enabled: false,
      kinds: [{ kind: "x", title: "X", show: "view", run: ["x"], methods: [{ name: "go", palette: "Go", key: "mod+shift+n" }] }] },
    { id: "needy", name: "Needy", version: "1", description: "", source: "workspace", path: "/w/needy", enabled: true,
      requires: ["client:hologram", "program:git"], missing: ["program:git"], kinds: [] },
    { id: "broken", name: "", version: "", description: "", source: "user", path: "/p/broken", enabled: true, error: "outpost must be 2" },
  ],
});

test("parses the packages reply with kinds, settings and what they need", () => {
  const [notes, off, needy, broken] = parsePackageList(reply);
  expect(notes?.kinds.map((kind) => kind.kind)).toEqual(["board", "recent", "watch", "clock"]);
  expect(notes?.kinds[1]?.place).toBe("sidebar");
  expect(notes?.kinds[2]).toMatchObject({ show: "none", autostart: true, subscribe: ["file.saved"] });
  expect(notes?.installedFrom).toBe("https://example.com/notes.git");
  expect(notes?.settings.map((setting) => setting.kind)).toEqual(["secret", "switch"]);
  expect(usablePackage(notes!)).toBe(true);
  expect(usablePackage(off!)).toBe(false);
  expect(unmetRequirements(needy!)).toEqual(["program:git", "client:hologram"]);
  expect(describeRequirements(unmetRequirements(needy!))).toBe("git on the host and a window that supports hologram");
  expect(usablePackage(needy!)).toBe(false);
  expect(broken?.name).toBe("broken");
  expect(usablePackage(broken!)).toBe(false);
  expect(parsePackageList("not json")).toEqual([]);
  expect(parsePackageList(JSON.stringify({ type: "extensions", entries: [] }))).toEqual([]);
});

test("palette commands, keys, sidebar sections and openers come from usable kinds in trusted workspaces", () => {
  const entries = parsePackageList(reply);
  expect(packageCommands(entries, true)).toEqual([{
    id: "package-method:dev.notes/board:add",
    kind: "dev.notes/board",
    kindTitle: "Notes board",
    show: "view",
    sidebar: false,
    method: "add",
    label: "Notes: Add a note",
    detail: "Adds a note",
  }]);
  expect(packageCommands(entries, false)).toEqual([]);
  // The off package binds the same key, but it is off; outpost's own keys win.
  expect(packageKeyBindings(entries, true, new Set(), (key) => key).map((binding) => [binding.key, binding.command.method])).toEqual([["mod+shift+n", "add"]]);
  expect(packageKeyBindings(entries, true, new Set(["mod+shift+n"]), (key) => key)).toEqual([]);
  expect(packageSidebarKinds(entries, true)).toEqual([{ kind: "dev.notes/recent", title: "Recent notes", packageName: "Notes" }]);
  const openers = packageOpeners(packageOpenerKinds(entries, true));
  expect(openers.map((opener) => opener.id)).toEqual(["pkg:dev.notes/board", "pkg:dev.notes/clock"]);
  expect(isPackageOpener(openers[0]!.id)).toBe(true);
  expect(packageOpenerKind(openers[0]!.id)).toBe("dev.notes/board");
  const all = [...BUILT_IN_OPENERS, ...openers];
  expect(chooseOpener({ path: "a/todo.note", kind: "text" }, all)?.id).toBe("pkg:dev.notes/board");
  expect(chooseOpener({ path: "data/x.csv", kind: "text" }, all)?.id).toBe(TABLE_OPENER);
  expect(packageLanguages(entries)).toEqual([{ id: "note", extensions: [".note"], filenames: [], mapsTo: "markdown" }]);
  // Roles: listed ones, and viewer for a kind that opens files.
  expect(packageKindsWithRole(entries, true, "explorer")).toEqual([{ kind: "dev.notes/recent", title: "Recent notes" }]);
  expect(packageKindsWithRole(entries, true, "viewer").map((item) => item.kind)).toEqual(["dev.notes/board", "dev.notes/clock"]);
  expect(packageKindsWithRole(entries, false, "viewer")).toEqual([]);
});

test("finds the formatter for a file by its extension", () => {
  const formatter = (id: string, formats: string[]) => ({
    kind: id, title: id.toUpperCase(), show: "none", run: ["./fmt"], roles: ["formatter"], formats,
    methods: [{ name: "format" }],
  });
  const entries = parsePackageList(JSON.stringify({
    type: "packages",
    packages: [{ id: "dev.fmt", name: "Fmt", version: "1", source: "user", path: "/p", enabled: true, kinds: [formatter("zig", ["zig"]), formatter("any", ["zig", "ZON"])] }],
  }));
  expect(packageFormatterFor(entries, true, "src/main.zig")).toEqual({ kind: "dev.fmt/zig", title: "ZIG" });
  expect(packageFormatterFor(entries, true, "src/main.zig", "dev.fmt/any")).toEqual({ kind: "dev.fmt/any", title: "ANY" });
  expect(packageFormatterFor(entries, true, "build.zon")?.kind).toBe("dev.fmt/any");
  expect(packageFormatterFor(entries, true, "README.md")).toBe(null);
  expect(packageFormatterFor(entries, false, "src/main.zig")).toBe(null);
});

test("a method's text result opens in a buffer; anything else is a notice", () => {
  expect(methodResultText("hello")).toBe("hello");
  expect(methodResultText({ text: "report" })).toBe("report");
  expect(methodResultText({ count: 2 })).toBe(null);
  expect(methodResultText(null)).toBe(null);
});

test("compiles highlighters without throwing and resolves colors", () => {
  expect(resolveHighlighterColor("#FF8800", tokens)).toBe("#ff8800");
  expect(resolveHighlighterColor(" keyword ", tokens)).toBe("#416fd2");
  expect(resolveHighlighterColor("git.added", tokens)).toBe("#1b7f55");
  expect(resolveHighlighterColor("#abc", tokens)).toBe(null);
  const compiled = compileHighlighters(parsePackageList(reply), tokens);
  expect(compiled.map((item) => item.id)).toEqual(["todo", "bad"]);
  expect(compiled[1]?.error).toBeTruthy();
  const text = "TODO now\nFIXME later\n";
  expect(highlighterDecorations("src/main.rs", text, compiled)).toEqual([
    { range: { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } }, style: { color: "#ff8800", backgroundColor: "rgba(255, 136, 0, 0.28)" } },
    { range: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } }, style: { color: "#ff8800", backgroundColor: "rgba(255, 136, 0, 0.28)" } },
  ]);
  expect(highlighterDecorations("README.md", text, compiled)).toEqual([]);
});

test("matches file globs", () => {
  expect(matchFileGlob(undefined, "src/main.rs")).toBe(true);
  expect(matchFileGlob("*.rs", "src/main.rs")).toBe(true);
  expect(matchFileGlob("src/*.rs", "src/sub/main.rs")).toBe(false);
  expect(matchFileGlob("**/*.rs", "src/sub/main.rs")).toBe(true);
  expect(matchFileGlob("*.{rs,ts}", "lib/app.ts")).toBe(true);
  expect(matchFileGlob("file?.txt", "file12.txt")).toBe(false);
  expect(matchFileGlob("", "src/main.rs")).toBe(false);
});

test("reads package settings and checks Git URLs", () => {
  expect(parsePackageSettings(JSON.stringify({ type: "package_settings", id: "dev.notes", values: { loud: true, n: 3 }, secrets_set: ["token"] })))
    .toEqual({ id: "dev.notes", values: { loud: true }, secretsSet: ["token"] });
  expect(parsePackageSettings("nope")).toBe(null);
  expect(isGitUrl("https://github.com/you/tool.git")).toBe(true);
  expect(isGitUrl("git@github.com:you/tool.git")).toBe(true);
  expect(isGitUrl("file:///tmp/x")).toBe(false);
  expect(isGitUrl("-u x")).toBe(false);
});
