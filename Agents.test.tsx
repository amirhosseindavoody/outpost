// Agent sessions in the whole window, against a stand-in for the daemon's
// agents (src/testing/agentHost.ts).
import { expect, test } from "nsh/test";
import { numbered, open, openFolders } from "./src/testing/open";
import type { AgentEvent } from "./src/agentTranscript";
import type { AgentEntry, AgentLive } from "./src/agents/protocol";
import { fakeAgents, readyAgent } from "./src/testing/agentHost";
import { modules } from "./src/testing/appModules";

const root = "/home/dev/project";
type Body = AgentEvent["body"];

const live: AgentLive = {
  options: [
    { id: "mode", name: "Mode", role: "mode", value: "agent", choices: [{ value: "agent", name: "Agent" }, { value: "plan", name: "Plan" }] },
    { id: "model", name: "Model", role: "model", value: "swift", choices: [{ value: "swift", name: "Swift" }, { value: "deep", name: "Deep" }] },
  ],
  commands: [{ name: "review", description: "Reviews the changes" }, { name: "compact" }],
};

async function start(host: ReturnType<typeof fakeAgents>, more: Record<string, unknown> = {}, width = 1700) {
  const app = await open("./App.tsx", {
    platform: "linux",
    width,
    height: 800,
    modules: { "outpost-native": { ...modules()["outpost-native"], ...host.stubs, ...more } },
  });
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-manager");
  return app;
}
type App = Awaited<ReturnType<typeof start>>;

async function openSession(app: App, id: string) {
  await app.waitFor(`id:agent-row-${id}`);
  await app.press(`id:agent-row-${id}`);
  await app.waitFor("id:agent-session-view");
}

async function newSession(app: App) {
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-prompt");
}

async function chooseIn(app: App, opener: string, label: string) {
  await app.press(opener);
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  await app.chooseMenuItem(label);
}

test("starts a session with the agent's own mode, and answers its permission above the message box", async () => {
  const host = fakeAgents({ live, answers: { choose: ({ option, value }) => {
    const draft = host.sessions.find((one) => one.live?.draft)!;
    return { session: host.change(draft.id, { live: { ...draft.live, options: draft.live!.options!.map((one) => (one.id === option ? { ...one, value } : one)) } }) };
  } } });
  const app = await start(host);
  await app.waitFor("id:agent-live-empty");
  await newSession(app);
  await app.waitFor("id:agent-mode >> text:Agent");
  await app.press("id:agent-mode");
  await app.press("text:Plan");
  await app.waitFor("id:agent-mode >> text:Plan");
  expect(host.asks("choose")[0]).toEqual({ op: "choose", id: "draft", option: "mode", value: "plan" });
  await app.type("id:agent-prompt", "Say hi");
  await app.press("id:agent-start");
  await app.waitFor("id:agent-session-view");
  expect(host.asks("start")[0]).toMatchObject({ agent: "Mock", prepared: "draft", message: { text: "Say hi" } });

  host.push("s1",
    { type: "assistant_text", text: "Hello" }, { type: "assistant_text", text: " there" },
    { type: "permission_request", request_id: "p1", title: "Run echo", options: [
      { id: "allow-once", name: "Allow", kind: "allow_once" }, { id: "reject-once", name: "Reject", kind: "reject_once" },
    ] },
    { type: "status", status: "waiting_approval" });
  await app.waitFor("text:Hello there");
  await app.waitFor("id:agent-permission-p1 >> text:Run echo");
  await app.waitFor("id:agent-waiting-badge");
  await app.press("id:agent-permission-option-allow-once");
  await app.waitUntil(() => host.permissions.includes("allow-once"));
  await app.waitUntil(() => !app.shows("id:agent-permission-p1"));
  await chooseIn(app, "id:agent-session-more", "Close");
  await app.waitFor("id:agent-row-s1");
  expect(app.accessibility("id:agent-live-status-s1")?.label).toBe("Running");
});

