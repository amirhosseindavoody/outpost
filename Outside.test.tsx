// Files outside the workspace, which have their full path for a name.
import { expect, test } from "nsh/test";
import { modules } from "./src/testing/appModules";
import { open } from "./src/testing/open";

const buffer = (path: string, text: string) => JSON.stringify({
  path, text, revision: 0, dirty: false, conflict: false, exists: true,
  encoding: "utf-8", bom: false, eol: "lf", read_only: false, lossy: false,
});

const files: Record<string, string> = {
  "README.md": "# Outpost",
  "main.py": "import tide\n\ntide.high()\n",
  "/usr/lib/python3/tide.py": "def low():\n    pass\n\ndef high():\n    pass\n",
  "/srv/boats/log.txt": "All is well.\n",
};

async function start(state: object = {}) {
  const saved = { json: JSON.stringify(state) };
  const asked = { git: [] as string[], browse: [] as string[], refreshed: [] as string[] };
  const app = await open("./App.tsx", {
    width: 1280, height: 720, platform: "linux",
    modules: { "outpost-native": {
      ...modules()["outpost-native"],
      "WindowHost.clientState": () => saved.json,
      "WindowHost.clientStateUpdate": (json: string) => (saved.json = json),
      "WindowHost.browse": (machine: string, path: string, withFiles: boolean) => {
        asked.browse.push(`${machine} ${path} ${withFiles}`);
        return JSON.stringify({ path: path.replace(/(.)\/$/, "$1"), parent: "/", home: "/home/dev", folders: [{ name: "site" }], ...(withFiles ? { files: path.startsWith("/home") ? ["README.md"] : ["log.txt"] } : {}) });
      },
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "README.md", kind: "file" }, { name: "main.py", kind: "file" }] }),
      "WorkspaceHost.openTarget": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "README.md", kind: "file" }, { name: "main.py", kind: "file" }] }),
      "WorkspaceHost.bufferOpen": (path: string) => {
        if (files[path] === undefined) throw new Error(`no file ${path}`);
        return buffer(path, files[path]!);
      },
      "WorkspaceHost.bufferRefresh": (path: string) => { asked.refreshed.push(path); return buffer(path, files[path]!); },
      "WorkspaceHost.gitDiff": (path: string) => { asked.git.push(path); throw new Error("not in a repository"); },
      "WorkspaceHost.lspResolveMany": (uris: string) => JSON.stringify({ paths: (JSON.parse(uris) as string[]).map((uri) => uri.replace("file://", "")) }),
      "WorkspaceHost.lspRequest": (_path: string, _language: string, revision: number, feature: string) => JSON.stringify({
        revision,
        servers: feature === "definition" ? [{ name: "ty", error: null, result: { uri: "file:///usr/lib/python3/tide.py", range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } } } }] : [],
      }),
    } },
  });
  await app.waitFor("id:entry-README.md");
  const tabs = () => (JSON.parse(saved.json).workspaces?.["dev@lab:/home/dev/project"]?.tabs ?? []) as string[];
  return { app, asked, tabs };
}

test("Go to Definition opens a file outside the workspace at its line", async () => {
  const { app, asked, tabs } = await start();
  await app.press("id:entry-main.py");
  await app.waitUntil(() => app.value("id:file-view") === files["main.py"]);
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Go to Definition");
  await app.press("id:palette-definition");
  await app.waitUntil(() => app.value("id:file-view") === files["/usr/lib/python3/tide.py"] && app.texts().includes("Ln 4, Col 5"));
  expect(app.shows("id:editor-tab-/usr/lib/python3/tide.py")).toBe(true);
  // Its folders are named in full, and Git isn't asked about it.
  for (const part of ["/usr", "lib", "python3"]) expect(app.texts()).toContain(part);
  await app.press("id:breadcrumb-/usr/lib");
  await app.waitUntil(() => app.value("id:folder-picker-input") === "/usr/lib/");
  await app.keyboard.press("escape");
  await app.waitUntil(() => tabs().includes("/usr/lib/python3/tide.py"));
  expect(asked.git).not.toContain("/usr/lib/python3/tide.py");
  // Nobody watches its folder, so its text on disk is looked at now and then.
  await app.waitUntil(() => asked.refreshed.includes("/usr/lib/python3/tide.py"), { timeout: 5000 });
});

test("Ctrl+O opens a file of the machine by its path, and one of the workspace by its name there", async () => {
  const { app, asked } = await start();
  await app.keyboard.press("ctrl+o");
  await app.type("id:folder-picker-input", "/srv/boats/lo");
  await app.waitFor("id:folder-picker-file-log.txt");
  expect(asked.browse.at(-1)).toBe("dev@lab /srv/boats/ true");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:file-view") === "All is well.\n");
  expect(app.shows("id:folder-picker")).toBe(false);
  expect(app.shows("id:editor-tab-/srv/boats/log.txt")).toBe(true);

  await app.keyboard.press("ctrl+o");
  await app.type("id:folder-picker-input", "/home/dev/project/READ");
  await app.press("id:folder-picker-file-README.md");
  await app.waitFor("id:editor-tab-README.md");
});

test("a file outside the workspace is open again after a restart", async () => {
  const { app } = await start({ workspaces: { "dev@lab:/home/dev/project": { tabs: ["/srv/boats/log.txt"], activeFile: "/srv/boats/log.txt" } } });
  await app.waitUntil(() => app.value("id:file-view") === "All is well.\n");
});
