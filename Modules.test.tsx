import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

/** Opens the app with client and daemon settings that keep what is written. */
async function configured(client: string, more: Record<string, unknown> = {}) {
  const saved = { client, daemon: "{}" };
  const app = await open("./App.tsx", {
    width: 1200,
    height: 800,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WindowHost.clientConfig": () => JSON.stringify({ path: "", json: saved.client }),
        "WindowHost.clientConfigUpdate": (json: string) => {
          saved.client = json;
          return JSON.stringify({ path: "", json });
        },
        "WorkspaceHost.daemonConfig": () => JSON.stringify({ path: "", json: saved.daemon }),
        "WorkspaceHost.daemonConfigUpdate": (json: string) => {
          saved.daemon = json;
          return JSON.stringify({ path: "", json });
        },
        ...more,
      },
    },
  });
  return { app, saved };
}

test("parts that are turned off leave the window", async () => {
  const { app } = await configured('{"modules":{"git":false,"terminal":false,"agents":false}}');
  await app.waitFor("id:tab-explorer");
  for (const id of ["tab-source-control", "tab-agents", "toggle-panel", "terminal-dock"]) {
    expect(app.shows("id:" + id)).toBe(false);
  }
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-quick-open");
  expect(app.shows("id:palette-git-blame")).toBe(false);
  expect(app.shows("id:palette-terminal")).toBe(false);
});

test("without the terminal nothing offers to run a command", async () => {
  let reads = 0;
  const commands = { "WorkspaceHost.read": async (path: string) => path.endsWith("commands.json") && ++reads ? '[{"id":"hi","title":"Say hi","command":"echo hi"}]' : "" };
  const on = await configured("{}", commands);
  await on.app.waitFor("id:dashboard-run-hi");
  reads = 1;
  const off = await configured('{"modules":{"terminal":false}}', commands);
  await off.app.waitUntil(() => reads > 1);
  await off.app.waitFor("id:dashboard");
  expect(off.app.shows("id:dashboard-commands")).toBe(false);
});

test("the first launch asks for a theme, a language and the parts", async () => {
  const { app, saved } = await configured("{}", { "WindowHost.firstLaunch": true });
  await app.waitFor("id:welcome");
  await app.press("id:welcome-theme-dark");
  await app.press("id:welcome-language-de");
  await app.press("id:module-agents");
  await app.press("id:module-lsp");
  await app.waitUntil(() => saved.daemon.includes("lsp"));
  await app.press("id:welcome-start");
  await app.waitUntil(() => !app.shows("id:welcome"));
  expect(JSON.parse(saved.client)).toEqual({ theme: "Dark", locale: "de", modules: { agents: false, lsp: false } });
  expect(JSON.parse(saved.daemon)).toEqual({ modules: { lsp: false } });
  expect(app.shows("id:tab-agents")).toBe(false);
});
