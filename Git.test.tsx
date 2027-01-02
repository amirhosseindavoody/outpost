import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { colors } from "./src/theme";
import { modules } from "./src/testing/appModules";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PATCH = `diff --git a/src/main.rs b/src/main.rs
index 1111111..2222222 100644
--- a/src/main.rs
+++ b/src/main.rs
@@ -1 +1,2 @@
-fn main() {}
+fn main() {
+}
diff --git a/notes.md b/notes.md
new file mode 100644
--- /dev/null
+++ b/notes.md
@@ -0,0 +1 @@
+Later
`;

type Sent = { op: string } & Record<string, unknown>;

/** Opens the app on a repository; `replies` answers the requests `WorkspaceHost.git` gets. */
async function repository(replies: Record<string, (sent: Sent) => unknown> = {}, settings = "{}", more: Record<string, (...args: any[]) => unknown> = {}) {
  const sent: Sent[] = [];
  const config = { json: settings };
  const entries = [
    { path: "src/main.rs", staged: " ", unstaged: "M", original_path: null },
    { path: "notes.md", staged: "?", unstaged: "?", original_path: null },
  ];
  const state = { branch: "main" };
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.gitStatus": () => JSON.stringify({ repo: true, branch: state.branch, entries }),
        "WindowHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: config.json }),
        "WindowHost.clientConfigUpdate": (json: string) => {
          config.json = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json });
        },
        "WorkspaceHost.gitLog": () => JSON.stringify({
          entries: [{ sha: SHA, short_sha: SHA.slice(0, 7), summary: "Start", author: "Ada", date_unix: 1_700_000_000, refs: [] }],
          has_more: false,
        }),
        "WorkspaceHost.gitCommitShow": () => JSON.stringify({
          commit: { sha: SHA, short_sha: SHA.slice(0, 7), summary: "Start", author: "Ada", date_unix: 1_700_000_000, refs: [] },
          message: "Start\n\nThe first lines",
          files: [{ path: "src/main.rs", status: "A", original_path: null }],
        }),
        "WorkspaceHost.git": (json: string) => {
          const request: Sent = JSON.parse(json);
          sent.push(request);
          const reply = replies[request.op]?.(request) ?? {
            blame: { commits: [], lines: [] },
            repositories: { repositories: [{ folder: "", branch: state.branch, changed: 2 }] },
            branches: { current: state.branch, branches: [], truncated: false },
            patch: { patch: PATCH, omitted: [] },
          }[request.op];
          return JSON.stringify({ reply: { op: request.op, ...(reply as object) } });
        },
        ...more,
      },
    },
  });
  await app.waitFor("id:status-branch");
  return { app, sent, state, config, ops: (op: string) => sent.filter((request) => request.op === op) };
}

test("the status bar says who wrote the line and opens that commit", async () => {
  const { app, ops } = await repository({
    blame: () => ({
      commits: [{ sha: SHA, author: "Ada", date_unix: Math.floor(Date.now() / 1000) - 3 * 86_400, summary: "Start" }],
      lines: [{ start: 0, count: 1, commit: 0 }],
    }),
  });
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:status-blame");
  expect(app.texts()).toContain("Ada, 3 days ago");
  expect(app.accessibility("id:status-blame")?.label).toBe("Start (0123456)");
  // A saved file is blamed as it is on disk, so its text is not sent.
  await app.wait(900);
  expect(ops("blame")).toEqual([{ op: "blame", path: "src/main.rs" }]);

  await app.press("id:status-blame");
  await app.waitFor("id:git-history-message");
  expect(app.texts().some((text) => text.includes("The first lines"))).toBe(true);
});

test("the branch in the status bar opens a list to switch from", async () => {
  const branch = (name: string, kind: string, more = {}) => ({
    name, kind, sha: SHA, summary: "Work", date_unix: 0, is_current: false, elsewhere: false, ahead: 0, behind: 0, ...more,
  });
  const { app, ops, state } = await repository({
    branches: () => ({
      current: "main",
      truncated: false,
      branches: [branch("main", "local", { is_current: true }), branch("origin/feature", "remote")],
    }),
    switch: ({ name }) => {
      state.branch = String(name).replace("origin/", "");
      return { branch: state.branch };
    },
  });
  await app.press("id:status-branch");
  await app.waitFor("id:palette-branch-remote-origin/feature");
  await app.press("id:palette-branch-remote-origin/feature");
  await app.waitUntil(() => app.texts().includes("feature*"));
  expect(ops("switch")).toEqual([{ op: "switch", name: "origin/feature" }]);

  await app.press("id:status-branch");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "fix/typo");
  await app.waitFor("id:palette-branch-create");
  await app.press("id:palette-branch-create");
  await app.waitUntil(() => app.texts().includes("fix/typo*"));
  expect(ops("switch")[1]).toEqual({ op: "switch", name: "fix/typo", create: true });
});

