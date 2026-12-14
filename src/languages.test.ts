import { expect, test } from "nsh/test";
import { resolveEffectiveSettings } from "./settings";
import {
  editorLanguageHint,
  languageChoices,
  languageIdForHint,
  languageLabelFor,
  resolveLanguage,
  type ExtensionLanguage,
} from "./languages";

const wgsl: ExtensionLanguage = {
  id: "wgsl",
  extensions: [".wgsl"],
  filenames: [],
  mapsTo: "rust",
};

test("resolveLanguage prefers associations, then extensions, then the file name", () => {
  expect(resolveLanguage("main.rs", {}, [])).toBe("main.rs");
  expect(resolveLanguage("/workspace/src/main.rs", {}, [])).toBe("main.rs");
  expect(resolveLanguage("lib.py", { "*.py": "rust" }, [])).toBe("x.rs");
  expect(resolveLanguage("note.foo", { "*.foo": "python" }, [wgsl])).toBe("x.py");
  expect(resolveLanguage("shader.wgsl", {}, [wgsl])).toBe("x.rs");
  expect(resolveLanguage("shader.wgsl", { "*.wgsl": "python" }, [wgsl])).toBe("x.py");
  expect(resolveLanguage("Makefile", { "Makefile": "shellscript", "*.Makefile": "python" }, [])).toBe("x.sh");
  expect(resolveLanguage("app.spec.ts", { "*.ts": "javascript", "*.spec.ts": "typescript" }, [])).toBe("x.ts");
  expect(languageIdForHint("x.rs")).toBe("rust");
  expect(languageIdForHint("main.rs")).toBe("rust");
  expect(languageLabelFor("x.py")).toBe("Python");
  expect(languageLabelFor("main.rs")).toBe("Rust");
  expect(languageLabelFor("README")).toBe("Plain Text");
});

test("extension filenames and mapsTo feed the editor hint", () => {
  const docker: ExtensionLanguage = {
    id: "docker",
    extensions: [],
    filenames: ["Dockerfile"],
    mapsTo: "shellscript",
  };
  const plain: ExtensionLanguage = { id: "starlark", extensions: [".bzl"], filenames: [] };
  expect(resolveLanguage("Dockerfile", {}, [docker, wgsl])).toBe("x.sh");
  expect(resolveLanguage("defs.bzl", { "*.bzl": "starlark" }, [plain])).toBe("x.starlark");
  expect(languageLabelFor(resolveLanguage("defs.bzl", {}, [plain]))).toBe("STARLARK");
  expect(editorLanguageHint("/repo/Dockerfile", {
    associations: {},
    extensionLanguages: [docker],
    overrides: { "/repo/Dockerfile": "python" },
  })).toBe("x.py");
  expect(languageChoices([plain, wgsl]).some((choice) => choice.id === "starlark" && choice.detail === "Extension")).toBe(true);
  expect(languageChoices([wgsl]).filter((choice) => choice.id === "rust").length).toBe(1);
});

test("files.associations merge workspace over client", () => {
  const settings = resolveEffectiveSettings(
    JSON.stringify({ files: { associations: { "*.foo": "python", "Makefile": "shellscript" } } }),
    JSON.stringify({ "files.associations": { "*.foo": "rust" } }),
  );
  expect(settings.fileAssociations).toEqual({ "*.foo": "rust", "Makefile": "shellscript" });
  expect(resolveLanguage("a.foo", settings.fileAssociations, [])).toBe("x.rs");
  expect(resolveLanguage("Makefile", settings.fileAssociations, [])).toBe("x.sh");
});
