import { expect, open, test } from "nsh/test";
import { modules, root } from "./src/testing/appModules";

const release = (extra: object = {}) => JSON.stringify({
  current: "0.11.0", version: "0.12.0", newer: true, notes: "## Vim keys\n\nAnd PDF files.", page: "https://example.com/v0.12.0", installable: true, ...extra,
});

function host(over: Record<string, unknown>, client = "{}") {
  const base = modules()["outpost-native"] as Record<string, unknown>;
  return {
    "outpost-native": {
      ...base,
      "WorkspaceHost.open": () => JSON.stringify({ target: "local", root: "/home/dev/project", entries: root }),
      "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: client }),
      "Releases.justUpdated": false,
      "Releases.latest": () => release(),
      "Releases.notes": () => release({ version: "0.11.0", newer: false, notes: "New here." }),
      ...over,
    },
  };
}

test("a new version shows in the status bar, says what changed, and goes in on a press", async () => {
  let installs = 0;
  const app = await open("./App.tsx", {
    platform: "windows", width: 1100, height: 720,
    modules: host({ "Releases.install": () => { installs++; throw new Error("no room on the disk"); } }),
  });
  await app.waitFor("id:status-update", { timeout: 8000 });
  await app.press("id:status-update");
  await app.waitUntil(() => app.shows("outpost 0.12.0 is out") && app.shows("And PDF files."));
  await app.press("id:update-install");
  await app.waitUntil(() => app.shows("no room on the disk"));
  expect(installs).toBe(1);
  await app.press("id:update-close");
  await app.waitUntil(() => !app.shows("id:update"));
});

test("on Linux the copy that was replaced opens again once the window has closed", async () => {
  const done: string[] = [];
  const app = await open("./App.tsx", {
    platform: "linux", width: 1100, height: 720,
    modules: host({
      "Releases.install": () => { done.push("install"); },
      "Releases.openAfter": () => { done.push("open"); return true; },
    }),
  });
  await app.waitFor("id:status-update", { timeout: 8000 });
  await app.press("id:status-update");
  await app.press("id:update-install");
  await app.waitUntil(() => done.length === 2);
  expect(done).toEqual(["install", "open"]);
});

test("the first start after an update shows what is new", async () => {
  const app = await open("./App.tsx", { platform: "linux", width: 1100, height: 720, modules: host({ "Releases.justUpdated": true }) });
  await app.waitUntil(() => app.shows("What's new in outpost 0.11.0") && app.shows("New here."));
  expect(app.shows("id:update-install")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:update"));
});

test("turned off, nothing is asked", async () => {
  let asked = 0;
  const app = await open("./App.tsx", {
    platform: "linux", width: 1100, height: 720,
    modules: host({ "Releases.latest": () => { asked++; return release(); } }, JSON.stringify({ updates: { check: false } })),
  });
  await app.waitFor("id:entry-README.md");
  await app.wait(5500);
  expect(asked).toBe(0);
});
