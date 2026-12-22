import { expect, test } from "nsh/test";
import {
  compileHighlighters,
  extensionBufferText,
  extensionCommandShellLine,
  extensionCommandUsesTerminal,
  describeRequirements,
  extensionKeyBindings,
  extensionPaletteCommands,
  extensionSidebarSections,
  flattenColorTokens,
  highlighterDecorations,
  isGitUrl,
  matchFileGlob,
  parseExtensionList,
  parseExtensionRun,
  parseExtensionSettings,
  parseSidebarLines,
  unmetRequirements,
  usableExtension,
  presentExtensionResult,
  resolveHighlighterColor,
  type ExtensionEntry,
} from "./extensions";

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

function entry(patch: Partial<ExtensionEntry> & Pick<ExtensionEntry, "id" | "name" | "enabled">): ExtensionEntry {
  return {
    version: "1.0.0",
    description: "",
    source: "user",
    trustedRequired: false,
    contributes: { commands: [], highlighters: [], sidebar: [], languages: [], blocks: [], openers: [], settings: [], keybindings: [], events: [] },
    ...patch,
  };
}

test("maps enabled extension commands to palette labels", () => {
  const commands = extensionPaletteCommands([
    entry({
      id: "user.tools",
      name: "User Tools",
      enabled: true,
      contributes: {
        commands: [
          { id: "echo", title: "Echo", run: ["/bin/echo", "hi"], output: "buffer" },
          { id: "quiet", title: "Quiet", run: ["/bin/true"], output: "none" },
        ],
        highlighters: [],
        sidebar: [],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
    entry({
      id: "off.tools",
      name: "Off",
      enabled: false,
      contributes: {
        commands: [{ id: "nope", title: "Nope", run: ["/bin/true"], output: "none" }],
        highlighters: [],
        sidebar: [],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
    entry({
      id: "ws.tools",
      name: "Workspace Tools",
      source: "workspace",
      enabled: true,
      trustedRequired: true,
      error: "workspace is not trusted",
      contributes: {
        commands: [{ id: "echo", title: "Echo", run: ["/bin/echo"], output: "terminal" }],
        highlighters: [],
        sidebar: [],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
  ], true);
  expect(commands.map((command) => command.label)).toEqual(["User Tools: Echo", "User Tools: Quiet"]);
  expect(commands[0]).toMatchObject({
    extensionId: "user.tools",
    commandId: "echo",
    output: "buffer",
    disabled: false,
    detail: "Extension",
  });
  expect(extensionPaletteCommands([
    entry({
      id: "ws.tools",
      name: "Workspace Tools",
      source: "workspace",
      enabled: true,
      trustedRequired: true,
      contributes: {
        commands: [{ id: "echo", title: "Echo", run: ["/bin/echo", "hi"], output: "terminal" }],
        highlighters: [],
        sidebar: [{ id: "items", title: "Items", run: ["/bin/echo"] }],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
  ], false)[0]).toMatchObject({
    label: "Workspace Tools: Echo",
    disabled: true,
    detail: "Trust the workspace to run this extension",
  });
});

test("parses extension list and run payloads", () => {
  const entries = parseExtensionList(JSON.stringify({
    type: "extensions",
    entries: [{
      id: "user.tools",
      name: "User Tools",
      version: "1.2.0",
      description: "tools",
      source: "user",
      enabled: true,
      trusted_required: false,
      contributes: {
        commands: [{ id: "echo", title: "Echo", run: ["/bin/echo", "hi"], cwd: "workspace", output: "buffer" }],
        highlighters: [{ id: "todo", pattern: "TODO", scope: "*.rs", color: "keyword" }],
        sidebar: [{ id: "items", title: "Items", run: ["/bin/echo"], refresh: true }],
        languages: [{ id: "wgsl", extensions: [".wgsl"], filenames: ["shader.wgsl"], mapsTo: "rust" }],
      },
    }, { id: "", name: "Nope", version: "1", source: "user", enabled: true }],
  }));
  expect(entries).toEqual([{
    id: "user.tools",
    name: "User Tools",
    version: "1.2.0",
    description: "tools",
    source: "user",
    enabled: true,
    trustedRequired: false,
    contributes: {
      commands: [{ id: "echo", title: "Echo", run: ["/bin/echo", "hi"], cwd: "workspace", output: "buffer" }],
      highlighters: [{ id: "todo", pattern: "TODO", scope: "*.rs", color: "keyword" }],
      sidebar: [{ id: "items", title: "Items", run: ["/bin/echo"], refresh: true }],
      languages: [{ id: "wgsl", extensions: [".wgsl"], filenames: ["shader.wgsl"], mapsTo: "rust" }],
      blocks: [],
      openers: [],
      settings: [],
      keybindings: [],
      events: [],
    },
  }]);
  expect(parseExtensionList("")).toEqual([]);
  expect(parseExtensionList("{")).toEqual([]);
  expect(parseExtensionRun(JSON.stringify({ type: "extension_run", exit_code: 2, stdout: "out", stderr: "err" }))).toEqual({
    exitCode: 2,
    stdout: "out",
    stderr: "err",
  });
});

test("parses sidebar JSON lines and counts the lines it skips", () => {
  const parsed = parseSidebarLines([
    JSON.stringify({ label: " Main ", detail: "fn", path: "src/main.rs", line: 12 }),
    "not json",
    JSON.stringify({ label: "" }),
    JSON.stringify({ detail: "missing label" }),
    JSON.stringify({ label: "Bad line", line: 0 }),
    "",
    JSON.stringify({ label: "Note" }),
    JSON.stringify({ label: "File", path: "README.md" }),
  ].join("\n"));
  expect(parsed.skipped).toBe(4);
  expect(parsed.items).toEqual([
    { label: "Main", detail: "fn", path: "src/main.rs", line: 12 },
    { label: "Note" },
    { label: "File", path: "README.md" },
  ]);
  expect(extensionSidebarSections(parseExtensionList(JSON.stringify({
    type: "extensions",
    entries: [{
      id: "user.tools",
      name: "User Tools",
      version: "1",
      description: "",
      source: "user",
      enabled: true,
      trusted_required: false,
      contributes: { sidebar: [{ id: "items", title: "Items", run: ["/bin/echo"] }] },
    }],
  })), true)).toEqual([{
    key: "user.tools:items",
    extensionId: "user.tools",
    sidebarId: "items",
    title: "Items",
  }]);
});

test("compiles highlighter patterns without throwing and resolves colors", () => {
  expect(resolveHighlighterColor("#FF8800", tokens)).toBe("#ff8800");
  expect(resolveHighlighterColor(" keyword ", tokens)).toBe("#416fd2");
  expect(resolveHighlighterColor("git.added", tokens)).toBe("#1b7f55");
  expect(resolveHighlighterColor("#abc", tokens)).toBe(null);
  expect(resolveHighlighterColor("nope", tokens)).toBe(null);

  const compiled = compileHighlighters([
    entry({
      id: "user.tools",
      name: "User Tools",
      enabled: true,
      contributes: {
        commands: [],
        highlighters: [
          { id: "todo", pattern: "TODO|FIXME", scope: "*.rs", color: "#ff8800" },
          { id: "bad", pattern: "(", color: "keyword" },
          { id: "hue", pattern: "OK", color: "nope" },
        ],
        sidebar: [],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
    entry({
      id: "off.tools",
      name: "Off",
      enabled: false,
      contributes: {
        commands: [],
        highlighters: [{ id: "skip", pattern: "(", color: "#ff0000" }],
        sidebar: [],
        languages: [],
        blocks: [],
        openers: [],
      },
    }),
  ], tokens);
  expect(compiled.map((item) => item.id)).toEqual(["todo", "bad", "hue"]);
  expect(compiled[0]?.regex?.source).toBe("TODO|FIXME");
  expect(compiled[0]?.color).toBe("#ff8800");
  expect(compiled[1]?.regex).toBeUndefined();
  expect(compiled[1]?.error).toBeTruthy();
  expect(compiled[2]?.error).toContain("invalid color");

  const text = "TODO now\nFIXME later\n";
  expect(highlighterDecorations("src/main.rs", text, compiled)).toEqual([
    {
      range: { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } },
      style: { color: "#ff8800", backgroundColor: "rgba(255, 136, 0, 0.28)" },
    },
    {
      range: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
      style: { color: "#ff8800", backgroundColor: "rgba(255, 136, 0, 0.28)" },
    },
  ]);
  expect(highlighterDecorations("README.md", text, compiled)).toEqual([]);
  expect(highlighterDecorations("src/main.rs", "((", compiled.filter((item) => item.error))).toEqual([]);
});

test("matches highlighter file globs", () => {
  expect(matchFileGlob(undefined, "src/main.rs")).toBe(true);
  expect(matchFileGlob("*.rs", "src/main.rs")).toBe(true);
  expect(matchFileGlob("*.rs", "main.rs")).toBe(true);
  expect(matchFileGlob("*.rs", "src/main.ts")).toBe(false);
  expect(matchFileGlob("src/*.rs", "src/main.rs")).toBe(true);
  expect(matchFileGlob("src/*.rs", "src/sub/main.rs")).toBe(false);
  expect(matchFileGlob("**/*.rs", "src/sub/main.rs")).toBe(true);
  expect(matchFileGlob("src/**/*.rs", "src/a.rs")).toBe(true);
  expect(matchFileGlob("*.{rs,ts}", "lib/app.ts")).toBe(true);
  expect(matchFileGlob("*.{rs,ts}", "lib/app.js")).toBe(false);
  expect(matchFileGlob("file?.txt", "file1.txt")).toBe(true);
  expect(matchFileGlob("file?.txt", "file12.txt")).toBe(false);
  expect(matchFileGlob("", "src/main.rs")).toBe(false);
});

test("presents command output as a buffer, a status, or a terminal line", () => {
  expect(extensionCommandUsesTerminal("terminal", true)).toBe(true);
  expect(extensionCommandUsesTerminal("terminal", false)).toBe(false);
  expect(extensionCommandUsesTerminal("buffer", true)).toBe(false);
  expect(extensionCommandShellLine(["/bin/echo", "a'b"])).toBe("'/bin/echo' 'a'\\''b'\r");
  expect(presentExtensionResult({
    label: "User Tools: Echo",
    output: "buffer",
    exitCode: 0,
    stdout: "hi\n",
    stderr: "",
  })).toEqual({ kind: "buffer", title: "User Tools: Echo", text: "hi\n" });
  expect(presentExtensionResult({
    label: "User Tools: Echo",
    output: "terminal",
    exitCode: 1,
    stdout: "partial",
    stderr: "boom\n",
  })).toEqual({
    kind: "buffer",
    title: "User Tools: Echo",
    text: "partial\nboom\n",
    status: "boom",
  });
  expect(extensionBufferText("partial", "boom\n", 1)).toBe("partial\nboom\n");
  expect(presentExtensionResult({
    label: "User Tools: Quiet",
    output: "none",
    exitCode: 0,
    stdout: "ignored",
    stderr: "",
  })).toEqual({ kind: "status", message: "User Tools: Quiet finished" });
  expect(presentExtensionResult({
    label: "User Tools: Quiet",
    output: "none",
    exitCode: 3,
    stdout: "",
    stderr: "  no such file  ",
  })).toEqual({ kind: "status", message: "no such file" });
  expect(presentExtensionResult({
    label: "User Tools: Quiet",
    output: "none",
    exitCode: 3,
    stdout: "",
    stderr: " \n",
  })).toEqual({ kind: "status", message: "User Tools: Quiet failed (3)" });
});

test("reads extension settings and installed URLs, and checks Git URLs", () => {
  const [entry] = parseExtensionList(JSON.stringify({ type: "extensions", entries: [{
    id: "me.hello", name: "Hello", version: "1", description: "", source: "user", enabled: true, trusted_required: false,
    installed_from: "https://github.com/me/hello.git",
    contributes: { settings: [
      { key: "greeting", title: "Greeting", type: "text", default: "hi" },
      { key: "token", title: "Token", type: "secret" },
      { key: "n", title: "N", type: "number" },
    ] },
  }] }));
  expect(entry!.installedFrom).toBe("https://github.com/me/hello.git");
  expect(entry!.contributes.settings!.map((setting) => setting.key)).toEqual(["greeting", "token"]);
  expect(parseExtensionSettings(JSON.stringify({ type: "extension_settings", id: "me.hello", values: { greeting: "yo", x: 3 }, secrets_set: ["token"] })))
    .toEqual({ id: "me.hello", values: { greeting: "yo" }, secretsSet: ["token"] });
  expect(parseExtensionSettings("nope")).toBe(null);
  expect(isGitUrl("https://github.com/me/hello.git")).toBe(true);
  expect(isGitUrl("git@github.com:me/hello.git")).toBe(true);
  expect(isGitUrl("/tmp/hello")).toBe(false);
  expect(isGitUrl("--upload-pack=x")).toBe(false);
  expect(isGitUrl("https://github.com/me/my hello")).toBe(false);
});


test("extension keys run their commands, and never take a key outpost or the user binds", () => {
  const entries = parseExtensionList(JSON.stringify({ type: "extensions", entries: [
    { id: "a", name: "A", version: "1", description: "", source: "user", enabled: true, trusted_required: false,
      contributes: { commands: [{ id: "go", title: "Go", run: ["true"], output: "none" }],
        keybindings: [{ key: "mod+shift+g", command: "go" }, { key: "mod+p", command: "go" }, { key: "f6", command: "nope" }] } },
    { id: "b", name: "B", version: "1", description: "", source: "workspace", enabled: true, trusted_required: true,
      contributes: { commands: [{ id: "go", title: "Go", run: ["true"], output: "none" }], keybindings: [{ key: "f7", command: "go" }] } },
  ] }));
  const keys = extensionKeyBindings(entries, false, new Set(["mod+p"]), (key) => key.toLowerCase());
  expect(keys.map((binding) => `${binding.key}:${binding.command.id}`)).toEqual(["mod+shift+g:extension:a:go"]);
  expect(extensionKeyBindings(entries, true, new Set(), (key) => key).map((binding) => binding.key)).toEqual(["mod+shift+g", "mod+p", "f7"]);
});

test("an extension that needs what the host or the window lacks is greyed out and not used", () => {
  const [ok, needy] = parseExtensionList(JSON.stringify({ type: "extensions", entries: [
    { id: "ok", name: "Ok", version: "1", description: "", source: "user", enabled: true, trusted_required: false,
      requires: ["client:tui", "program:git"], contributes: { commands: [{ id: "go", title: "Go", run: ["true"], output: "none" }] } },
    { id: "needy", name: "Needy", version: "1", description: "", source: "user", enabled: true, trusted_required: false,
      requires: ["program:jq", "client:webview"], missing: ["program:jq"],
      contributes: { commands: [{ id: "go", title: "Go", run: ["true"], output: "none" }] } },
  ] }));
  expect(unmetRequirements(ok!)).toEqual([]);
  expect(unmetRequirements(needy!)).toEqual(["program:jq", "client:webview"]);
  expect(usableExtension(needy!)).toBe(false);
  expect(extensionPaletteCommands([ok!, needy!], true).map((command) => command.extensionId)).toEqual(["ok"]);
  expect(describeRequirements(["program:jq", "client:webview"])).toBe("jq on the host and a window that supports webview");
});
