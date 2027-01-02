import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

test("asks once whether to use the servers a project picks", async () => {
  const answers: Array<boolean | null> = [];
  let state = "asking";
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.workspaceTrust": () => JSON.stringify({ choice: "trusted", environment: "none", environment_path: null, applied: false }),
        "WorkspaceHost.ask": (request: string) => {
          const { answer } = JSON.parse(request);
          answers.push(answer);
          if (answer !== null) state = answer ? "allowed" : "refused";
          return JSON.stringify({ selection: { state, choices: [{ language: "python", servers: ["ruff", "environment"] }], problems: [] } });
        },
      },
    },
  });
  await app.waitFor("id:project-servers");
  expect(app.texts().some((text) => text.includes("python: ruff, the project's own"))).toBe(true);
  await app.press("id:project-servers-allow");
  await app.waitUntil(() => !app.shows("id:project-servers"));
  expect(answers.filter((answer) => answer !== null)).toEqual([true]);
});
