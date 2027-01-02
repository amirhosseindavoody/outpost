// The agents of every workspace on every machine, in one window.
import { expect, test } from "nsh/test";
import { modules, root } from "./src/testing/appModules";
import { numbered, open, openFolders } from "./src/testing/open";

const session = (id: string, title: string, status: string, updated_ms = 2) => ({
  id, agent: "Mock ACP", command: "outpostd", backend: "acp", cwd: "/", title, status, created_ms: 1, updated_ms, seq: 1,
});

async function start() {
  const folders = openFolders("/home/dev/project", null, root);
  const at = new Map<number, string>([[1, "/home/dev/project"]]);
  const agents: Record<string, Record<string, ReturnType<typeof session>[]>> = {
    "": { "/home/dev/project": [session("own", "Tidy the README", "idle")], "/home/dev/unseen": [session("local", "Sort the photos", "running")] },
    pier: { "/srv/boats": [session("waits", "Repair the mast", "waiting_approval"), session("idle", "Count the sails", "idle")] },
  };
  const question = { session: "waits", agent: "Mock ACP", session_title: "Repair the mast", request_id: "r1", title: "Run make mast", options: [{ id: "yes", name: "Allow", kind: "allow_once" }] };
  const answered: Array<[number, string, string]> = [];
  const app = await open("./App.tsx", {
    width: 1280, height: 720, platform: "linux",
    modules: { "outpost-native": {
      ...modules()["outpost-native"],
      "WindowHost.clientState": () => JSON.stringify({ workspaceRail: [
        { name: "project", target: "/home/dev/project" }, { name: "fleet", target: "pier:/srv/boats" }, { name: "site", target: "far:/srv/site" },
      ] }),
      "WindowHost.agents": (machine: string) => {
        // Nothing leads to this one yet.
        if (machine === "far") return null;
        return JSON.stringify(Object.entries(agents[machine] ?? {}).map(([place, sessions]) => ({ root: place, sessions })));
      },
      ...folders.stubs,
      "WorkspaceHost.openTarget": numbered((workspace: number, target: string) => {
        folders.opened.push(target);
        at.set(workspace, target);
        const [host, path] = target.includes(":") ? target.split(":") : [null, target];
        return JSON.stringify({ root: path, host, entries: root });
      }),
      "WorkspaceHost.agentList": numbered((workspace: number) => JSON.stringify(at.get(workspace) === "pier:/srv/boats" ? agents.pier!["/srv/boats"] : agents[""]!["/home/dev/project"])),
      "WorkspaceHost.agentAttach": numbered((_workspace: number, id: string) => JSON.stringify({ session: Object.values(agents).flatMap((machine) => Object.values(machine).flat()).find((one) => one.id === id), events: [] })),
      "WorkspaceHost.promptList": numbered((workspace: number) => JSON.stringify(at.get(workspace) === "pier:/srv/boats" && !answered.length ? [question] : [])),
      "WorkspaceHost.agentPermission": numbered((workspace: number, id: string, request: string) => {
        answered.push([workspace, id, request]);
        agents.pier!["/srv/boats"]![0]!.status = "running";
        return JSON.stringify(agents.pier!["/srv/boats"]![0]);
      }),
    } },
  });
  await app.waitFor("id:entry-README.md");
  return { app, opened: folders.opened, answered };
}

test("the list has every machine's sessions, and the one that waits is on top", async () => {
  const { app, opened } = await start();
  // In sight without the list: on the workspace's row and in the status bar.
  await app.waitFor("id:workspace-agents-fleet");
  expect(app.shows("id:workspace-agents-site")).toBe(false);
  await app.waitUntil(() => app.texts("id:status-activity").join() === "1");

  await app.press("id:tab-agents");
  await app.waitFor("id:agent-waiting >> id:agent-row-waits");
  expect(app.texts("id:agent-waiting").join()).toContain("fleet · pier");
  const y = (id: string) => app.layout(id)!.y;
  expect(y("id:agent-row-waits")).toBeLessThan(y("id:agent-row-own"));
  expect(y("id:agent-row-own")).toBeLessThan(y("id:agent-row-local"));
  expect(y("id:agent-row-local")).toBeLessThan(y("id:agent-row-idle"));
  // It stands there once.
  expect(app.shows("id:agent-workspace-fleet >> id:agent-row-waits")).toBe(false);

  await app.press("id:agent-row-waits");
  await app.waitUntil(() => app.accessibility("id:workspace-list-open-fleet")?.selected === true);
  await app.waitFor("id:agent-session-view");
  expect(opened).toEqual(["pier:/srv/boats"]);
});

test("a question from a workspace out of sight is answered where it stands", async () => {
  const { app, answered } = await start();
  await app.press("id:workspace-list-open-fleet");
  await app.waitFor("id:prompt-bar");
  expect(app.texts("id:prompt-bar").join()).toContain("Mock ACP asksRun make mast");
  await app.press("id:workspace-list-open-project");
  await app.waitUntil(() => app.shows("id:prompt-bar") && app.texts("id:prompt-bar").join().includes("Mock ACP asks in fleet"));
  await app.press("id:prompt-option-yes");
  await app.waitUntil(() => !app.shows("id:prompt-bar"));
  expect(answered).toEqual([[2, "waits", "r1"]]);
  expect(app.accessibility("id:workspace-list-open-project")?.selected).toBe(true);
});
