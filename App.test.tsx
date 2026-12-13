import { expect, open, test } from "nsh/test";
import { parseTerminalLocation, terminalLocationAt } from "./src/TerminalPane";

const root = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];

function modules() {
  const snapshot = (path: string, text: string) => JSON.stringify({ path, text, revision: 0, dirty: false, conflict: false, exists: true });
  const getBuffer = (path: string) => {
    if (path === "src/main.rs") return snapshot(path, "fn main() {}");
    if (path === "README.md") return snapshot(path, "# Outpost");
    throw new Error("binary files cannot be viewed");
  };
  return {
    "outpost-native": {
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root }),
      "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [
        { name: "main.rs", kind: "file" },
        { name: "binary", kind: "file" },
      ] : root),
      "WorkspaceHost.bufferOpen": getBuffer,
      "WorkspaceHost.bufferRefresh": getBuffer,
      "WorkspaceHost.lspRequest": (_path: string, _language: string, revision: number) => JSON.stringify({ revision, servers: [] }),
    },
  };
}

test("browses folders and opens a daemon file", async () => {
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  expect(app.texts()).toContain("dev@lab");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-main.rs");
  await app.press("id:entry-main.rs");
  await app.waitFor("id:file-view");
  expect(app.texts()).toContain("src/main.rs");
  expect(app.texts()).toContain("Saved");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:parent-folder");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  expect(app.value("id:file-view")).toBe("# Outpost");
});

test("keeps the previous file open if another file cannot be read", async () => {
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-main.rs");
  await app.press("id:entry-main.rs");
  await app.waitFor("id:file-view");
  await app.press("id:entry-binary");
  await app.waitFor("id:workspace-error");
  expect(app.texts()).toContain("binary files cannot be viewed");
  expect(app.value("id:file-view")).toBe("fn main() {}");
});

test("keeps PTYs in tabs and follows the selected shell directory", async () => {
  const stubs = modules();
  let nextId = 0;
  const closed: number[] = [];
  const dimensions = new Map<number, [number, number]>();
  const terminalModules = {
    ...stubs["outpost-native"],
    "WorkspaceHost.terminalSpawn": () => JSON.stringify({ id: ++nextId, shell: "/bin/bash" }),
    "WorkspaceHost.terminalExchange": (id: number, _input: string, rows: number, cols: number) => {
      if (rows && cols) dimensions.set(id, [rows, cols]);
      const cwd = "/home/dev/project" + (id === 1 ? "/src" : "");
      return JSON.stringify({ cwd, text: "", dropped: 0, eof: false });
    },
    "WorkspaceHost.terminalClose": (id: number) => { closed.push(id); },
  };
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: { "outpost-native": terminalModules } });
  await app.waitFor("id:entry-src");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.waitFor("id:entry-main.rs");
  await app.press("id:entry-main.rs");
  await app.waitFor("id:file-view");
  expect(app.texts()).toContain("src");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-2");
  await app.waitFor("id:entry-README.md");
  await app.waitUntil(() => dimensions.has(2));
  const initial = dimensions.get(2);
  await app.setViewport(900, 600);
  await app.waitUntil(() => dimensions.get(2) !== initial);
  await app.press("id:terminal-tab-1");
  await app.waitFor("id:entry-main.rs");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:close-terminal-1");
  await app.waitFor("id:entry-README.md");
  expect(closed).toEqual([1]);
});

test("recognizes a path and its one-based location at the clicked column", () => {
  const log = 'error: "some folder/main.rs":28:9: details';
  expect(terminalLocationAt(log, 16)).toEqual({ path: "some folder/main.rs", line: 28, column: 9 });
  expect(parseTerminalLocation("[./src/lib.rs:2:7]")).toEqual({ path: "./src/lib.rs", line: 2, column: 7 });
  expect(parseTerminalLocation("https://example.org/file:1")).toBe(undefined);
});

test("asks before replacing a running SSH daemon", async () => {
  const attempts: boolean[] = [];
  const stubs = modules();
  const upgraded = stubs["outpost-native"]["WorkspaceHost.open"];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": (approved: boolean) => {
          attempts.push(approved);
          return approved ? upgraded() : JSON.stringify({ upgrade: { host: "dev@lab", pid: 123, version: "outpostd 0.1.0" } });
        },
      },
    },
  });
  await app.waitFor("id:remote-upgrade");
  expect(attempts).toEqual([false]);
  await app.press("id:cancel-remote-upgrade");
  await app.waitFor("id:retry-connection");
  expect(attempts).toEqual([false]);
  await app.press("id:retry-connection");
  await app.waitFor("id:remote-upgrade");
  await app.press("id:confirm-remote-upgrade");
  await app.waitFor("id:entry-README.md");
  expect(attempts).toEqual([false, false, true]);
});

