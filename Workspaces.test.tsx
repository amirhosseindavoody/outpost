// Several workspaces that the window keeps loaded, side by side.
import { expect, test } from "nsh/test";
import { modules, root } from "./src/testing/appModules";
import { numbered, open, openFolders } from "./src/testing/open";

const names = ["project", "other", "third"];
const listed = (count: number) => Array.from({ length: count }, (_, index) => names[index] ?? `folder${index + 1}`);

/** The app with saved workspaces on one host. `more` has stand-ins that get the workspace's number first. */
async function start(more: (folders: ReturnType<typeof openFolders>) => Record<string, unknown> = () => ({}), count = 3) {
  const folders = openFolders("/home/dev/project", "dev@lab", root);
  const saved = { json: JSON.stringify({ workspaceRail: listed(count).map((name) => ({ name, target: `dev@lab:/home/dev/${name}` })) }) };
  const closed: number[] = [];
  const texts = new Map<string, { text: string; revision: number }>();
  const buffer = (workspace: number, path: string) => {
    const place = `${folders.at(workspace)}/${path}`;
    const { text, revision } = texts.get(place) ?? { text: `${path} of ${folders.at(workspace)}`, revision: 0 };
    return JSON.stringify({ path, text, revision, dirty: revision > 0, conflict: false, exists: true });
  };
  const own = Object.fromEntries(Object.entries(more(folders)).map(([name, value]) => [name, typeof value === "function" ? numbered(value as () => unknown) : value]));
  const app = await open("./App.tsx", {
    width: 1280, height: 720, platform: "linux",
    modules: { "outpost-native": {
      ...modules()["outpost-native"],
      "WindowHost.clientState": () => saved.json,
      "WindowHost.clientStateUpdate": (json: string) => (saved.json = json),
      "WorkspaceHost.close": numbered((workspace: number) => { closed.push(workspace); }),
      "WorkspaceHost.bufferOpen": numbered(buffer),
      "WorkspaceHost.bufferRefresh": numbered(buffer),
      "WorkspaceHost.bufferEdit": numbered((workspace: number, path: string, revision: number, text: string) => {
        texts.set(`${folders.at(workspace)}/${path}`, { text, revision: revision + 1 });
        return buffer(workspace, path);
      }),
      ...folders.stubs,
      ...own,
    } },
  });
  const shows = (name: string) => app.accessibility(`id:workspace-list-open-${name}`)?.selected === true;
  const go = async (name: string) => {
    await app.press(`id:workspace-list-open-${name}`);
    await app.waitUntil(() => shows(name));
  };
  await app.waitUntil(() => shows("project"));
  await app.waitFor("id:entry-README.md");
  return { app, folders, texts, saved, closed, go, shows };
}

const dropped = "Disconnected from outpostd: the connection to dev@lab ended";

test("a workspace that was visited comes back as it was, and nothing connects again", async () => {
  const { app, folders, texts, go } = await start();
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "README.md of /home/dev/project");
  await app.type("id:file-view", "!");
  await go("other");
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "README.md of /home/dev/other");
  await app.type("id:file-view", "?");
  await go("project");
  expect(app.value("id:file-view")).toBe("!README.md of /home/dev/project");
  await go("other");
  expect(app.value("id:file-view")).toBe("?README.md of /home/dev/other");
  expect(folders.opened).toEqual(["dev@lab:/home/dev/other"]);
  // Each edit went to its own workspace.
  await app.waitUntil(() => texts.size === 2);
  expect(texts.get("/home/dev/project/README.md")!.text).toBe("!README.md of /home/dev/project");
  expect(texts.get("/home/dev/other/README.md")!.text).toBe("?README.md of /home/dev/other");
});

test("only the workspace on screen has the keyboard", async () => {
  const asked: number[] = [];
  const { app, folders, go } = await start(() => ({
    "WorkspaceHost.quickOpen": (workspace: number) => {
      asked.push(workspace);
      return JSON.stringify({ paths: [], truncated: false });
    },
  }));
  await go("other");
  await app.keyboard.press("ctrl+p");
  await app.type("id:palette-query", "x");
  await app.waitUntil(() => asked.length > 0);
  expect(new Set(asked.map((workspace) => folders.at(workspace)))).toEqual(new Set(["/home/dev/other"]));
  // The list goes with its workspace.
  await app.keyboard.press("escape");
  await app.keyboard.press("ctrl+alt+pageup");
  await app.waitUntil(() => app.accessibility("id:workspace-list-open-project")?.selected === true);
  expect(app.shows("id:palette-query")).toBe(false);
});