test("every change shows in one tab, and a commit against the working tree in another", async () => {
  const { app, ops } = await repository();
  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-section-changes");
  await app.press("id:sc-open-changes-changes");
  await app.waitFor("id:changes-view");
  await app.waitFor("id:changes-file-notes.md");
  expect(app.shows("id:changes-file-src/main.rs")).toBe(true);
  expect(ops("patch")[0]).toEqual({ op: "patch", base: { kind: "index" }, target: { kind: "worktree" } });
  await app.waitUntil(() => app.texts().includes("Changes not staged"));

  await app.press("id:changes-open-src/main.rs");
  await app.waitUntil(() => app.shows("id:file-view"));
});

test("a commit can hold the ticked files instead of what is staged", async () => {
  const settings = JSON.stringify({ git: { commitWith: "ticked" } });
  const { app, ops } = await repository({ commit_paths: () => ({ sha: SHA }) }, settings);
  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-section-all");
  // A new file waits to be ticked.
  expect(app.accessibility("id:sc-tick-src/main.rs")?.checked).toBe("true");
  expect(app.accessibility("id:sc-tick-notes.md")?.checked).toBe("false");
  expect(app.shows("id:sc-section-staged")).toBe(false);

  await app.type("id:sc-commit-message", "Both");
  await app.press("id:sc-tick-notes.md");
  await app.press("id:sc-commit");
  await app.waitUntil(() => ops("commit_paths").length === 1);
  expect(ops("commit_paths")[0]).toEqual({ op: "commit_paths", message: "Both", paths: ["src/main.rs", "notes.md"] });
  await app.waitUntil(() => app.value("id:sc-commit-message") === "");

  // Unticking everything leaves nothing to commit.
  await app.type("id:sc-commit-message", "None");
  await app.press("id:sc-tick-src/main.rs");
  expect(app.accessibility("id:sc-commit")?.disabled).toBe(true);
});

test("a folder of several repositories shows one at a time and colors the files of all", async () => {
  const chosen: string[] = [];
  const entry = (path: string) => ({ path, staged: " ", unstaged: "M", original_path: null });
  const status = (folder: string) => JSON.stringify({ repo: true, branch: folder === "api" ? "main" : "next", entries: [entry(`${folder}/a.rs`)] });
  const { app } = await repository({
    repositories: () => ({ repositories: [{ folder: "api", branch: "main", changed: 1 }, { folder: "web", branch: "next", changed: 1 }] }),
  }, "{}", {
    "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "api", kind: "directory" }, { name: "web", kind: "directory" }] }),
    "WorkspaceHost.gitRepositories": (_folders: string[], shown: string) => { chosen.push(shown); },
    "WorkspaceHost.gitStatus": (folder?: string) => status(folder ?? (chosen[chosen.length - 1] || "api")),
  });
  await app.waitUntil(() => app.texts().includes("api: main*"));
  expect(app.spanStyle("id:entry-api >> text:api").color).toBe(app.spanStyle("id:entry-web >> text:web").color);
  expect(app.spanStyle("id:entry-web >> text:web").color.startsWith(colors.git.modified)).toBe(true);

  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-repository");
  expect(app.shows("id:sc-item-changes:file:api/a.rs")).toBe(true);
});

test("the branch tree shows a branch's own commits in the graph and switches", async () => {
  const revs: (string | null)[] = [];
  const branch = (name: string, kind: string, more = {}) => ({
    name, kind, sha: SHA, summary: "Work", date_unix: 0, is_current: false, elsewhere: false, ahead: 0, behind: 0, ...more,
  });
  const { app, ops } = await repository({
    branches: () => ({ current: "main", truncated: false, branches: [branch("main", "local", { is_current: true }), branch("fix/typo", "local")] }),
    switch: ({ name }) => ({ branch: name }),
  }, "{}", {
    "WorkspaceHost.gitGraph": (_limit: number, _skip: number, rev: string | null) => {
      revs.push(rev);
      return JSON.stringify({ rows: [], has_more: false });
    },
  });
  await app.press("id:tab-source-control");
  await app.waitFor("id:branch-tree-header");
  // The list is only read once it shows.
  expect(ops("branches").length).toBe(0);
  await app.press("id:branch-tree-header");
  await app.waitFor("id:branch-row-fix/typo");
  await app.press("id:branch-row-fix/typo");
  await app.waitUntil(() => revs[revs.length - 1] === "fix/typo");
  await app.press("id:git-graph-all");
  await app.waitUntil(() => revs[revs.length - 1] === null);

  await app.press("id:branch-switch-fix/typo");
  await app.waitUntil(() => ops("switch").length === 1);
  expect(ops("switch")[0]).toEqual({ op: "switch", name: "fix/typo" });
});
