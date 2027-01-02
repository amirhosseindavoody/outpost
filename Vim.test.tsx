import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules, root } from "./src/testing/appModules";

/** Characters with Shift on a US keyboard. */
const SHIFTED: Record<string, string> = { ":": "shift+;", "$": "shift+4", "!": "shift+1" };
const TEXT = "one two\nthree\nfour\n";

function host(settings: object, written: string[] = []) {
  const base = modules()["outpost-native"] as Record<string, unknown>;
  let text = TEXT;
  let revision = 0;
  let dirty = false;
  let client = JSON.stringify(settings);
  const config = () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: client });
  const buffer = (path: string) => JSON.stringify({ path, text, revision, dirty, conflict: false, exists: true });
  return {
    "outpost-native": {
      ...base,
      "WorkspaceHost.open": () => JSON.stringify({ target: "local", root: "/home/dev/project", entries: root }),
      "WindowHost.clientConfig": config,
      "WindowHost.clientConfigUpdate": (json: string) => { client = json; return config(); },
      "WorkspaceHost.bufferOpen": buffer,
      "WorkspaceHost.bufferRefresh": buffer,
      "WorkspaceHost.bufferEdit": (path: string, _revision: number, next: string) => { text = next; revision++; dirty = true; return buffer(path); },
      "WorkspaceHost.bufferSave": (path: string) => { written.push(text); dirty = false; return buffer(path); },
    },
  };
}

test("Vim keys in the editor: commands, typing, the command line and turning them off", async () => {
  const written: string[] = [];
  const app = await open("./App.tsx", { platform: "linux", width: 1100, height: 720, modules: host({ editor: { vim: true } }, written) });
  const keys = async (list: string) => {
    for (const [key] of list.matchAll(/<[^>]+>|./g)) await app.keyboard.press(key.startsWith("<") ? key.slice(1, -1) : /[A-Z]/.test(key) ? `shift+${key.toLowerCase()}` : SHIFTED[key] ?? key);
  };
  const value = () => app.value("id:file-view");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.waitUntil(() => app.shows("NORMAL"));
  await app.type("id:file-view", "");

  await keys("dw");
  await app.waitUntil(() => value() === "two\nthree\nfour\n");
  await keys("jdd");
  await app.waitUntil(() => value() === "two\nfour\n");
  await keys("uu");
  await app.waitUntil(() => value() === TEXT);

  await keys("j$i");
  await app.waitUntil(() => app.shows("INSERT"));
  await keys("x<escape>");
  await app.waitUntil(() => app.shows("NORMAL"));
  expect(value()).toBe("one two\nthrexe\nfour\n");
  await keys("u");
  await app.waitUntil(() => value() === TEXT);

  // Keys pressed before the editor has the keyboard are typed too, and `.` repeats what was typed.
  await keys("gg0cwabc<escape>w.");
  await app.waitUntil(() => value() === "abc abc\nthree\nfour\n");

  await keys("2d");
  await app.waitUntil(() => app.shows("NORMAL 2d"));
  await keys("<escape>:$s/ou/OU/<enter>");
  await app.waitUntil(() => value() === "abc abc\nthree\nfOUr\n");
  await keys(":nope<enter>");
  await app.waitUntil(() => app.shows("Not a command: nope"));
  await keys(":w<enter>");
  await app.waitUntil(() => written.length === 1);
  expect(written[0]).toBe("abc abc\nthree\nfOUr\n");

  await keys("gg0<ctrl+v>jlA!<escape>");
  await app.waitUntil(() => value() === "ab!c abc\nth!ree\nfOUr\n");
  await keys("V");
  await app.waitUntil(() => app.shows("V-LINE"));
  await keys("<escape>");

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Turn Vim keys on or off");
  await app.press("id:palette-toggle-vim");
  await app.waitUntil(() => !app.shows("NORMAL"));
  await app.type("id:file-view", "x");
  await app.waitUntil(() => value()?.includes("x") === true);
});

test("Vim keys move in the file tree", async () => {
  const app = await open("./App.tsx", { platform: "linux", width: 1100, height: 720, modules: host({ editor: { vim: true } }) });
  await app.waitFor("id:entry-README.md");
  await app.keyboard.press("shift+g");
  await app.keyboard.press("o");
  await app.waitFor("id:file-view");
  // The file that opened has the keys now.
  await app.waitUntil(() => app.shows("NORMAL"));
  await app.wait(100);
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:file-view") === TEXT.slice(1));
});