test("an agent that is missing installs from the new session, and one that wants an account says how to sign in", async () => {
  const copilot: AgentEntry = { name: "GitHub Copilot", command: "copilot", backend: "acp", state: "missing", install: "1.0.0" };
  const catalog = [copilot];
  const host = fakeAgents({
    catalog,
    live: { sign_in: { methods: [{ id: "copilot-login", name: "Log in with Copilot CLI", command: ["copilot", "login"] }] } },
    answers: {
      install: () => { catalog[0] = { ...copilot, state: "ready", managed: true }; return {}; },
      sign_in: () => ({ id: "pty-7" }),
    },
  });
  const app = await start(host);
  await newSession(app);
  await app.waitFor("id:agent-install >> text:/GitHub Copilot/");
  expect(host.asks("install")).toHaveLength(0);
  await app.press("id:agent-install-start");
  await app.waitFor("id:agent-sign-in");
  expect(host.asks("install")).toEqual([{ op: "install", agent: "GitHub Copilot" }]);
  await app.press("id:agent-sign-in-copilot-login");
  await app.waitUntil(() => host.asks("sign_in").length === 1);
  expect(host.asks("sign_in")[0]).toMatchObject({ id: "draft", method: "copilot-login" });
});

test("in a workspace that nobody trusts, an agent connects with its first message, and Copilot asks for the trust first", async () => {
  const choices: string[] = [];
  let choice = "restricted";
  const trust = () => JSON.stringify({ choice, environment: "none", environment_path: null, applied: false });
  const host = fakeAgents({ live, catalog: [{ ...readyAgent, name: "GitHub Copilot", needs_trust: true }, readyAgent] });
  const app = await start(host, {
    "WorkspaceHost.workspaceTrust": trust,
    "WorkspaceHost.workspaceTrustSet": (next: string) => { choices.push(next); choice = next; return trust(); },
  });
  await newSession(app);
  await app.waitFor("id:agent-needs-trust");
  await app.press("id:agent-pick-agent");
  await app.press("id:agent-choice-Mock");
  await app.waitUntil(() => !app.shows("id:agent-needs-trust"));
  await app.type("id:agent-prompt", "Hi");
  expect(app.accessibility("id:agent-start")?.disabled).toBe(false);
  await app.press("id:agent-pick-agent");
  await app.press("id:agent-choice-GitHub Copilot");
  await app.waitFor("id:agent-needs-trust");
  expect(host.asks("prepare")).toHaveLength(0);
  await app.press("id:agent-trust-workspace");
  await app.waitUntil(() => choices.includes("trusted"));
  await app.waitFor("id:agent-mode");
});

test("the steps between two replies are one line, which follows the agent and opens to each step", async () => {
  const host = fakeAgents({ stream: true });
  host.add("s1", { title: "Read the files", status: "running" }, { type: "user_message", text: "Read the files" });
  const app = await start(host);
  await openSession(app, "s1");
  const read = { type: "tool_call" as const, id: "read", kind: "read" as const, title: "Read README.md", locations: [`${root}/README.md`] } satisfies Partial<Body>;
  const run = { type: "tool_call", id: "run", kind: "execute", title: "Run the tests", command: "cargo test" } as const;
  host.push("s1", { type: "thought", text: "The readme first." }, { ...read, title: "Read File", status: "pending" });
  await app.waitFor("text:Read File");
  host.push("s1", { ...read, status: "in_progress" });
  await app.waitFor("text:Read README.md");
  expect(app.shows("text:Read File")).toBe(false);
  host.push("s1", { ...read, status: "completed", output: "# tidepool" }, { ...run, status: "in_progress" });
  await app.waitFor("text:cargo test");
  host.push("s1", { ...run, status: "failed", output: "error: tide" }, { type: "assistant_text", text: "The tests fail." });
  await app.waitFor("text:Read 1 file, ran 1 command");
  await app.waitFor("text:1 failed");
  expect(app.shows("id:agent-tool-read")).toBe(false);

  const row = app.texts().length;
  await app.press("text:Read 1 file, ran 1 command");
  await app.waitFor("id:agent-tool-read");
  expect(app.texts().length).toBeGreaterThan(row);
  expect(app.accessibility("id:agent-tool-status-run")?.label).toBe("Failed");
  await app.press("id:agent-tool-toggle-run");
  await app.waitFor("id:agent-tool-run >> text:/error: tide/");
});

