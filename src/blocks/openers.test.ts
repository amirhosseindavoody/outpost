import { expect, test } from "nsh/test";
import {
  ANSI_OPENER,
  BUILT_IN_OPENERS,
  EDITOR_OPENER,
  extensionsOf,
  guessKind,
  LARGE_FILE_BYTES,
  LARGE_OPENER,
  MARKDOWN_OPENER,
  chooseOpener,
  overrideFor,
  parseOpenerOverrides,
  rankOpeners,
  resourceFromOpenError,
  HEX_OPENER,
  IMAGE_OPENER,
  isViewerPath,
  TABLE_OPENER,
  viewerPath,
  viewerTarget,
  type Opener,
} from "./openers";

test("lists every extension of a name, longest first", () => {
  expect(extensionsOf("logs/project.tar.gz")).toEqual(["tar.gz", "gz"]);
  expect(extensionsOf("Makefile")).toEqual([]);
  expect(extensionsOf(".gitignore")).toEqual([]);
  expect(extensionsOf(".env.local")).toEqual(["local"]);
});

test("guesses a kind from the name", () => {
  expect(guessKind("dunes.jpg")).toBe("image");
  expect(guessKind("photos.zip")).toBe("archive");
  expect(guessKind("firmware.bin")).toBe("binary");
  expect(guessKind("src/main.rs")).toBe("unknown");
});

test("opens text in the editor and a large file in the large view", () => {
  expect(chooseOpener({ path: "src/main.rs" })?.id).toBe(EDITOR_OPENER);
  expect(chooseOpener({ path: "README.md" })?.id).toBe(EDITOR_OPENER);
  expect(chooseOpener({ path: "huge.log", size: LARGE_FILE_BYTES + 1 })?.id).toBe(LARGE_OPENER);
  expect(chooseOpener({ path: "small.log", size: 10 })?.id).toBe(EDITOR_OPENER);
  expect(chooseOpener({ path: "dunes.png" })?.id).toBe(IMAGE_OPENER);
  expect(chooseOpener({ path: "notes.txt", kind: "image" })?.id).toBe(IMAGE_OPENER);
  expect(chooseOpener({ path: "firmware.bin", kind: "binary" })?.id).toBe(HEX_OPENER);
  expect(chooseOpener({ path: "cities.csv", kind: "text", size: 7_500_000 })?.id).toBe(TABLE_OPENER);
  expect(chooseOpener({ path: "untitled:1" })?.id).toBe(EDITOR_OPENER);
});

test("lists Markdown preview after the editor for a Markdown file", () => {
  expect(rankOpeners({ path: "docs/guide.md" }).map((opener) => opener.id)).toEqual([EDITOR_OPENER, MARKDOWN_OPENER, HEX_OPENER]);
  expect(rankOpeners({ path: "notes.txt" }).map((opener) => opener.id)).toEqual([EDITOR_OPENER, HEX_OPENER]);
  expect(rankOpeners({ path: "cities.csv" }).map((opener) => opener.id)).toEqual([TABLE_OPENER, EDITOR_OPENER, HEX_OPENER]);
});

test("a setting picks the opener, the client's over the workspace's", () => {
  const overrides = parseOpenerOverrides({ openers: { "*.md": MARKDOWN_OPENER } }, { openers: { "*.md": EDITOR_OPENER, "*.txt": "x" } });
  expect(overrides).toEqual({ "*.md": MARKDOWN_OPENER, "*.txt": "x" });
  expect(chooseOpener({ path: "README.md" }, BUILT_IN_OPENERS, overrides)?.id).toBe(MARKDOWN_OPENER);
  expect(overrideFor("docs/a.md", { "*.md": "a", "docs/*.md": "b" })).toBe("b");
  expect(overrideFor("README.md", { "readme.md": "exact", "*.md": "glob" })).toBe("exact");
});

test("ranks by priority and keeps registration order on ties", () => {
  const openers: Opener[] = [
    { id: "a", label: "A", priority: 1, match: { extensions: ["csv"] } },
    { id: "b", label: "B", priority: 5, match: { globs: ["*.csv"] } },
    { id: "c", label: "C", priority: 1, match: { extensions: ["csv"], kinds: ["text"] } },
  ];
  expect(rankOpeners({ path: "cities.csv", kind: "text" }, openers).map((o) => o.id)).toEqual(["b", "a", "c"]);
  expect(rankOpeners({ path: "cities.csv", kind: "binary" }, openers).map((o) => o.id)).toEqual(["b", "a"]);
});

test("reads what a failed buffer open says about the file", () => {
  expect(resourceFromOpenError("big.log", "buffer is larger than 1 MiB")?.size).toBeGreaterThan(LARGE_FILE_BYTES);
  expect(resourceFromOpenError("big.log", "file is larger than 1 MiB")?.kind).toBe("text");
  expect(resourceFromOpenError("a.bin", "binary files cannot be viewed")?.kind).toBe("binary");
  expect(resourceFromOpenError("a.rs", "permission denied")).toBeNull();
});

test("names viewer tabs by the file they show", () => {
  expect(viewerPath("data/cities.csv")).toBe("view:data/cities.csv");
  expect(isViewerPath("view:data/cities.csv")).toBe(true);
  expect(viewerTarget("view:data/cities.csv")).toBe("data/cities.csv");
  expect(viewerTarget("src/main.rs")).toBe("src/main.rs");
});

test("text with escape codes opens in colored output, plain text in the editor", () => {
  expect(chooseOpener({ path: "build.log", kind: "text", size: 2048, escapes: true })?.id).toBe(ANSI_OPENER);
  expect(chooseOpener({ path: "build.log", kind: "text", size: 2048 })?.id).toBe(EDITOR_OPENER);
  expect(rankOpeners({ path: "build.log", kind: "text", size: 2048, escapes: true }).map((opener) => opener.id)).toContain(EDITOR_OPENER);
});