test("a folder that does not open leaves the window where it was", async () => {
  let fails = true;
  const { app, closed, go, shows } = await start((folders) => ({
    "WorkspaceHost.openTarget": (workspace: number, target: string) => {
      if (fails) throw new Error("No such folder");
      return folders.stubs["WorkspaceHost.openTarget"](workspace, target);
    },
  }));
  await app.press("id:entry-README.md");
  await app.press("id:workspace-list-open-other");
  await app.waitFor("text:No such folder");
  expect(shows("project")).toBe(true);
  expect(app.value("id:file-view")).toBe("README.md of /home/dev/project");
  expect(app.accessibility("id:status-host")?.label).toBe("dev@lab · Connected");
  expect(closed).toEqual([2]);
  fails = false;
  await go("other");
  expect(app.shows("text:No such folder")).toBe(false);
});

test("one workspace asks for a lost machine, and the others follow when it answers", async () => {
  let down = false;
  const tries: number[] = [];
  const { app, folders, go } = await start((folders) => ({
    "WorkspaceHost.workspaceEventsNext": async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (down) throw new Error(dropped);
      return JSON.stringify({ lsp: 0, ptys: 0, commands: [] });
    },
    "WorkspaceHost.open": (workspace: number) => {
      if (folders.opened.length) tries.push(workspace);
      if (down) throw new Error(dropped);
      return JSON.stringify({ root: folders.at(workspace), host: "dev@lab", entries: root });
    },
  }));
  await go("other");
  down = true;
  await app.waitUntil(() => tries.length >= 2, { timeout: 8000 });
  // The one on screen: a password or a code would be asked once.
  expect(new Set(tries.map((workspace) => folders.at(workspace)))).toEqual(new Set(["/home/dev/other"]));
  down = false;
  await app.waitUntil(() => app.accessibility("id:status-host")?.label === "dev@lab · Connected", { timeout: 8000 });
  await app.waitUntil(() => tries.some((workspace) => folders.at(workspace) === "/home/dev/project"), { timeout: 8000 });
  await go("project");
  expect(app.accessibility("id:status-host")?.label).toBe("dev@lab · Connected");
});

test("stopping the server stops it for every workspace on its machine", async () => {
  let opens = 0;
  const { app, go } = await start((folders) => ({
    "WorkspaceHost.daemonStop": () => "{}",
    "WorkspaceHost.open": (workspace: number) => {
      opens++;
      return JSON.stringify({ root: folders.at(workspace), host: "dev@lab", entries: root });
    },
  }));
  await go("other");
  const before = opens;
  await app.keyboard.press("ctrl+shift+p");
  await app.type("id:palette-query", "Stop server");
  await app.press("id:palette-server-stop");
  await app.waitUntil(() => app.accessibility("id:status-host")?.label === "dev@lab · Server stopped");
  await go("project");
  expect(app.accessibility("id:status-host")?.label).toBe("dev@lab · Server stopped");
  await app.wait(1500);
  expect(opens).toBe(before);
});

test("the workspace that was away longest makes room for the ninth, and keeps its tabs", async () => {
  const { app, folders, closed, go } = await start(undefined, 9);
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "README.md of /home/dev/project");
  for (const name of listed(8).slice(1)) await go(name);
  expect(closed).toEqual([]);
  await go("folder9");
  await app.waitUntil(() => closed.length > 0);
  expect(closed.map(folders.at)).toEqual(["/home/dev/project"]);
  expect(folders.opened.length).toBe(8);
  await go("project");
  expect(folders.opened.length).toBe(9);
  await app.waitUntil(() => app.value("id:file-view") === "README.md of /home/dev/project");
});

test("a link that a program opens in a workspace out of sight is offered on screen", async () => {
  const done: Array<[number, string]> = [];
  let sent = false;
  const { app, go } = await start(() => ({
    "WorkspaceHost.workspaceEventsNext": async (workspace: number) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const commands = sent && workspace === 1 ? [{ id: 1, command: { type: "open_url", url: "https://example.com/" } }] : [];
      return JSON.stringify({ lsp: 0, ptys: 0, commands });
    },
    "WorkspaceHost.clientCommandDone": (workspace: number, _id: number, result: string) => { done.push([workspace, result]); },
  }));
  await go("other");
  sent = true;
  await app.waitFor("id:url-offer");
  await app.press("id:url-offer-dismiss");
  await app.waitUntil(() => done.length === 1);
  expect(done).toEqual([[1, "dismissed"]]);
});
