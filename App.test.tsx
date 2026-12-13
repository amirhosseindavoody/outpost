import { expect, open, test } from "nsh/test";
import { parseTerminalLocation, terminalLocationAt } from "./src/TerminalPane";

const root = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];

function modules() {
  return {
    "outpost-native": {
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root }),
      "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [
        { name: "main.rs", kind: "file" },
        { name: "binary", kind: "file" },
      ] : root),
      "WorkspaceHost.read": (path: string) => {
        if (path === "src/main.rs") return "fn main() {}";
        if (path === "README.md") return "# Outpost";
        throw new Error("binary files cannot be viewed");
      },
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
  expect(app.texts()).toContain("Read only");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:parent-folder");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("text:README.md");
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
