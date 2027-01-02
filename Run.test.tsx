import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

/** Opens the app with a Python file in the workspace; what reaches the terminal lands in `typed`. */
async function scripts(files: Record<string, string>, more: Record<string, unknown> = {}) {
  const typed: string[] = [];
  const stubs = modules()["outpost-native"];
  const buffer = (path: string, more = {}) => JSON.stringify({
    path, text: files[path] ?? "", revision: 0, dirty: false, conflict: false, exists: path in files, ...more,
  });
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs,
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project", host: "dev@lab", entries: Object.keys(files).filter((path) => !path.includes("/")).map((name) => ({ name, kind: "file" })),
        }),
        "WorkspaceHost.read": (path: string) => {
          if (path in files) return files[path]!;
          throw new Error("not found");
        },
        "WorkspaceHost.bufferOpen": (path: string) => buffer(path),
        "WorkspaceHost.bufferRefresh": (path: string) => buffer(path),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          files[path] = text;
          return buffer(path, { revision: revision + 1, dirty: true });
        },
        "WorkspaceHost.bufferSave": (path: string, revision: number) => buffer(path, { revision }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
          if (input) typed.push(input);
          return JSON.stringify({ text: "", offset, dropped: 0, eof: false, cwd: "/home/dev/project" });
        },
        ...more,
      },
    },
  });
  return { app, typed, files };
}

test("a script has a button that runs it in a terminal", async () => {
  const { app, typed } = await scripts({ "report.py": "print(1)\n", "notes.txt": "hello\n" });
  await app.press("id:entry-notes.txt");
  await app.waitUntil(() => app.value("id:file-view") === "hello\n");
  expect(app.shows("id:run-file")).toBe(false);
  await app.press("id:entry-report.py");
  await app.waitFor("id:run-file");
  await app.press("id:run-file");
  await app.waitUntil(() => typed.some((input) => input.includes("python3 'report.py'\r")));
});

test("the form saves a run configuration that the palette then runs", async () => {
  const { app, typed, files } = await scripts({ "report.py": "print(1)\n" });
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-new-run-configuration");
  await app.press("id:palette-new-run-configuration");
  await app.waitFor("id:run-form");
  await app.type("id:run-title", "Serve");
  await app.type("id:run-command", "make serve");
  await app.type("id:run-env", "PORT");
  await app.press("id:run-save");
  await app.waitFor("id:run-failure");
  await app.type("id:run-env", "=8080");
  await app.press("id:run-save");
  await app.waitUntil(() => !app.shows("id:run-form"));
  expect(JSON.parse(files[".outpost/commands.json"]!)).toEqual([
    { id: "serve", title: "Serve", command: "make serve", env: { PORT: "8080" } },
  ]);

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-run-serve");
  await app.press("id:palette-run-serve");
  await app.waitUntil(() => typed.some((input) => input.includes("env PORT='8080' sh -c 'make serve'\r")));
});

test("a folder from the command line joins the window's workspaces", async () => {
  const stubs = modules()["outpost-native"];
  const opened: string[] = [];
  const done: Array<string | null> = [];
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs,
        "WorkspaceHost.openTarget": (target: string) => {
          opened.push(target);
          return JSON.stringify({ root: "/home/dev/other", host: "dev@lab", entries: [] });
        },
        "WorkspaceHost.clientCommandPoll": (after: number) => JSON.stringify({
          type: "client_commands",
          // The daemon of the workspace it opens has no command waiting.
          commands: after < 1 && !opened.length ? [{ id: 1, command: { type: "open_folder", path: "/home/dev/other" } }] : [],
        }),
        "WorkspaceHost.clientCommandDone": (_id: number, result?: string | null) => { done.push(result ?? null); },
      },
    },
  });
  await app.waitUntil(() => opened.length > 0);
  await app.wait(700); // one more poll, on the new connection
  expect(opened).toEqual(["dev@lab:/home/dev/other"]);
  expect(done).toEqual(["opened"]);
});

test("saving runs the project's formatter, and the setting picks another or none", async () => {
  const { app, files } = await scripts({ "a.py": "x=1\n" }, {
    "WindowHost.clientConfig": () => JSON.stringify({ path: "", json: '{"editor":{"formatOnSave":true,"formatters":{"py":"black"}}}' }),
    "WorkspaceHost.ask": (request: string) => {
      const { type, text, choice } = JSON.parse(request);
      if (type === "lsp_select") return JSON.stringify({ selection: { state: "none", choices: [], problems: [] } });
      return JSON.stringify(choice.name === "black" ? { formatter: "black", text: text.replace("=", " = ") } : { formatter: null, text: "" });
    },
  });
  await app.press("id:entry-a.py");
  await app.waitUntil(() => app.value("id:file-view") === "x=1\n");
  await app.type("id:file-view", "y=2\n");
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => files["a.py"]!.includes(" = "));
});

test("a save by hand runs the chosen code actions, and says what it left out", async () => {
  const asked: unknown[] = [];
  const files: Record<string, string> = { "a.py": "import b, a\n" };
  const { app } = await scripts(files, {
    "WorkspaceHost.workspaceTrust": () => JSON.stringify({ choice: "trusted", environment: "none", environment_path: null, applied: false }),
    "WindowHost.clientConfig": () => JSON.stringify({ path: "", json: '{"editor":{"codeActionsOnSave":["source.organizeImports","rm -rf"]}}' }),
    "WorkspaceHost.ask": (request: string) => {
      const { type, ...rest } = JSON.parse(request);
      if (type === "lsp_select") return JSON.stringify({ selection: { state: "none", choices: [], problems: [] } });
      if (type !== "lsp_save_actions") return JSON.stringify({ formatter: null, text: "" });
      asked.push(rest);
      files["a.py"] = "import a\nimport b\n";
      return JSON.stringify({
        result: { skipped: ["ruff wants to run ruff.fix"] },
        buffers: [{ path: "a.py", text: files["a.py"], revision: 9, dirty: true, conflict: false, exists: true, deleted: false }],
      });
    },
  });
  await app.press("id:entry-a.py");
  await app.waitUntil(() => app.value("id:file-view") === "import b, a\n");
  await app.type("id:file-view", "x=1\n");
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => app.value("id:file-view") === "import a\nimport b\n");
  expect(asked).toEqual([{ path: "a.py", language: "python", kinds: ["source.organizeImports"] }]);
  await app.waitUntil(() => app.texts().some((text) => text.includes("ruff wants to run ruff.fix")));
});