test("an edit shows its diff, as lines while it is a preview and as a patch once it is one", async () => {
  const host = fakeAgents();
  host.add("s1", { status: "running" }, { type: "user_message", text: "Edit it" });
  const app = await start(host);
  await openSession(app, "s1");
  const edit = { type: "tool_call", id: "edit", title: "Edit README.md", kind: "edit", status: "in_progress" } as const;
  host.push("s1", { ...edit, diff: "+first preview" });
  await app.waitFor("id:agent-tool-toggle-edit");
  await app.press("id:agent-tool-toggle-edit");
  await app.waitFor("id:agent-tool-edit >> text:+first preview");
  host.push("s1", { ...edit, diff: "+revised preview" });
  await app.waitFor("id:agent-tool-edit >> text:+revised preview");
  host.push("s1", { ...edit, diff: "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new" });
  await app.waitUntil(() => app.shows("id:agent-diff-edit") && !app.shows("text:+revised preview"));
});

test("a question of the agent is a form, and its answer stays in the conversation", async () => {
  const host = fakeAgents({ answers: { answer: ({ id, request_id, action, content }) => {
    host.push(id, { type: "question_answered", request_id, action, answers: [{ title: "Color", answer: String(content?.color) }] } as Body, { type: "status", status: "running" });
    return { session: host.sessions[0] };
  } } });
  host.add("s1", { status: "waiting_approval" }, { type: "user_message", text: "A button" }, {
    type: "question", request_id: "q1", message: "Which color should the button have?",
    fields: [{ id: "color", title: "Color", kind: "choice", required: true, choices: [{ value: "blue", name: "Blue" }, { value: "green", name: "Green" }] }],
  });
  const app = await start(host);
  await openSession(app, "s1");
  await app.waitFor("id:agent-question-q1");
  expect(app.accessibility("id:agent-question-send")?.disabled).toBe(true);
  await app.press("id:agent-field-choice-color-green");
  await app.press("id:agent-question-send");
  await app.waitFor("id:agent-question-answered");
  expect(host.asks("answer")[0]).toEqual({ op: "answer", id: "s1", request_id: "q1", action: "accept", content: { color: "green" } });
  expect(app.shows("id:agent-question-q1")).toBe(false);
});

test("a message during a turn waits above the box, and goes back into it", async () => {
  const host = fakeAgents({ answers: {
    send: ({ id, message, now }) => ({ session: now ? host.sessions[0] : host.change(id, { live: { queue: [message] } }) }),
    unqueue: ({ id }) => { host.change(id, { live: {} }); return { message: { text: "Then the docs" } }; },
  } });
  host.add("s1", { status: "running" }, { type: "user_message", text: "The code" });
  const app = await start(host);
  await openSession(app, "s1");
  await app.waitFor("id:agent-stop");
  await app.type("id:agent-follow-up", "Then the docs");
  await app.press("id:agent-send");
  await app.waitFor("id:agent-queued-0 >> text:Then the docs");
  expect(app.value("id:agent-follow-up")).toBe("");
  await app.press("id:agent-queued-edit-0");
  await app.waitUntil(() => app.value("id:agent-follow-up") === "Then the docs");
  expect(app.shows("id:agent-queued-0")).toBe(false);
  await app.type("id:agent-follow-up", "Then the docs, now");
  await app.keyboard.press("Control+Enter");
  await app.waitUntil(() => host.asks("send").some((one) => one.now === true));
});

