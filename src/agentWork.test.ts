import { expect, test } from "nsh/test";
import { emptyTranscript, forkPointKey, itemsAfter, lastUserMessage, reduceAgentEvents, type AgentEvent } from "./agentTranscript";
import { agentArtifacts, allSessions, changedFiles, codeBlocks, diffCreatesFile, diffStats, sessionTree, webLinks, workspaceRelative, workspaceRootName } from "./agentWork";

function event(seq: number, body: AgentEvent["body"]): AgentEvent {
  return { seq, session_id: "s", body };
}

const root = "/home/dev/project";

// The tool calls the mock agent sends for a prompt with "make-changes", as the daemon stores them.
const work = reduceAgentEvents(emptyTranscript(), [
  event(1, { type: "user_message", text: "Tidy the docs" }),
  event(2, { type: "tool_call", id: "edit-readme", title: "Edit README.md", kind: "edit", status: "completed", locations: [`${root}/README.md`], diff: "--- a/README.md\n+++ b/README.md\n# Demo\nOld intro.\n\n---\n# Demo\nNew intro.\nSecond line.\n" }),
  event(3, { type: "tool_call", id: "write-notes", title: "Write docs/notes.md", kind: "edit", status: "completed", locations: ["docs/notes.md"], diff: "--- a/docs/notes.md\n+++ b/docs/notes.md\n\n---\n# Notes\n\nWritten by the mock agent.\n" }),
  event(4, { type: "tool_call", id: "remove-old", title: "Delete old.txt", kind: "delete", status: "completed", locations: ["old.txt"] }),
  event(5, { type: "tool_call", id: "denied", title: "Edit secret.txt", kind: "edit", status: "failed", locations: ["secret.txt"], diff: "-a\n+b" }),
  event(6, { type: "tool_call", id: "waiting", title: "Edit later.txt", kind: "edit", status: "pending", locations: ["later.txt"] }),
  event(7, { type: "tool_call", id: "read", title: "Read src/main.rs", kind: "read", status: "completed", locations: ["src/main.rs"] }),
  event(8, { type: "tool_call", id: "edit-readme-2", title: "Edit README.md", kind: "edit", status: "in_progress", locations: ["README.md"], diff: "--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n-x\n+y\n+z" }),
  event(9, { type: "assistant_text", text: "I wrote [the notes](docs/notes.md) and a [guide](https://example.com/guide).\n\n```sh\ncargo run -- --demo\n```\n\nMore at https://example.com/demo.\n\n```\ncargo run -- --demo\n```" }),
]);

test("changed files list each file once, with its status and line counts", () => {
  const files = changedFiles(work.items, root);
  expect(files.map((file) => [file.label, file.status, file.additions, file.deletions, file.edits.length])).toEqual([
    ["README.md", "modified", 4, 2, 2],
    ["docs/notes.md", "added", 3, 0, 1],
    ["old.txt", "deleted", 0, 0, 1],
  ]);
  expect(files[0]?.edits[1]?.running).toBe(true);
  expect(files[0]?.path).toBe(`${root}/README.md`);
});

test("a created file that is edited again stays new, and a deleted one stays deleted", () => {
  const items = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "tool_call", id: "w", title: "Write a.txt", kind: "edit", status: "completed", locations: ["a.txt"], diff: "+++ b/a.txt\n+one" }),
    event(2, { type: "tool_call", id: "e", title: "Edit a.txt", kind: "edit", status: "completed", locations: ["a.txt"], diff: "--- a/a.txt\n+++ b/a.txt\n-one\n+two" }),
    event(3, { type: "tool_call", id: "d", title: "Delete b.txt", kind: "delete", status: "completed", locations: ["b.txt"] }),
  ]).items;
  expect(changedFiles(items, root).map((file) => [file.label, file.status])).toEqual([["a.txt", "added"], ["b.txt", "deleted"]]);
});

test("a Codex file change without locations reads its paths from the diff", () => {
  const items = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "tool_call", id: "c", title: "Edit files", kind: "edit", status: "completed", diff: "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/src/b.rs b/src/b.rs\nnew file mode 100644\n--- /dev/null\n+++ b/src/b.rs\n@@ -0,0 +1 @@\n+c" }),
  ]).items;
  expect(changedFiles(items, root).map((file) => [file.label, file.status, file.additions])).toEqual([
    ["src/a.rs", "modified", 1],
    ["src/b.rs", "added", 1],
  ]);
});

test("diff helpers find new files and count lines", () => {
  expect(diffCreatesFile("+++ b/new.txt\n+hello")).toBe(true);
  expect(diffCreatesFile("--- a/x\n+++ b/x\n\n---\nnew text")).toBe(true);
  expect(diffCreatesFile("--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+a")).toBe(true);
  expect(diffCreatesFile("--- a/x\n+++ b/x\nold\n---\nnew")).toBe(false);
  expect(diffStats("--- a/x\n+++ b/x\na\nb\nc\n---\na\nB\nc")).toEqual({ additions: 1, deletions: 1 });
  expect(diffStats("--- a/x\n+++ b/x\n@@ -1,2 +1 @@\n-a\n-b\n+c")).toEqual({ additions: 1, deletions: 2 });
  expect(workspaceRelative("C:\\work\\project\\src\\a.ts", "C:\\work\\project")).toBe("src/a.ts");
  expect(workspaceRelative("./src/a.ts", root)).toBe("src/a.ts");
});

