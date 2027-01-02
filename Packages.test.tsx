import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

const pack = (id: string, version: string, extra: object = {}) => ({
  id, name: id.toUpperCase(), version, description: "", source: "user", path: `/p/${id}`, enabled: true, kinds: [], ...extra,
});

type Asked = { type: string; source?: string; update?: boolean; only?: string[]; git_ref?: string };

/** A daemon with one package that has an update, an official list, and a source with two packages. */
function host(asked: Asked[], saved: string[]) {
  let installed = [pack("me.old", "1.0.0", {
    installed_from: "https://example.com/old.git",
    themes: [{ file: "themes/dusk.json", text: JSON.stringify({ outpost: 1, name: "Dusk", extends: "dark", colors: { background: "#101820" } }) }],
  })];
  const base = modules()["outpost-native"] as Record<string, unknown>;
  const ask = base["WorkspaceHost.ask"] as (request: string) => string;
  const offer = (id: string) => ({ id, name: id.toUpperCase(), version: "2.0.0", description: `About ${id}` });
  return {
    "outpost-native": {
      ...base,
      "WorkspaceHost.listPackages": () => JSON.stringify({ type: "packages", packages: installed }),
      "WindowHost.saveThemeFile": (file: string) => { saved.push(file); },
      "WorkspaceHost.ask": (request: string) => {
        const wanted = JSON.parse(request) as Asked;
        if (wanted.type === "package_catalog") return JSON.stringify({ type: "package_offers", offers: [offer("me.old"), offer("out.colors")] });
        if (wanted.type === "package_updates") return JSON.stringify({ type: "package_updates", updates: [{ id: "me.old", version: "1.1.0" }] });
        if (wanted.type !== "install_package") return ask(request);
        asked.push(wanted);
        if (wanted.source === "/home/dev/tools" && !wanted.only?.length) return JSON.stringify({ type: "package_offers", offers: [offer("a.one"), offer("a.two")] });
        for (const id of wanted.only ?? []) installed = [...installed.filter((entry) => entry.id !== id), pack(id, "2.0.0", { installed_from: wanted.source })];
        return JSON.stringify({ type: "packages", packages: installed });
      },
    },
  };
}

test("installs from the official list, updates one, and picks from a source with several", async () => {
  const asked: Asked[] = [];
  const app = await open("App.tsx", { platform: "linux", width: 1200, height: 760, modules: host(asked, []) });
  app.onDialog(() => "Install");
  await app.waitFor("id:entry-src");
  await app.press("id:open-settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-category-packages");
  await app.waitFor("id:package-update-me.old");
  expect(app.texts()).toContain("Themes: Dusk");
  await app.press("id:package-update-me.old");
  await app.waitUntil(() => !app.shows("id:package-update-me.old"));
  expect(asked.pop()).toEqual({ type: "install_package", source: "installed:me.old", update: true, only: ["me.old"] });

  await app.press("id:packages-view-browse");
  await app.waitFor("id:offer-out.colors");
  expect(app.shows("id:offer-installed-me.old")).toBe(true);
  await app.press("id:offer-install-out.colors");
  await app.waitFor("id:offer-installed-out.colors");
  expect(asked.pop()).toEqual({ type: "install_package", source: "official:out.colors", update: false, only: ["out.colors"] });

  await app.press("id:packages-add");
  await app.type("id:pkg-install-url", "/home/dev/tools");
  expect(app.shows("id:pkg-install-ref")).toBe(false);
  await app.press("id:pkg-install");
  await app.waitFor("id:offer-tick-a.two");
  await app.press("id:offer-tick-a.two");
  await app.press("id:pkg-install");
  await app.waitFor("id:package-row-user-a.two");
  expect(asked.pop()).toEqual({ type: "install_package", source: "/home/dev/tools", update: false, only: ["a.two"] });
});

test("a package's theme is in the list of themes and is kept when it is picked", async () => {
  const saved: string[] = [];
  const app = await open("App.tsx", { platform: "linux", width: 1200, height: 760, modules: host([], saved) });
  await app.waitFor("id:entry-src");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "theme");
  await app.press("id:palette-select-theme");
  await app.waitFor("id:palette-theme-me.old.dusk.json");
  await app.press("id:palette-theme-me.old.dusk.json");
  await app.waitUntil(() => saved.length > 0);
  expect(saved).toEqual(["me.old.dusk.json"]);
});