test("@ finds a file and / one of the agent's commands", async () => {
  const host = fakeAgents({ live });
  host.add("s1", {}, { type: "user_message", text: "Hi" });
  const app = await start(host, { "WorkspaceHost.quickOpen": () => JSON.stringify({ matches: ["src/tides.ts", "src/main.ts"], paths: ["src/tides.ts", "src/main.ts"] }) });
  await openSession(app, "s1");
  await app.type("id:agent-follow-up", "/re");
  await app.waitFor("id:agent-suggestion-review");
  await app.keyboard.press("Enter");
  await app.wait(50);
  expect(app.value("id:agent-follow-up")).toBe("/review ");
  await app.type("id:agent-follow-up", "See @ti");
  await app.waitFor("id:agent-suggestion-src/tides.ts");
  await app.press("id:agent-suggestion-src/tides.ts");
  await app.wait(50);
  expect(app.value("id:agent-follow-up")).toBe("/review See @src/tides.ts ");
  await app.press("id:agent-send");
  await app.waitUntil(() => host.asks("send").length === 1);
  expect(host.asks("send")[0]!.message).toEqual({ text: "/review See @src/tides.ts", attachments: [{ kind: "file", name: "tides.ts", path: "src/tides.ts" }] });
});

const work: Body[] = [
  { type: "user_message", text: "Tidy the docs" },
  { type: "tool_call", id: "edit-readme", title: "Edit README.md", kind: "edit", status: "completed", locations: [`${root}/README.md`], diff: "--- a/README.md\n+++ b/README.md\n# Demo\nOld intro.\n\n---\n# Demo\nNew intro.\nSecond line.\n" },
  { type: "tool_call", id: "write-notes", title: "Write docs/notes.md", kind: "edit", status: "completed", locations: ["docs/notes.md"], diff: "--- a/docs/notes.md\n+++ b/docs/notes.md\n\n---\n# Notes\n" },
  { type: "tool_call", id: "remove-old", title: "Delete old.txt", kind: "delete", status: "completed", locations: ["old.txt"] },
  { type: "assistant_text", text: "I wrote [the notes](docs/notes.md).\n\n```sh\ncargo run -- --demo\n```\n\nMore at https://example.com/demo." },
  { type: "done", stop_reason: "end_turn" },
  { type: "user_message", text: "Now add a changelog" },
];

test("the changes open beside the conversation, where each one is kept or undone", async () => {
  const patch = "@@ -1,2 +1,3 @@\n # Demo\n-Old intro.\n+New intro.\n+Second line.\n";
  let files = [{ path: "README.md", change: "modified", additions: 2, deletions: 1, hunks: [{ id: "h1", line: 1, patch }] }];
  const host = fakeAgents({ answers: { review: () => ({ files }), settle: () => { files = []; return { files }; } } });
  host.add("s1", { title: "Tidy the docs" }, ...work);
  const app = await start(host);
  await openSession(app, "s1");
  await app.waitFor("id:agent-box-change-README.md");
  await app.press("id:agent-tab-changes");
  await app.waitFor("text:3 files changed");
  await app.waitFor("id:agent-hunk-diff-h1");
  expect(app.shows("id:agent-transcript")).toBe(true);
  // A file with nothing left to settle still shows what the agent did to it.
  await app.press("id:agent-change-toggle-docs/notes.md");
  await app.waitFor("id:agent-change-diff-write-notes");
  await app.press("id:agent-undo-README.md");
  await app.waitUntil(() => host.asks("settle").length === 1);
  expect(host.asks("settle")[0]).toMatchObject({ id: "s1", keep: false, path: "README.md" });
  await app.waitUntil(() => !app.shows("id:agent-hunk-diff-h1"));
});

