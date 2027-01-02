// The machines of the workspace list, and the dialog that opens a folder.
import { expect, test } from "nsh/test";
import { modules, root } from "./src/testing/appModules";
import { numbered, open, openFolders } from "./src/testing/open";

const home = "/home/dev";
const folders: Record<string, Array<{ name: string; repository?: boolean }>> = {
  [home]: [{ name: ".cache" }, { name: "boats", repository: true }, { name: "notes" }],
  [`${home}/boats`]: [{ name: "src" }],
  "/srv": [{ name: "site" }],
};

/** Names the folders as a daemon does, which follows `~`. */
function listing(path: string): string {
  const full = path.replace(/^~/, home).replace(/(.)\/$/, "$1");
  if (!folders[full]) throw new Error(`open ${full}: No such file or directory`);
  return JSON.stringify({ path: full, parent: full.slice(0, full.lastIndexOf("/")) || "/", home, folders: folders[full] });
}

async function start(state: object = {}, more: Record<string, unknown> = {}) {
  const opened = openFolders("/home/dev/project", null, root);
  const saved = { json: JSON.stringify(state) };
  const asked: string[] = [];
  const app = await open("./App.tsx", {
    width: 1280, height: 720, platform: "linux",
    modules: { "outpost-native": {
      ...modules()["outpost-native"],
      "WindowHost.clientState": () => saved.json,
      "WindowHost.clientStateUpdate": (json: string) => (saved.json = json),
      "WindowHost.knownHosts": () => ["lab", "pier"],
      "WindowHost.browse": (machine: string, path: string) => {
        asked.push(`${machine} ${path}`);
        return listing(path);
      },
      ...opened.stubs,
      "WorkspaceHost.openTarget": numbered((_workspace: number, target: string) => {
        opened.opened.push(target);
        const at = target.lastIndexOf(":");
        return JSON.stringify({ root: target.slice(at + 1), host: at < 0 ? null : target.slice(0, at), entries: root });
      }),
      ...more,
    } },
  });
  await app.waitFor("id:entry-README.md");
  const input = () => app.value("id:folder-picker-input");
  const shows = (name: string) => app.accessibility(`id:workspace-list-open-${name}`)?.selected === true;
  return { app, opened: opened.opened, saved: () => JSON.parse(saved.json), asked, input, shows };
}

test("a machine is added once, and a folder on it opens with the keyboard alone", async () => {
  const { app, opened, saved, input, shows } = await start();
  // Nothing names a machine while all is on this computer.
  expect(app.shows("id:workspace-machine-here")).toBe(false);
  await app.press("id:workspace-list-add");
  await app.waitFor("id:folder-picker-machine-pier");
  await app.type("id:folder-picker-input", "pier");
  await app.keyboard.press("enter");
  await app.waitUntil(() => input() === "~/");
  await app.waitFor("id:folder-picker-folder-boats");
  expect(app.shows("id:folder-picker-folder-.cache")).toBe(false);
  // The machine is kept from here on.
  await app.waitUntil(() => saved().machines?.[0] === "pier");
  await app.type("id:folder-picker-input", "bo");
  await app.keyboard.press("enter");
  await app.waitUntil(() => input() === "~/boats/");
  await app.waitFor("id:folder-picker-folder-src");
  await app.keyboard.press("enter");
  await app.waitUntil(() => shows("boats"));
  expect(app.shows("id:folder-picker")).toBe(false);
  expect(opened).toEqual(["pier:/home/dev/boats"]);
  expect(app.shows("id:workspace-machine-pier")).toBe(true);
  await app.waitUntil(() => saved().workspaceRail?.length === 2 && saved().recentFolders?.[0] === "pier:/home/dev/boats");
});

test("the plus of a machine starts there, with the folders of last time on top", async () => {
  const { app, opened, asked, input, shows } = await start({
    workspaceRail: [{ name: "project", target: "/home/dev/project" }, { name: "site", target: "pier:/srv/site" }],
    recentFolders: ["pier:/srv/harbour", "/home/dev/other"],
  });
  await app.press("id:workspace-machine-add-pier");
  await app.waitFor("id:folder-picker-recent-pier:/srv/harbour");
  expect(app.shows("id:folder-picker-recent-/home/dev/other")).toBe(false);
  await app.waitFor("id:folder-picker-folder-site");
  expect(input()).toBe("/srv/");
  // A path that is typed after the one there takes its place.
  await app.type("id:folder-picker-input", "~/");
  await app.waitFor("id:folder-picker-folder-boats");
  expect(input()).toBe("~/");
  await app.type("id:folder-picker-input", "/srv/si");
  await app.waitFor("id:folder-picker-folder-site");
  expect(asked).toEqual(["pier /srv/", "pier ~/", "pier /", "pier /srv/"]);
  await app.keyboard.press("ctrl+enter");
  await app.waitUntil(() => shows("site"));
  expect(opened).toEqual(["pier:/srv/site"]);
});

test("a folder that can't be listed says so, and Escape leaves the window as it was", async () => {
  const { app, opened } = await start();
  await app.keyboard.press("ctrl+o");
  await app.type("id:folder-picker-input", "/nowhere/");
  await app.waitUntil(() => app.texts().some((text) => text.includes("No such file or directory")));
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:folder-picker"));
  expect(opened).toEqual([]);
});

test("a machine with another version of the daemon is asked about in the dialog", async () => {
  const answers: boolean[] = [];
  const { app } = await start({ machines: ["pier"] }, {
    "WindowHost.browse": (_machine: string, path: string, _files: boolean, approved: boolean) => {
      answers.push(approved);
      return approved ? listing(path) : JSON.stringify({ upgrade: { host: "pier", pid: 7, version: "0.1.0" } });
    },
  });
  await app.press("id:workspace-machine-add-pier");
  await app.press("id:folder-picker-replace");
  await app.waitFor("id:folder-picker-folder-boats");
  expect(answers).toEqual([false, true]);
});

test("a machine leaves the list with its folders after a question", async () => {
  const { app, saved } = await start({
    workspaceRail: [{ name: "project", target: "/home/dev/project" }, { name: "site", target: "pier:/srv/site" }],
    machines: ["pier", "lab"],
  });
  await app.press("id:workspace-machine-remove-lab");
  await app.waitUntil(() => !app.shows("id:workspace-machine-lab"));
  app.onDialog((dialog) => dialog.buttons.at(-1)!);
  await app.press("id:workspace-machine-remove-pier");
    await app.waitUntil(() => !app.shows("id:workspace-machine-pier"));
  await app.waitUntil(() => saved().machines === undefined && saved().workspaceRail.length === 1);
});
