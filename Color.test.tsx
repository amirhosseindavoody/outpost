import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

test("a color at the cursor changes in the notation it is written in", async () => {
  const base = modules()["outpost-native"];
  let text = "rgb(255, 0, 0)\nno color\n";
  let revision = 0;
  const entry = { name: "a.css", kind: "file", ignored: false };
  const buffer = () => JSON.stringify({ path: "a.css", text, revision, dirty: revision > 0, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1200,
    height: 800,
    modules: {
      "outpost-native": {
        ...base,
        "WorkspaceHost.open": () => JSON.stringify({ target: "local", root: "/home/dev/project", entries: [entry] }),
        "WorkspaceHost.list": () => JSON.stringify([entry]),
        "WorkspaceHost.bufferOpen": buffer,
        "WorkspaceHost.bufferEdit": (_path: string, _revision: number, next: string) => {
          text = next;
          revision += 1;
          return buffer();
        },
      },
    },
  });
  await app.waitFor("id:entry-a.css");
  await app.press("id:entry-a.css");
  await app.waitUntil(() => app.value("id:file-view") === text);
  const pick = async () => {
    await app.press("id:top-command-trigger");
    await app.type("id:palette-query", "color at the cursor");
    await app.press("id:palette-pick-color");
  };
  await pick();
  await app.waitFor("id:color-panel");
  expect(app.value("id:color-field")?.toLowerCase()).toBe("#ff0000");
  await app.clear("id:color-field");
  await app.type("id:color-field", "#336699");
  await app.submit("id:color-field");
  await app.waitUntil(() => text === "rgb(51, 102, 153)\nno color\n");
  await app.clear("id:color-field");
  await app.type("id:color-field", "#33669980");
  await app.submit("id:color-field");
  await app.waitUntil(() => text === "rgba(51, 102, 153, 0.5)\nno color\n");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:color-panel"));
});