test("the side column lists what the session made, and side questions stay out of the conversation", async () => {
  const asked: string[] = [];
  const host = fakeAgents({ answers: { send: ({ id, message }) => {
    host.push(id, { type: "user_message", text: message.text }, { type: "assistant_text", text: `Side follow-up: ${message.text}` });
    return { session: host.sessions.find((one) => one.id === id) };
  } } });
  host.add("s1", { title: "Tidy the docs" }, ...work);
  const app = await start(host, {
    "WorkspaceHost.agentSideQuestion": (id: string, text: string) => {
      asked.push(text);
      const copied = host.events[id]!.map((event) => event.body);
      return JSON.stringify(host.add("s3", { title: text, side_of: id, copied_seq: copied.length }, ...copied, { type: "user_message", text }, { type: "assistant_text", text: `Side answer: ${text}` }));
    },
  });
  await openSession(app, "s1");
  await app.waitFor("id:agent-side-column >> text:/example.com/");
  await app.press("id:agent-artifact-copy");
  await app.waitUntil(() => app.clipboard() === "cargo run -- --demo");

  await chooseIn(app, "id:agent-attach", "Side question");
  await app.waitFor("id:agent-aside");
  await app.type("id:agent-follow-up", "Which files changed?");
  await app.press("id:agent-send");
  await app.waitFor("id:agent-side-panel >> text:Side answer: Which files changed?");
  expect(asked).toEqual(["Which files changed?"]);
  expect(app.shows("id:agent-side-panel >> text:Tidy the docs")).toBe(false);
  await app.type("id:agent-side-follow-up", "And why?");
  await app.press("id:agent-side-send");
  await app.waitFor("id:agent-side-panel >> text:Side follow-up: And why?");
  expect(asked).toHaveLength(1);
  await app.press("id:agent-side-close");
  await app.waitUntil(() => !app.shows("id:agent-side-panel"));
  await app.press("id:agent-artifact-side-s3");
  await app.waitFor("id:agent-side-panel >> text:Side follow-up: And why?");
  expect(app.shows("id:agent-row-s3")).toBe(false);
});

test("a fork keeps what came before its message, and links to the session it is from", async () => {
  const forks: Array<[string, number]> = [];
  const host = fakeAgents();
  host.add("s1", { title: "Tidy the docs" }, ...work);
  const app = await start(host, {
    "WorkspaceHost.agentFork": (id: string, before: number) => {
      forks.push([id, before]);
      const copied = host.events[id]!.filter((event) => !before || event.seq < before).map((event) => event.body);
      return JSON.stringify(host.add("s2", { title: "Tidy the docs", status: "done", forked_from: id, copied_seq: copied.length }, ...copied, { type: "status", status: "done" }));
    },
  });
  await openSession(app, "s1");
  await app.press("id:agent-fork-from-7");
  await app.waitFor("id:agent-crumb-s1");
  expect(forks).toEqual([["s1", 7]]);
  await app.waitFor("id:agent-fork-point");
  await app.wait(50);
  expect(app.value("id:agent-follow-up")).toBe("Now add a changelog");
  await app.press("id:agent-crumb-s1");
  await app.waitUntil(() => !app.shows("id:agent-breadcrumb"));
  await app.press("id:agent-artifact-fork-s2");
  await app.waitFor("id:agent-breadcrumb");
  await app.press("id:agent-crumb-s1");
  // The list draws the forks as a tree, and a session folds its own.
  await app.waitFor("id:agent-tree-row-s2 >> id:agent-tree-guide-0");
  await app.press("id:agent-fold-s1");
  await app.waitUntil(() => !app.shows("id:agent-row-s2"));
  await app.waitFor("id:agent-folded-count-s1");
});

test("going back to a message says which files it puts back, and asks first", async () => {
  const host = fakeAgents({ answers: { restore: () => ({ files: ["README.md"], skipped: ["notes.md"] }) } });
  host.add("s1", { title: "Tidy the docs" }, ...work);
  const app = await start(host);
  await openSession(app, "s1");
  let button = 0;
  app.onDialog((dialog) => dialog.buttons[button]!);
  await app.press("id:agent-restore-7");
  await app.waitUntil(() => app.dialogs().length === 1);
  const said = JSON.stringify(app.dialogs()[0]);
  expect(said).toContain("README.md");
  expect(said).toContain("notes.md");
  expect(host.asks("restore")).toEqual([{ op: "restore", id: "s1", seq: 7, check: true }]);
  button = 1;
  await app.press("id:agent-restore-7");
  await app.waitUntil(() => host.asks("restore").length === 3);
  expect(host.asks("restore")[2]).toEqual({ op: "restore", id: "s1", seq: 7, check: false });
});

