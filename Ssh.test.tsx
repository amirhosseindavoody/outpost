// What SSH asks on the way to a host, in the window.
import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules, root } from "./src/testing/appModules";

const HOST = { id: 1, host: "ada@pier", kind: "host", name: "pier (10.0.0.7)", key: "ED25519", fingerprint: "SHA256:hDdQPWtX/BDQS7", again: false };
const PASSWORD = { id: 2, host: "ada@pier", kind: "password", name: "ada@pier", again: false };

/** A window whose first connection asks `questions`, one after another. */
async function start(questions: object[]) {
  const waiting = [...questions] as { id: number }[];
  const answers: (string | null)[] = [];
  const state = { opens: 0 };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
  const app = await open("./App.tsx", {
    platform: "linux", width: 1100, height: 720,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"] as Record<string, unknown>,
        "SshQuestions.start": () => true,
        "SshQuestions.next": async (shown: number) => {
          for (let turn = 0; turn < 500 && (waiting[0]?.id ?? 0) === shown; turn++) await pause();
          return waiting[0] ? JSON.stringify(waiting[0]) : null;
        },
        "SshQuestions.answer": (id: number, answer: string | null) => {
          expect(id).toBe(waiting[0].id);
          answers.push(answer);
          if (answer === null) waiting.length = 0;
          else waiting.shift();
        },
        "WorkspaceHost.open": async () => {
          state.opens++;
          while (waiting.length) await pause();
          if (answers.at(-1) === null) throw new Error("Prepare outpostd on ada@pier: the connection was canceled");
          return JSON.stringify({ root: "/home/ada/boats", host: "ada@pier", entries: root });
        },
      },
    },
  });
  return { app, answers, state };
}

test("a new host is shown with its key, and then its password is asked", async () => {
  const { app, answers } = await start([HOST, PASSWORD, { ...PASSWORD, id: 3, again: true }]);
  await app.waitFor("id:ssh-question");
  expect(app.texts()).toContain("Connect to ada@pier for the first time?");
  expect(app.texts()).toContain("ED25519 key of pier (10.0.0.7)");
  expect(app.texts()).toContain("SHA256:hDdQPWtX/BDQS7");
  expect(app.shows("id:ssh-question-input")).toBe(false);
  await app.press("id:ssh-question-connect");
  await app.waitFor("id:ssh-question-input");
  expect(app.shows("id:ssh-question-again")).toBe(false);
  await app.type("id:ssh-question-input", "wrong");
  await app.press("id:ssh-question-connect");
  await app.waitFor("id:ssh-question-again");
  await app.type("id:ssh-question-input", "sesame");
  await app.press("id:ssh-question-connect");
  await app.waitFor("id:entry-README.md");
  expect(app.shows("id:ssh-question")).toBe(false);
  expect(answers).toEqual(["yes", "wrong", "sesame"]);
});

test("canceling a question gives the connection up", async () => {
  const { app, answers, state } = await start([HOST]);
  await app.waitFor("id:ssh-question");
  await app.press("id:ssh-question-cancel");
  await app.waitFor("id:retry-connection");
  expect(app.texts()).toContain("Prepare outpostd on ada@pier: the connection was canceled");
  expect(answers).toEqual([null]);
  expect(state.opens).toBe(1);
});
