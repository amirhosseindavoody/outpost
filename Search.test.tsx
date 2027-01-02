import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

test("search moves to a dialog, stays there, and shows its results as a tree", async () => {
  const saved = { client: "{}" };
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
        "WorkspaceHost.workspaceSearchQuery": (_id: string, query: string) => JSON.stringify({
          matches: [{ path: "src/main.rs", line: 1, column: 4, match_len: 4, snippet: `fn ${query}`, open_buffer: false, dirty: false }],
          truncated: false,
          canceled: false,
        }),
      },
    },
  });
  await app.waitFor("id:activity-search");
  await app.press("id:activity-search");
  await app.type("id:ws-search-query", "main");
  await app.waitFor("id:ws-search-file-src/main.rs");
  await app.press("id:ws-search-tree");
  await app.waitFor("id:ws-search-folder-src/");
  await app.press("id:ws-search-folder-src/");
  await app.waitUntil(() => !app.shows("id:ws-search-file-src/main.rs"));
  await app.press("id:ws-search-folder-src/");

  await app.press("id:ws-search-filters-toggle");
  await app.press("id:ws-search-place");
  await app.waitFor("id:search-dialog");
  expect(app.value("id:ws-search-query")).toBe("main");
  expect(JSON.parse(saved.client)).toEqual({ search: { results: "tree", view: "dialog" } });
  await app.press("id:ws-search-match-src/main.rs:1:4");
  await app.waitUntil(() => !app.shows("id:search-dialog"));
  await app.waitFor("id:file-view");

  await app.keyboard.press("mod+shift+f");
  await app.waitFor("id:search-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:search-dialog"));
  await app.keyboard.press("mod+shift+f");
  await app.waitFor("id:search-dialog");
  await app.press("id:ws-search-place");
  await app.waitUntil(() => !app.shows("id:search-dialog"));
  expect(app.shows("id:ws-search-folder-src/")).toBe(true);
});