test("a turn that failed offers the next step", async () => {
  const host = fakeAgents({ answers: { retry: ({ id }) => ({ session: host.change(id, { status: "running", error: undefined }) }) } });
  const message = "The model is overloaded";
  host.add("s1", { error: message }, { type: "user_message", text: "Hi" }, { type: "error", message }, { type: "status", status: "error" });
  const app = await start(host);
  await openSession(app, "s1");
  await app.waitFor(`text:${message}`);
  expect(app.texts().filter((text) => text === message)).toHaveLength(1);
  await app.press("id:agent-retry");
  await app.waitUntil(() => host.asks("retry").length === 1);
});

test("finds words in the conversation, and a narrow pane keeps the facts on a page of their own", async () => {
  const host = fakeAgents();
  host.add("s1", { title: "Tidy the docs" }, ...work);
  const app = await start(host, {}, 760);
  await openSession(app, "s1");
  expect(app.shows("id:agent-side-column")).toBe(false);
  await app.press("id:agent-facts-toggle");
  await app.waitFor("id:agent-side-column");
  expect(app.shows("id:agent-transcript")).toBe(false);
  await app.press("id:agent-facts-toggle");
  await app.waitFor("id:agent-transcript");
  await chooseIn(app, "id:agent-session-more", "Find in conversation");
  await app.type("id:agent-find-input", "changelog");
  await app.waitFor("text:1/1");
  await app.type("id:agent-find-input", "nowhere");
  await app.waitFor("text:0/0");
});

/** Two saved workspaces on one host. `host`'s sessions are in the first; the other has none. */
async function startWithTwo(host: ReturnType<typeof fakeAgents>, more: Record<string, unknown> = {}) {
  const other = "/home/dev/other";
  const folders = openFolders(root, "dev@lab", []);
  const saved = { json: JSON.stringify({ workspaceRail: [root, other].map((path) => ({ name: path.split("/").at(-1), target: `dev@lab:${path}` })) }) };
  const errors: string[] = [];
  const app = await start(host, {
    "WindowHost.clientState": () => saved.json,
    "WindowHost.clientStateUpdate": (json: string) => (saved.json = json),
    ...folders.stubs,
    "WorkspaceHost.agentList": numbered((workspace: number) => (folders.at(workspace) === root ? host.stubs["WorkspaceHost.agentList"]() : "[]")),
    "WorkspaceHost.agentAttach": numbered((workspace: number, id: string, after: number) => {
      if (folders.at(workspace) !== root || !host.sessions.some((one) => one.id === id)) {
        errors.push(id);
        throw new Error(`no session ${id}`);
      }
      return host.stubs["WorkspaceHost.agentAttach"](id, after);
    }),
    ...more,
  });
  const go = async (name: string) => {
    await app.press(`id:workspace-list-open-${name}`);
    await app.waitUntil(() => app.accessibility(`id:workspace-list-open-${name}`)?.selected === true);
  };
  return { app, errors, go };
}

test("an open session shows its conversation again after a visit to another workspace", async () => {
  const host = fakeAgents();
  host.add("s1", { title: "Read the files" }, { type: "user_message", text: "Read the files" }, { type: "assistant_text", text: "They are read." });
  const { app, errors, go } = await startWithTwo(host);
  await openSession(app, "s1");
  await app.waitFor("text:They are read.");
  await go("other");
  await app.waitUntil(() => !app.shows("id:agent-session-view"));
  await go("project");
  await app.waitFor("id:block-agent-s1 >> id:agent-session-view");
  await app.waitFor("text:They are read.");
  expect(errors).toEqual([]);
});

