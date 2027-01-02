import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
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
      "WindowHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: client }),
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
      "Releases.openAfter": (target: string) => { done.push(target); return true; },
    }),
  });
  await app.waitFor("id:status-update", { timeout: 8000 });
  await app.press("id:status-update");
  await app.press("id:update-install");
  await app.waitUntil(() => done.length === 2);
  expect(done).toEqual(["install", "/home/dev/project"]);
});

test("the palette puts the command where terminals find it, except on Windows", async () => {
  const over = { "Releases.installCommand": () => JSON.stringify({ path: "/home/dev/.local/bin/outpost", folder: "/home/dev/.local/bin", found: false }) };
  for (const platform of ["linux", "windows"] as const) {
    const app = await open("./App.tsx", { platform, width: 1100, height: 720, modules: host(over, JSON.stringify({ updates: { check: false } })) });
    await app.waitFor("id:entry-README.md");
    await app.press("id:top-command-trigger");
    await app.waitFor("id:palette-query");
    await app.type("id:palette-query", "install outpost");
    if (platform === "windows") {
      await app.wait(300);
      expect(app.shows("id:palette-install-command")).toBe(false);
      continue;
    }
    await app.press("id:palette-install-command");
    await app.waitUntil(() => app.texts().some((line) => line.includes("so that terminals find it")));
  }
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

test("settings that load again don't start another look for a new version", async () => {
  let looks = 0;
  const app = await open("./App.tsx", {
    platform: "windows", width: 1100, height: 720,
    modules: host({ "Releases.latest": () => { looks++; return release({ newer: false }); } }),
  });
  await app.waitUntil(() => looks === 1, { timeout: 8000 });
  await app.press("id:open-settings");
  await app.waitFor("id:settings-view");
  await app.wait(6000);
  expect(looks).toBe(1);
});