test("artifacts are created files, code blocks and web links, each once", () => {
  const artifacts = agentArtifacts(work.items, root);
  expect(artifacts.map((artifact) => artifact.kind === "file" ? `file ${artifact.label}`
    : artifact.kind === "code" ? `code ${artifact.language} ${artifact.code}`
    : `link ${artifact.label} ${artifact.url}`)).toEqual([
    "file docs/notes.md",
    "code sh cargo run -- --demo",
    "link guide https://example.com/guide",
    "link https://example.com/demo https://example.com/demo",
  ]);
});

test("code blocks and links ignore inline code and trailing punctuation", () => {
  expect(codeBlocks("Text\n~~~python title\nprint(1)\n~~~\n```\n\n```")).toEqual([{ language: "python", code: "print(1)" }]);
  expect(webLinks("See `https://not.this` and (https://example.org/a), then https://example.org/b.")).toEqual([
    { url: "https://example.org/a", label: "https://example.org/a" },
    { url: "https://example.org/b", label: "https://example.org/b" },
  ]);
});

test("side and fork views find their own rows by sequence number", () => {
  const items = reduceAgentEvents(emptyTranscript(), [
    event(1, { type: "user_message", text: "Main question" }),
    event(2, { type: "assistant_text", text: "Main answer" }),
    event(3, { type: "plan", entries: [{ content: "Plan", status: "pending" }] }),
    event(4, { type: "done" }),
    event(5, { type: "status", status: "running" }),
    event(6, { type: "user_message", text: "Side question" }),
    event(7, { type: "assistant_text", text: "Side answer" }),
  ]).items;
  expect(itemsAfter(items, 4).map((item) => item.kind === "user" || item.kind === "assistant" ? item.text : item.kind)).toEqual([
    "Side question",
    "Side answer",
  ]);
  expect(itemsAfter(items, undefined).length).toBe(items.length);
  expect(itemsAfter(items, 7)).toEqual([]);
  expect(forkPointKey(items, 4)).toBe("done:4");
  expect(forkPointKey(items, undefined)).toBe(null);
  expect(lastUserMessage(items)).toEqual({ seq: 6, text: "Side question" });
});

test("sessions show as a fork tree, with side questions left out", () => {
  const view = (id: string, updated: number, extra: { forked_from?: string; side_of?: string } = {}) =>
    ({ info: { id, created_ms: updated, updated_ms: updated, ...extra } });
  const rows = sessionTree([
    view("a", 1),
    view("b", 5),
    view("a2", 3, { forked_from: "a" }),
    view("a1", 2, { forked_from: "a" }),
    view("a1x", 4, { forked_from: "a1" }),
    view("orphan", 2, { forked_from: "closed" }),
    view("side", 9, { side_of: "a" }),
  ]);
  expect(rows.map((row) => `${row.view.info.id}:${row.depth}`)).toEqual(["b:0", "orphan:0", "a:0", "a1:1", "a1x:2", "a2:1"]);
  // Guide lines: a1 is not the last fork of a, so the line passes beside a1x.
  expect(rows.map((row) => [row.view.info.id, row.lines, row.last, row.forks])).toEqual([
    ["b", [], true, 0],
    ["orphan", [], true, 0],
    ["a", [], true, 2],
    ["a1", [], false, 1],
    ["a1x", [true], true, 0],
    ["a2", [], true, 0],
  ]);
  // A folded session hides every fork under it.
  const folded = sessionTree(rows.map((row) => row.view), new Set(["a"]));
  expect(folded.map((row) => `${row.view.info.id}:${row.folded}`)).toEqual(["b:false", "orphan:false", "a:true"]);
});

test("the list of all sessions has the waiting ones on top, then the workspaces by machine and name", () => {
  const view = (id: string, updated: number, extra: { forked_from?: string; side_of?: string; status?: string } = {}) =>
    ({ info: { id, created_ms: updated, updated_ms: updated, status: "idle", ...extra } });
  const place = (target: string, machine: string, ...sessions: ReturnType<typeof view>[]) => ({ target, name: target.split("/").pop()!, machine, sessions });
  const waiting = { status: "waiting_approval" };
  const all = allSessions(place("/dev/web", "", view("w1", 5, waiting)), [
    place("/dev/zeta", "", view("z1", 1)),
    place("/dev/api", "", view("a1", 1), view("a2", 3, { forked_from: "a1" }), view("aside", 4, { side_of: "a1", ...waiting })),
    place("lab:/srv/alpha", "lab", view("l1", 2, waiting), view("l2", 3, { forked_from: "l1" })),
    place("/dev/sides", "", view("s", 2, { side_of: "gone" })),
  ], new Set(["a1"]));
  expect(all.waiting.map((item) => [item.view.info.id, item.name, item.machine, item.current])).toEqual([["l1", "alpha", "lab", false], ["w1", "web", "", true]]);
  // The open workspace stays, and one with only side questions has nothing to show.
  expect(all.groups.map((group) => [group.name, group.current, group.count, group.rows.map((row) => `${row.view.info.id}:${row.depth}:${row.folded}`)])).toEqual([
    ["web", true, 1, []], ["api", false, 2, ["a1:0:true"]], ["zeta", false, 1, ["z1:0:false"]], ["alpha", false, 2, ["l2:0:false"]],
  ]);
  expect(workspaceRootName("/home/dev/api/")).toBe("api");
  expect(workspaceRootName("C:\\work\\site")).toBe("site");
  expect(workspaceRootName("/")).toBe("/");
});