test("several open sessions come back, also with another view in the sidebar, and one that ended meanwhile does not", async () => {
  const host = fakeAgents();
  for (const id of ["s1", "s2", "s3"]) host.add(id, {}, { type: "user_message", text: `Ask ${id}` }, { type: "assistant_text", text: `Answer ${id}` });
  const { app, errors, go } = await startWithTwo(host);
  for (const id of ["s1", "s2", "s3"]) {
    await app.press(`id:agent-row-${id}`);
    await app.waitFor(`text:Answer ${id}`);
  }
  await app.press("id:tab-explorer");
  await go("other");
  host.sessions.splice(host.sessions.findIndex((one) => one.id === "s3"), 1);
  await go("project");
  await app.waitFor("id:editor-tab-block:agent:s1");
  await app.waitFor("id:editor-tab-block:agent:s2");
  for (const id of ["s1", "s2"]) {
    await app.press(`id:editor-tab-block:agent:${id}`);
    await app.waitFor(`text:Answer ${id}`);
  }
  expect(app.shows("id:editor-tab-block:agent:s3")).toBe(false);
  expect(errors).toEqual([]);
});

/** The daemon's event stream, one answer for each thing a test sends. */
function eventStream() {
  const waiting: Array<{ agent_events?: AgentEvent[] } | Error> = [];
  let generation = 1;
  let wake = () => {};
  return {
    send(...next: typeof waiting) { waiting.push(...next); wake(); },
    next: async () => {
      if (!waiting.length && generation > 1) await new Promise<void>((resolve) => { wake = resolve; });
      const sent = waiting.shift();
      if (sent instanceof Error) throw sent;
      return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agents: ++generation, agent_events: sent?.agent_events ?? [] });
    },
  };
}

test("what an agent says while its open session loads again goes after what it said before", async () => {
  const host = fakeAgents();
  const stream = eventStream();
  host.add("s1", { title: "Read the files", status: "running" }, { type: "user_message", text: "Read the files" }, { type: "assistant_text", text: "The first half." });
  let slow = false;
  const { app } = await startWithTwo(host, {
    "WorkspaceHost.workspaceEventsNext": stream.next,
    "WorkspaceHost.agentAttach": async (id: string, after: number) => {
      const answer = host.stubs["WorkspaceHost.agentAttach"](id, after);
      if (slow) {
        // Said after the daemon wrote this answer, and here before it.
        host.push("s1", { type: "user_message", text: "And then?" });
        stream.send({ agent_events: host.events.s1!.slice(-1) });
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return answer;
    },
  });
  await openSession(app, "s1");
  await app.waitFor("text:The first half.");
  slow = true;
  stream.send(new Error("Disconnected from outpostd: outpostd closed the event stream"));
  await app.waitUntil(() => !slow, { timeout: 7000 });
  await app.waitFor("text:The first half.");
  await app.waitFor("text:And then?");
});

test("sessions side by side both go on where they were after the connection drops", async () => {
  const host = fakeAgents();
  const stream = eventStream();
  for (const id of ["s1", "s2"]) host.add(id, { status: "running" }, { type: "user_message", text: `Ask ${id}` });
  const { app } = await startWithTwo(host, { "WorkspaceHost.workspaceEventsNext": stream.next });
  await openSession(app, "s1");
  await app.rightClick("id:agent-row-s2");
  await app.chooseMenuItem("Open to the Side");
  await app.waitFor("text:Ask s1");
  await app.waitFor("text:Ask s2");
  for (const id of ["s1", "s2"]) host.push(id, { type: "assistant_text", text: `Said meanwhile ${id}` });
  stream.send(new Error("Disconnected from outpostd: outpostd closed the event stream"));
  await app.waitFor("text:Said meanwhile s2", { timeout: 7000 });
  await app.waitFor("text:Said meanwhile s1");
});