test("checkpoints editor input, saves it, and reloads a clean external change", async () => {
  const stubs = modules();
  type Buffer = { path: string; text: string; revision: number; dirty: boolean; conflict: boolean; exists: boolean };
  let buffer: Buffer = { path: "README.md", text: "# Outpost", revision: 0, dirty: false, conflict: false, exists: true };
  let disk = buffer.text;
  const edits: number[] = [];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": () => JSON.stringify(buffer),
        "WorkspaceHost.bufferEdit": (_path: string, revision: number, text: string) => {
          edits.push(revision);
          buffer = { ...buffer, text, revision: revision + 1, dirty: text !== disk };
          return JSON.stringify(buffer);
        },
        "WorkspaceHost.bufferSave": (_path: string, revision: number) => {
          if (revision !== buffer.revision) throw new Error("wrong revision");
          disk = buffer.text;
          buffer = { ...buffer, dirty: false };
          return JSON.stringify(buffer);
        },
        "WorkspaceHost.bufferRefresh": (_path: string, action: string) => {
          if (action === "reload" || (!buffer.dirty && disk !== buffer.text)) buffer = { ...buffer, text: disk, revision: buffer.revision + 1, conflict: false, dirty: false };
          return JSON.stringify(buffer);
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.type("id:file-view", " updated");
  await app.waitFor("text:Unsaved");
  await app.waitUntil(() => edits.length > 0);
  expect(edits[0]).toBe(0);
  await app.press("id:save-file");
  await app.waitFor("text:Saved");
  expect(disk).toBe(" updated# Outpost");
  disk = "Replaced by an external editor";
  await app.waitUntil(() => app.value("id:file-view") === disk);
  await app.type("id:file-view", "draft ");
  await app.waitUntil(() => buffer.dirty);
  disk = "Another external change";
  buffer = { ...buffer, conflict: true };
  await app.waitFor("id:file-conflict");
  expect(app.value("id:file-view")).toContain("draft ");
  await app.press("id:reload-file");
  await app.waitUntil(() => app.value("id:file-view") === disk);
});

test("shows language diagnostics, filters them, and applies formatting", async () => {
  const stubs = modules();
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } };
  let newText = "";
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.lspRequest": (_path: string, _language: string, revision: number, feature: string) => JSON.stringify({
          revision, servers: [{ name: "fixture", error: null, result: feature === "formatting" ? [{ range, newText: "# Formatted" }] : [
            { range, severity: 1, message: "Error from fixture" }, { range, severity: 2, message: "Warning from fixture" },
          ] }],
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          newText = text;
          return JSON.stringify({ path, revision: revision + 1, text, dirty: true, conflict: false, exists: true });
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.press("id:lsp-problems");
  await app.waitFor("text:1:1 Warning from fixture · fixture");
  await app.press("id:filter-problems");
  expect(app.texts()).toContain("1:1 Error from fixture · fixture");
  expect(app.texts()).not.toContain("1:1 Warning from fixture · fixture");
  await app.press("id:lsp-format");
  await app.waitUntil(() => newText === "# Formatted");
  expect(app.value("id:file-view")).toBe("# Formatted");
});

test("opens a fuzzy path and runs a project search from the command palette", async () => {
  const stubs = modules();
  const queries: string[] = [];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.quickOpen": (query: string) => {
          queries.push(query);
          return JSON.stringify({ paths: query === "src/main.rs" ? ["src/main.rs"] : [], truncated: false });
        },
        "WorkspaceHost.workspaceSearch": (query: string) => JSON.stringify({
          matches: query === "Outpost" ? [{ path: "README.md", line: 1, column: 3, snippet: "# Outpost" }] : [], truncated: false,
        }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.keyboard.press("mod+p");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "src/main.rs:5:2");
  await app.waitFor("id:palette-src/main.rs");
  expect(queries).toContain("src/main.rs");
  await app.submit("id:palette-query");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:open-command-palette");
  await app.press("id:palette-search");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Outpost");
  await app.waitFor("text:README.md:1:3");
  await app.submit("id:palette-query");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
});

test("hides .git, filters explorer live, and renders file type glyphs", async () => {
  const stubs = modules();
  const rootEntries = [
    { name: ".git", kind: "directory" },
    { name: "src", kind: "directory" },
    { name: "Cargo.toml", kind: "file" },
    { name: "README.md", kind: "file" },
    { name: "app.tsx", kind: "file" },
    { name: "unknown.xyz", kind: "file" },
  ];
  const srcEntries = [
    { name: ".git", kind: "directory" },
    { name: "main.rs", kind: "file" },
    { name: "lib.rs", kind: "file" },
  ];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: null, entries: rootEntries }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? srcEntries : rootEntries),
      },
    },
  });
  await app.waitFor("id:entry-src");
  expect(app.shows("id:entry-.git")).toBe(false);
  expect(app.shows("id:entry-src >> text:▸")).toBe(true);
  expect(app.shows("id:entry-Cargo.toml >> text:::")).toBe(true);
  expect(app.shows("id:entry-README.md >> text:md")).toBe(true);
  expect(app.shows("id:entry-app.tsx >> text:ts")).toBe(true);
  expect(app.shows("id:entry-unknown.xyz >> text:·")).toBe(true);
  expect(app.spanStyle("id:entry-glyph-Cargo.toml >> text:::").color).not.toBe(app.spanStyle("id:entry-glyph-README.md >> text:md").color);

  await app.type("id:explorer-filter", "read");
  expect(app.shows("id:entry-README.md")).toBe(true);
  expect(app.shows("id:entry-Cargo.toml")).toBe(false);
  expect(app.shows("id:entry-src")).toBe(false);

  await app.press("id:refresh-explorer");
  await app.waitFor("id:entry-README.md");
  expect(app.value("id:explorer-filter")).toBe("read");
  expect(app.shows("id:entry-Cargo.toml")).toBe(false);

  await app.type("id:explorer-filter", "zzz");
  await app.waitFor("text:No matching files or folders");

  await app.press("id:clear-explorer-filter");
  await app.waitFor("id:entry-src");

  await app.type("id:explorer-filter", "SR");
  expect(app.shows("id:entry-src")).toBe(true);
  await app.press("id:entry-src");
  await app.waitFor("id:entry-main.rs");
  expect(app.shows("id:entry-.git")).toBe(false);
  expect(app.value("id:explorer-filter")).toBe("");
  expect(app.shows("id:entry-main.rs >> text:rs")).toBe(true);
  expect(app.shows("id:entry-lib.rs")).toBe(true);
});
