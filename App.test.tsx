import { expect, open, test } from "nsh/test";
import { logDecorations } from "./src/logHighlight";
import {
  applyTerminalModeSequence,
  createTerminalModeState,
  encodeMouseReport,
  parseTerminalLocation,
  terminalMouseReports,
  terminalLocationAt,
} from "./src/TerminalPane";
import { isMarkdownFile, markdownImageSize, resolveMarkdownTarget, toggleMarkdownTask } from "./src/MarkdownPreview";
import { pathBreadcrumbSegments } from "./src/FileEditor";
import { bulkCloseTargets, collectNodePanels, movePanelInGroup, splitPanelInLayout, syncEditorLayout } from "./src/dockLayout";
import { fileIconAsset } from "./src/fileIcons";
import { createNavigationHistory } from "./src/navigation";
import { formatEditorSearchStatus, previewReplacementText } from "./src/editorSearch";
import { groupSearchMatches, parseGlobList } from "./src/SearchPanel";
import { colors, darkColors } from "./src/theme";
import { duration, motion, parseAnimationStyle } from "./src/ui";
import { resolveEffectiveSettings } from "./src/settings";
import type { AgentEvent } from "./src/agentTranscript";
import type { LspInstallStatus } from "./src/workspaceEvents";

const root = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];

function modules() {
  const snapshot = (path: string, text: string) => JSON.stringify({ path, text, revision: 0, dirty: false, conflict: false, exists: true });
  const getBuffer = (path: string) => {
    if (path === "src/main.rs") return snapshot(path, "fn main() {}");
    if (path === "README.md") return snapshot(path, "# Outpost");
    throw new Error("binary files cannot be viewed");
  };
  return {
    "outpost-native": {
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root }),
      "WorkspaceHost.openTarget": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root }),
      "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [
        { name: "main.rs", kind: "file" },
        { name: "binary", kind: "file" },
      ] : root),
      "WorkspaceHost.bufferOpen": getBuffer,
      "WorkspaceHost.workspaceTrust": () => JSON.stringify({
        choice: "trusted", environment: "none", environment_path: null, applied: false,
      }),
      "WorkspaceHost.workspaceTrustSet": (choice: string) => JSON.stringify({
        choice, environment: "none", environment_path: null, applied: false,
      }),
      "WorkspaceHost.bufferDrafts": () => JSON.stringify({ paths: [] }),
      "WorkspaceHost.bufferRefresh": getBuffer,
      "WorkspaceHost.bufferReloadAs": (path: string, revision: number, encoding: string) => JSON.stringify({
        path, text: "", revision, dirty: false, conflict: false, exists: true,
        encoding, bom: false, eol: "lf", read_only: false, lossy: false,
      }),
      "WorkspaceHost.bufferSetFormat": (path: string, revision: number, encoding: string | null, bom: boolean | null, eol: string | null) => JSON.stringify({
        path, text: "", revision, dirty: true, conflict: false, exists: true,
        encoding: encoding || "utf-8", bom: bom === true, eol: eol || "lf", read_only: false, lossy: false,
      }),
      "WorkspaceHost.read": (path: string) => JSON.parse(getBuffer(path)).text,
      "WorkspaceHost.lspRequest": (_path: string, _language: string, revision: number) => JSON.stringify({ revision, servers: [] }),
      "WorkspaceHost.lspWorkspaceDiagnostics": () => JSON.stringify({ reports: [] }),
      "WorkspaceHost.lspResolve": (uri: string) => uri.replace(/^file:\/\/(?:localhost)?\/home\/dev\/project\//, ""),
      "WorkspaceHost.lspResolveMany": (urisJson: string) => JSON.stringify({
        paths: (JSON.parse(urisJson) as string[]).map((uri) =>
          uri.startsWith("file:///home/dev/project/")
            ? uri.replace(/^file:\/\/(?:localhost)?\/home\/dev\/project\//, "")
            : null),
      }),
      "WorkspaceHost.lspWorkspaceSymbols": () => JSON.stringify({ servers: [] }),
      "WorkspaceHost.lspPrepareRename": () => JSON.stringify({ can_rename: false, fallback: false, error: "Unsupported" }),
      "WorkspaceHost.lspRename": (_p: string, _l: string, revision: number) => JSON.stringify({ revision, servers: [] }),
      "WorkspaceHost.lspCodeActions": (_p: string, _l: string, revision: number) => JSON.stringify({ revision, servers: [] }),
      "WorkspaceHost.lspCodeActionResolve": (server: string, actionJson: string) => JSON.stringify({ server, action: JSON.parse(actionJson) }),
      "WorkspaceHost.lspExecuteCommand": () => JSON.stringify({ result: null, applied_files: [], buffers: [] }),
      "WorkspaceHost.lspWorkspaceEditPreview": () => JSON.stringify({ proposal_id: "edit-1", title: "Preview", files: [] }),
      "WorkspaceHost.lspWorkspaceEditApply": () => JSON.stringify({ proposal_id: "edit-1", applied_files: [], buffers: [] }),
      "WorkspaceHost.lspWorkspaceEditCancel": () => "",
      "WorkspaceHost.lspServerStatus": () => JSON.stringify({ servers: [] }),
      "WorkspaceHost.lspServerLogs": (server: string) => JSON.stringify({ server, entries: [] }),
      "WorkspaceHost.lspServerControl": () => JSON.stringify({ servers: [] }),
      "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: "{}" }),
      "WorkspaceHost.daemonConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: "{}" }),
      "WorkspaceHost.workspaceConfig": () => JSON.stringify({ path: "/home/dev/project/.outpost/settings.json", json: "{}" }),
      "WorkspaceHost.clientState": () => "{}",
      "WorkspaceHost.clientStateUpdate": (json: string) => json,
      "WorkspaceHost.gitCommit": () => {},
      "WorkspaceHost.gitPull": () => "Already up to date.",
      "WorkspaceHost.gitPush": () => "Everything up-to-date",
      "WorkspaceHost.gitDiff": (path: string) => JSON.stringify({
        path, old_text: "", new_text: "", old_exists: true, new_exists: true, binary: false, truncated: false,
      }),
      "WorkspaceHost.gitLog": () => JSON.stringify({ entries: [], has_more: false }),
      "WorkspaceHost.gitGraph": () => JSON.stringify({ rows: [], has_more: false }),
      "WorkspaceHost.gitCommitShow": () => JSON.stringify({
        commit: { sha: "abc", short_sha: "abc", summary: "", author: "", date_unix: 0, refs: [] },
        message: "",
        files: [],
      }),
      "WorkspaceHost.gitDiffBetween": (path: string) => JSON.stringify({
        path, old_text: "", new_text: "", old_exists: true, new_exists: true, binary: false, truncated: false,
      }),
      "WorkspaceHost.gitApplyHunk": () => {},
      "WorkspaceHost.gitConflictStages": (path: string) => JSON.stringify({
        path, conflicted: false, base: null, current: null, incoming: null, binary: false, truncated: false,
      }),
      "WorkspaceHost.gitWorktreeList": () => JSON.stringify({ worktrees: [] }),
      "WorkspaceHost.gitWorktreeAdd": () => JSON.stringify({ worktrees: [] }),
      "WorkspaceHost.gitWorktreeRemove": () => JSON.stringify({ worktrees: [] }),
      "WorkspaceHost.ptyList": () => "[]",
      // A null stand-in still installs a function (it returns null). The
      // structured manager treats that as "no sessions" and does not call
      // the real daemon. Tests of the terminal agent list open its tab.
      "WorkspaceHost.agentList": null,
      "WorkspaceHost.agentAttach": null,
      "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
      "WorkspaceHost.ptyExchange": () => JSON.stringify({ text: "", offset: 0, dropped: 0, eof: false, cwd: "/home/dev/project" }),
      "WorkspaceHost.ptyClose": () => {},
      "WorkspaceHost.ptyResolve": (_id: string, path: string) => path,
      "WorkspaceHost.workspaceSearchQuery": (
        searchId: string | null,
        _query: string,
        _limit: number,
        _caseSensitive: boolean,
        _wholeWord: boolean,
        _regex: boolean,
        _includeJson: string,
        _excludeJson: string,
        _respectIgnore: boolean,
      ): string | Promise<string> => JSON.stringify({ search_id: searchId, matches: [], truncated: false, canceled: false }),
      "WorkspaceHost.workspaceSearchCancel": (_searchId: string) => {},
      "WorkspaceHost.workspaceReplacePreview": (
        _query: string,
        _replacement: string,
        _caseSensitive: boolean,
        _wholeWord: boolean,
        _regex: boolean,
        _includeJson: string,
        _excludeJson: string,
        _respectIgnore: boolean,
        _filesJson: string | null,
        _knownRevisionsJson: string,
      ) => JSON.stringify({ proposal_id: "replace-1", files: [], total_matches: 0, truncated: false }),
      "WorkspaceHost.workspaceReplaceApply": (
        _proposalId: string,
        _knownRevisionsJson: string,
        _filesJson: string | null,
      ) => JSON.stringify({ proposal_id: "replace-1", applied_files: [], buffers: [] }),
      "WorkspaceHost.workspaceReplaceCancel": (_proposalId: string) => {},
      "WorkspaceHost.listPackages": () => JSON.stringify({ type: "packages", packages: [] }),
      "WorkspaceHost.setPackageEnabled": () => JSON.stringify({ type: "packages", packages: [] }),
      "WorkspaceHost.clientCommandPoll": () => JSON.stringify({ type: "client_commands", commands: [] }),
      "WorkspaceHost.clientCommandDone": () => {},
      // Without a daemon the app falls back to polling, as it does when the
      // native module cannot stream.
      "WorkspaceHost.ptyStreamNext": (): string => {
        throw new Error("no event stream in this test");
      },
      "WorkspaceHost.ptyStreamSend": () => {
        throw new Error("no event stream in this test");
      },
      "WorkspaceHost.ptyStreamClose": () => {},
      "WorkspaceHost.workspaceEventsNext": (): string => {
        throw new Error("no event stream in this test");
      },
    },
  };
}


/** Opens the menu `opener` shows, reads whether `label` is checked, and closes it. */
async function menuChecked(app: Awaited<ReturnType<typeof open>>, opener: string, label: string): Promise<boolean> {
  await app.press(opener);
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  const entry = app.menu()?.find((item) => item.label === label);
  await app.closeMenu();
  if (!entry) throw new Error(`no menu item ${label}`);
  return entry.checked === true;
}

/** Chooses `label` in the menu `opener` shows. */
async function chooseIn(app: Awaited<ReturnType<typeof open>>, opener: string, label: string) {
  await app.waitFor(opener);
  await app.press(opener);
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  await app.chooseMenuItem(label);
}

/** Opens the agents sidebar on the terminal agent list (the manager's Terminal tab). */
async function openTerminalAgents(app: Awaited<ReturnType<typeof open>>) {
  await app.press("id:tab-agents");
  await chooseIn(app, "id:agent-more", "Terminal agents");
}

test("shows files, text and Git changes that arrive from outside, without a refresh", async () => {
  const base = modules()["outpost-native"];
  const entry = (name: string, kind = "file") => ({ name, kind, ignored: false });
  let rootEntries = [entry("src", "directory"), entry("README.md")];
  let text = "one";
  let revision = 0;
  let gitEntries: unknown[] = [];
  let graphs = 0;
  let queued: unknown;
  const listed: string[][] = [];
  const app = await open("./App.tsx", {
    platform: "linux", width: 1100, height: 720,
    modules: {
      "outpost-native": {
        ...base,
        "WorkspaceHost.open": () => JSON.stringify({ target: "local", root: "/home/dev/project", entries: rootEntries }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "." ? rootEntries : [entry("main.rs")]),
        "WorkspaceHost.listMany": (paths: string[]) => {
          listed.push(paths);
          return JSON.stringify(paths.map((path) => ({ path, entries: path === "." ? rootEntries : [entry("main.rs")] })));
        },
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({ path, text, revision, dirty: false, conflict: false, exists: true }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({ path, text, revision, dirty: false, conflict: false, exists: true }),
        "WorkspaceHost.gitStatus": () => JSON.stringify({ repo: true, branch: "main", entries: gitEntries }),
        "WorkspaceHost.gitGraph": () => { graphs += 1; return JSON.stringify({ rows: [], has_more: false }); },
        "WorkspaceHost.workspaceEventsNext": async (lsp: number, ptys: number) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const files = queued;
          queued = undefined;
          return JSON.stringify({ lsp, ptys, commands: [], files, files_watched: true });
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("one");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");

  // Another program makes a file and rewrites the open one.
  const graphsBefore = graphs;
  rootEntries = [entry("src", "directory"), entry("README.md"), entry("made-outside.txt")];
  text = "two";
  revision = 1;
  gitEntries = [{ path: "README.md", staged: " ", unstaged: "M" }];
  listed.length = 0;
  queued = { files: ["README.md", "made-outside.txt"], folders: [""], git: false, rescan: false };
  await app.waitFor("id:entry-made-outside.txt");
  await app.waitUntil(() => app.value("id:file-view") === "two");
  await app.waitFor("text:main*");
  // Only the folder that changed is listed, and commits are not read again.
  expect(listed).toEqual([["."]]);
  expect(graphs).toBe(graphsBefore);

  // A commit from a terminal changes no file.
  gitEntries = [];
  queued = { files: [], folders: [], git: true, rescan: false };
  await app.waitUntil(() => app.shows("text:main"));
  await app.waitUntil(() => graphs > graphsBefore);
  expect(listed.length).toBe(1);

  // After lost notices everything shown is read again.
  queued = { files: [], folders: [], git: false, rescan: true };
  await app.waitUntil(() => listed.length === 2);
  expect(listed[1]).toEqual([".", "src"]);
});

test("browses folders and opens a daemon file", async () => {
  const app = await open("./App.tsx", { platform: "linux", width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  expect(app.texts()).toContain("dev@lab");
  expect(app.shows("id:entry-src/main.rs")).toBe(false);
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  // A tree: the opened folder's entries show below it, indented, and the root stays.
  expect(app.shows("id:entry-README.md")).toBe(true);
  expect(app.layout("id:entry-icon-src/main.rs")!.x).toBeGreaterThan(app.layout("id:entry-icon-src")!.x);
  expect(app.layout("id:entry-src/main.rs")!.y).toBeGreaterThan(app.layout("id:entry-src")!.y);
  expect(app.layout("id:entry-README.md")!.y).toBeGreaterThan(app.layout("id:entry-src/main.rs")!.y);
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  await app.waitFor("id:file-breadcrumbs");
  expect(app.texts()).toContain("src");
  expect(app.texts()).toContain("main.rs");
  expect(app.shows("id:editor-tab-dirty-src/main.rs")).toBe(false);
  expect(app.layout("id:file-breadcrumbs")!.y).toBeGreaterThanOrEqual(app.layout("id:editor-tab-src/main.rs")!.y + app.layout("id:editor-tab-src/main.rs")!.height);
  expect(app.spanStyle("id:breadcrumb-src >> text:src").color.startsWith(colors.muted)).toBe(true);
  expect(app.spanStyle("id:breadcrumb-current >> text:main.rs").color.startsWith(colors.foreground)).toBe(true);
  expect(app.value("id:file-view")).toBe("fn main() {}");
  // Pressing an open folder closes it.
  await app.press("id:entry-src");
  await app.waitUntil(() => !app.shows("id:entry-src/main.rs"));
  // A breadcrumb opens the tree down to its folder.
  await app.press("id:breadcrumb-src");
  await app.waitFor("id:entry-src/main.rs");
  await chooseIn(app, "id:explorer-view-options", "Collapse folders");
  await app.waitUntil(() => !app.shows("id:entry-src/main.rs"));
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  expect(app.value("id:file-view")).toBe("# Outpost");
  expect(pathBreadcrumbSegments("a/b/c.rs")).toEqual([
    { label: "a", folderPath: "a" },
    { label: "b", folderPath: "a/b" },
    { label: "c.rs", folderPath: null },
  ]);
  expect(pathBreadcrumbSegments("untitled:1")).toEqual([
    { label: "Untitled-1", folderPath: null },
  ]);
});

test("launches, reattaches, and ends daemon agent sessions", async () => {
  const daemonSessions = [{ id: "existing", agent: "Test Agent", command: "/usr/bin/test-agent" }];
  const exchanged: Array<[string, number]> = [];
  let connected = true;
  let reopened = 0;
  const stubs = modules()["outpost-native"];
  Object.assign(stubs, {
    "WorkspaceHost.open": () => { reopened++; connected = true; return stubsOpen(); },
    "WorkspaceHost.daemonConfig": () => JSON.stringify({ path: "/config", json: '{"agents":[{"name":"Test Agent","command":"test-agent"}]}' }),
    "WorkspaceHost.ptyList": () => JSON.stringify(daemonSessions),
    "WorkspaceHost.ptySpawn": (agent: string) => {
      const session = { id: "started", agent, command: "test-agent" };
      daemonSessions.push(session);
      return JSON.stringify(session);
    },
    "WorkspaceHost.ptyExchange": (id: string, offset: number) => {
      exchanged.push([id, offset]);
      if (!connected) throw new Error("Disconnected from outpostd: closed");
      return JSON.stringify({ text: offset ? "" : "agent output", offset: 12, dropped: 0, eof: false, cwd: "/home/dev/project" });
    },
    "WorkspaceHost.ptyClose": (id: string) => { daemonSessions.splice(daemonSessions.findIndex((session) => session.id === id), 1); },
  });
  const stubsOpen = modules()["outpost-native"]["WorkspaceHost.open"];
  const app = await open("./App.tsx", { platform: "linux", width: 1050, height: 700, modules: { "outpost-native": stubs } });
  await app.waitFor("id:tab-agents");
  await openTerminalAgents(app);
  await app.waitFor("id:agent-session-existing");
  expect(app.shows("id:agent-status-existing")).toBe(true);
  expect(app.texts().some((text) => text.includes("Running"))).toBe(true);
  expect(app.texts()).toContain("Terminal agents");
  expect(app.texts().some((text) => text.includes("/usr/bin/test-agent"))).toBe(true);
  await app.press("id:agent-session-existing");
  await app.waitFor("id:terminal-surface-existing");
  await app.waitUntil(() => exchanged.some(([id, offset]) => id === "existing" && offset === 12));
  connected = false;
  await app.waitUntil(() => reopened === 2);
  const exchangesBeforeResume = exchanged.length;
  await app.waitUntil(() => exchanged.length > exchangesBeforeResume);
  expect(exchanged[exchangesBeforeResume]).toEqual(["existing", 12]);
  await app.press("id:new-agent");
  await app.waitFor("id:start-agent-Test Agent");
  await app.press("id:start-agent-Test Agent");
  await app.waitFor("id:terminal-surface-started");
  await app.press("id:close-agent-started");
  await app.waitUntil(() => daemonSessions.length === 1);
  await app.press("id:close-agent-existing");
  await app.waitFor("id:agents-empty");
  expect(app.shows("id:agents-empty-icon")).toBe(true);
  expect(app.shows("id:start-agent-Test Agent")).toBe(true);
  await app.press("id:start-agent-Test Agent");
  await app.waitUntil(() => daemonSessions.length === 1);
  await app.waitFor("id:agent-session-started");
  await chooseIn(app, "id:agents-more", "Configure agents");
  await app.waitFor("id:settings-daemon-agents");
});

test("keeps the previous file open if another file cannot be read", async () => {
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  await app.press("id:entry-src/binary");
  await app.waitFor("id:workspace-error");
  expect(app.texts()).toContain("binary files cannot be viewed");
  expect(app.value("id:file-view")).toBe("fn main() {}");
});

test("keeps PTYs in tabs and follows the selected shell directory", async () => {
  const stubs = modules();
  let nextId = 0;
  const closed: string[] = [];
  const dimensions = new Map<string, [number, number]>();
  const terminalModules = {
    ...stubs["outpost-native"],
    "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: String(++nextId), command: "/bin/bash", agent: null }),
    "WorkspaceHost.ptyExchange": (id: string, offset: number, _input: string, rows: number, cols: number) => {
      if (rows && cols) dimensions.set(id, [rows, cols]);
      const cwd = "/home/dev/project" + (id === "1" ? "/src" : "");
      return JSON.stringify({ cwd, text: "", offset, dropped: 0, eof: false });
    },
    "WorkspaceHost.ptyClose": (id: string) => { closed.push(id); },
  };
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: { "outpost-native": terminalModules } });
  await app.waitFor("id:entry-src");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  expect(app.texts()).toContain("src");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-2");
  await app.waitFor("id:entry-README.md");
  await app.waitUntil(() => dimensions.has("2"));
  const initial = dimensions.get("2");
  await app.setViewport(900, 600);
  await app.waitUntil(() => dimensions.get("2") !== initial);
  await app.press("id:terminal-tab-1");
  await app.waitFor("id:entry-src/main.rs");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:close-terminal-1");
  await app.waitFor("id:entry-README.md");
  expect(closed).toEqual(["1"]);
});

test("uses OSC title and OSC 7 directory ahead of the tracked cwd", async () => {
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number) => JSON.stringify({
          text: offset ? "" : "\x1b]0;build job\x07\x1b]7;file://host/home/dev/project/src\x07",
          offset: 64,
          dropped: 0,
          eof: false,
          cwd: "/home/dev/project",
        }),
      },
    },
  });
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-tab-label-1");
  await app.waitUntil(() => app.texts().includes("build job"));
  await app.waitFor("id:entry-src/main.rs");
  expect(app.texts().some((text) => text.includes("\x1b]0;"))).toBe(false);
});

test("searches scrollback, captures keys, holds output, restarts, and restores text", async () => {
  const stubs = modules();
  let stateJson = "{}";
  let nextId = 0;
  let extra = "";
  let endFirst = false;
  const inputs: string[] = [];
  const closed: string[] = [];
  const shellText = () => `alpha\r\nbeta alpha\r\n${extra}`;
  const liveModules = () => ({
    "outpost-native": {
      ...stubs["outpost-native"],
      "WorkspaceHost.clientState": () => stateJson,
      "WorkspaceHost.clientStateUpdate": (json: string) => {
        stateJson = json;
        return json;
      },
      "WorkspaceHost.ptyList": () => "[]",
      "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: String(++nextId), command: "/bin/bash", agent: null }),
      "WorkspaceHost.ptyClose": (id: string) => { closed.push(id); },
      "WorkspaceHost.ptyExchange": (id: string, offset: number, input: string) => {
        if (input) inputs.push(input);
        const full = shellText();
        return JSON.stringify({
          text: full.slice(Math.min(offset, full.length)),
          offset: full.length,
          dropped: 0,
          eof: endFirst && id === "1",
          cwd: "/home/dev/project",
        });
      },
    },
  });
  const app = await open("./App.tsx", { platform: "linux", width: 1100, height: 760, modules: liveModules() });
  await app.press("id:new-terminal");
  await app.waitFor("text:alpha");
  await chooseIn(app, "id:terminal-more", "Find in scrollback");
  await app.waitFor("id:terminal-find-query-1");
  await app.type("id:terminal-find-query-1", "alpha");
  await app.waitUntil(() => app.texts().some((text) => text.includes("1 of 2: alpha")));
  await app.press("id:terminal-find-next-1");
  await app.waitUntil(() => app.texts().some((text) => text.includes("2 of 2: beta alpha")));

  await chooseIn(app, "id:terminal-more", "Hold output");
  await app.waitFor("text:Holding output");
  extra = "held-line\r\n";
  await app.waitFor("text:Holding 1 line");
  expect(app.texts().includes("held-line")).toBe(false);
  await app.press("id:terminal-follow-1");
  await app.waitFor("text:held-line");

  await chooseIn(app, "id:terminal-more", "Send selected line");
  await app.wait(100);
  expect(inputs.some((input) => input.includes("held-line"))).toBe(true);

  await chooseIn(app, "id:terminal-more", "Send every key to the shell");
  await app.waitFor("text:Keyboard capture. Press Escape to release.");
  await app.keyboard.press("mod+p");
  expect(app.shows("id:command-palette")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().some((text) => text.includes("Keyboard capture")));
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-palette");
  await app.press("id:close-palette");

  await app.waitUntil(() => stateJson.includes("held-line"));
  const saved = stateJson;
  endFirst = true;
  await app.waitFor("id:terminal-restart-1");
  await app.press("id:terminal-restart-1");
  await app.waitFor("id:terminal-tab-2");
  expect(app.shows("id:terminal-tab-1")).toBe(false);
  expect(closed).toContain("1");

  const restored = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => saved,
        "WorkspaceHost.clientStateUpdate": (json: string) => json,
        "WorkspaceHost.ptyList": () => "[]",
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "restored", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": () => JSON.stringify({ text: "", offset: 1, dropped: 0, eof: false, cwd: "/home/dev/project" }),
        "WorkspaceHost.ptyClose": () => {},
      },
    },
  });
  await restored.waitFor("text:Previous shell ended.");
  await restored.waitFor("text:held-line");
});

test("offers a program's resume command in the shell that replaces a lost one", async () => {
  const stubs = modules();
  let stateJson = "{}";
  const first = await open("./App.tsx", {
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => { stateJson = json; return json; },
        "WorkspaceHost.ptyList": () => "[]",
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number) => JSON.stringify({
          text: offset ? "" : "agent started\r\n\x1b]7577;claude --resume 42\x07",
          offset: 64,
          dropped: 0,
          eof: false,
          cwd: "/home/dev/project/app",
        }),
      },
    },
  });
  await first.press("id:new-terminal");
  await first.waitFor("text:agent started");
  await first.waitUntil(() => stateJson.includes("claude --resume 42"));
  expect(first.shows("id:terminal-resume-1")).toBe(false);
  const saved = stateJson;
  const inputs: string[] = [];
  const restored = await open("./App.tsx", {
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => saved,
        "WorkspaceHost.clientStateUpdate": (json: string) => json,
        "WorkspaceHost.ptyList": () => "[]",
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "restored", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, _offset: number, input: string) => {
          if (input) inputs.push(input);
          return JSON.stringify({ text: "", offset: 1, dropped: 0, eof: false, cwd: "/home/dev/project" });
        },
        "WorkspaceHost.ptyClose": () => {},
      },
    },
  });
  await restored.waitFor("id:terminal-resume-restored");
  await restored.waitFor("text:claude --resume 42");
  expect(inputs.some((input) => input.includes("claude"))).toBe(false);
  await restored.press("id:terminal-resume-run-restored");
  await restored.waitUntil(() => inputs.some((input) => input.includes("claude --resume 42\r")));
  expect(inputs.find((input) => input.includes("claude"))).toBe("cd -- '/home/dev/project/app' && claude --resume 42\r");
  expect(restored.shows("id:terminal-resume-restored")).toBe(false);
});

test("recognizes a path and its one-based location at the clicked column", async () => {
  const log = 'error: "some folder/main.rs":28:9: details';
  expect(terminalLocationAt(log, 16)).toEqual({ path: "some folder/main.rs", line: 28, column: 9 });
  expect(parseTerminalLocation("[./src/lib.rs:2:7]")).toEqual({ path: "./src/lib.rs", line: 2, column: 7 });
  expect(parseTerminalLocation("https://example.org/file:1")).toBe(undefined);
  expect(parseTerminalLocation("src/main.rs(14,3)")).toEqual({ path: "src/main.rs", line: 14, column: 3 });
  expect(parseTerminalLocation("src/main.rs(14)")).toEqual({ path: "src/main.rs", line: 14, column: undefined });
  expect(parseTerminalLocation("src/lib.rs#L42")).toEqual({ path: "src/lib.rs", line: 42, column: undefined });
  expect(parseTerminalLocation("src/lib.rs#L42C9")).toEqual({ path: "src/lib.rs", line: 42, column: 9 });
  expect(parseTerminalLocation("file:///home/dev/project/src/main.rs:12:4")).toEqual({
    path: "/home/dev/project/src/main.rs",
    line: 12,
    column: 4,
  });
  expect(parseTerminalLocation("See README.md.".slice(4))).toEqual({ path: "README.md", line: undefined, column: undefined });
  expect(parseTerminalLocation("(src/main.rs:4:2)")).toEqual({ path: "src/main.rs", line: 4, column: 2 });
  expect(terminalLocationAt('at src/main.rs(9,2) and "other dir/lib.rs#L7C3"', 5)).toEqual({
    path: "src/main.rs",
    line: 9,
    column: 2,
  });

  // Verify live Ctrl+click on terminal text resolves through ptyResolve and opens the target file.
  const stubs = modules();
  const resolved: string[] = [];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number) =>
          JSON.stringify({
            text: offset ? "" : "\x1b[?1049herror at src/main.rs(7,3)\r\n",
            offset: 32,
            dropped: 0,
            eof: false,
            cwd: "/home/dev/project",
          }),
        "WorkspaceHost.ptyResolve": (_id: string, path: string) => {
          resolved.push(path);
          return path;
        },
      },
    },
  });
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-mouse-overlay-1");
  await app.waitFor("text:error at src/main.rs(7,3)");
  const surface = app.layout("id:terminal-mouse-overlay-1")!;
  const lineLayout = app.layout("text:error at src/main.rs(7,3)")!;
  await app.keyboard.down("ctrl");
  await app.press("id:terminal-mouse-overlay-1", {
    position: {
      x: 110,
      y: Math.max(4, lineLayout.y - surface.y + Math.round(lineLayout.height * 0.5)),
    },
  });
  await app.keyboard.up("ctrl");
  await app.waitFor("id:file-view");
  expect(resolved).toEqual(["src/main.rs"]);
  expect(app.value("id:file-view")).toBe("fn main() {}");
});

test("supports terminal splits, placement, MRU tab selection, and scrollback restore", async () => {
  const stubs = modules();
  let nextId = 0;
  let stateJson = "{}";
  const sessions: Array<{ id: string; command: string; agent: string | null }> = [];
  const history = new Map<string, string>();

  const makeModules = () => ({
    "outpost-native": {
      ...stubs["outpost-native"],
      "WorkspaceHost.clientState": () => stateJson,
      "WorkspaceHost.clientStateUpdate": (json: string) => {
        stateJson = json;
        return json;
      },
      "WorkspaceHost.ptyList": () => JSON.stringify(sessions),
      "WorkspaceHost.ptySpawn": () => {
        const session = { id: String(++nextId), command: "/bin/bash", agent: null };
        sessions.push(session);
        history.set(session.id, `shell-${session.id}-line-1\r\nshell-${session.id}-line-2\r\n`);
        return JSON.stringify(session);
      },
      "WorkspaceHost.ptyExchange": (id: string, offset: number) => {
        const full = history.get(id) ?? "";
        const text = full.slice(offset);
        return JSON.stringify({
          text,
          offset: full.length,
          dropped: 0,
          eof: false,
          cwd: id === "1" ? "/home/dev/project/src" : "/home/dev/project",
        });
      },
      "WorkspaceHost.ptyClose": (id: string) => {
        const idx = sessions.findIndex((item) => item.id === id);
        if (idx >= 0) sessions.splice(idx, 1);
      },
    },
  });

  const app = await open("./App.tsx", { platform: "linux", width: 1050, height: 700, modules: makeModules() });
  await app.waitFor("id:entry-src");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-2");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-3");

  // Focus tab 1 then switch to tab 2; closing tab 2 picks MRU tab 1 (not tab 3).
  await app.press("id:terminal-tab-1");
  await app.press("id:terminal-tab-2");
  await app.press("id:close-terminal-2");
  expect(app.accessibility("id:terminal-tab-1")?.selected).toBe(true);

  // Split down creates a stacked second pane and persists axis + pane placement.
  await chooseIn(app, "id:terminal-more", "Split down");
  await app.waitFor("id:terminal-pane-1");
  await app.waitFor("id:terminal-surface-4");
  const top = app.layout("id:terminal-pane-0")!;
  const bottom = app.layout("id:terminal-pane-1")!;
  expect(bottom.y).toBeGreaterThan(top.y);

  // Switch to split-right (side by side) and move the active tab across splits.
  await chooseIn(app, "id:terminal-more", "Split right");
  await app.waitFor("id:terminal-surface-5");
  const left = app.layout("id:terminal-pane-0")!;
  const right = app.layout("id:terminal-pane-1")!;
  expect(right.x).toBeGreaterThan(left.x);
  await chooseIn(app, "id:terminal-more", "Move to the other split");

  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"]?.terminals;
    return saved?.panes?.length === 2 && saved?.axis === "row";
  });

  // Restart the app and confirm splits + PTY scrollback restore cleanly.
  const reopened = await open("./App.tsx", { platform: "linux", width: 1050, height: 700, modules: makeModules() });
  await reopened.waitFor("id:terminal-pane-1");
  await reopened.waitFor("id:terminal-surface-1");
  await reopened.waitFor("text:shell-1-line-2");
});

test("tracks TUI alternate screen, synchronized updates, and mouse reporting", async () => {
  const stubs = modules();
  const sentInputs: string[] = [];
  let frameSent = false;

  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
          if (input) sentInputs.push(input);
          if (!frameSent) {
            frameSent = true;
            return JSON.stringify({
              text: "\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2026hTUI Header\x1b[?2026l",
              offset: 60,
              dropped: 0,
              eof: false,
              cwd: "/home/dev/project",
            });
          }
          return JSON.stringify({ text: "", offset, dropped: 0, eof: false, cwd: "/home/dev/project" });
        },
      },
    },
  });

  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-mouse-overlay-1");
  await app.waitFor("text:TUI Header");

  await app.press("id:terminal-mouse-overlay-1", { position: { x: 24, y: 24 } });
  await app.rightClick("id:terminal-mouse-overlay-1");
  await app.waitUntil(() => sentInputs.some((chunk) => chunk.includes("\x1b[<0;")) && sentInputs.some((chunk) => chunk.includes("\x1b[<2;")));

  // A left drag reports one press and one release (motion needs a real host; the
  // XTEST check in the PR covers it).
  sentInputs.length = 0;
  await app.drag("id:terminal-mouse-overlay-1", { x: 60 });
  await app.wait(200);
  const reports = sentInputs.join("").match(/\x1b\[<\d+;\d+;\d+[Mm]/g) ?? [];
  const kinds = reports.map((report) => report.replace(/^\x1b\[<(\d+);\d+;\d+([Mm])$/, "$1$2"));
  expect(kinds[0]).toBe("0M");
  expect(kinds.at(-1)).toBe("0m");
  expect(kinds.filter((kind) => kind === "0M").length).toBe(1);
  expect(kinds.filter((kind) => kind === "0m").length).toBe(1);

  await chooseIn(app, "id:terminal-more", "Select text in full-screen programs");
  await app.waitUntil(() => !app.shows("id:terminal-mouse-overlay-1"));
  // Selecting text on the alternate screen still keeps drags off the scrollbar.
  expect(app.shows("id:terminal-scrollbar-guard-1")).toBe(true);
  const reportsBefore = sentInputs.length;
  await app.drag("id:terminal-scrollbar-guard-1", { y: -60 });
  expect(sentInputs.length).toBe(reportsBefore);
  await chooseIn(app, "id:terminal-more", "Select text in full-screen programs");
  await app.waitFor("id:terminal-mouse-overlay-1");
  expect(app.shows("id:terminal-scrollbar-guard-1")).toBe(false);

  // Verify ANSI mode parsing and mouse encoding variants (SGR, UTF-8, X10, wheel, RIS).
  const modeState = createTerminalModeState();
  applyTerminalModeSequence(modeState, "\x1b[?1;1049;1003;1006h");
  expect(modeState).toMatchObject({ appCursor: true, altScreen: true, mouseMode: 1003, mouseEncoding: "sgr" });
  expect(encodeMouseReport("sgr", 64, 12, 5, false)).toBe("\x1b[<64;12;5M");
  expect(encodeMouseReport("sgr", 0, 12, 5, true)).toBe("\x1b[<0;12;5m");
  expect(encodeMouseReport("x10", 0, 1, 1, false)).toBe("\x1b[M !!");
  expect(encodeMouseReport("x10", 0, 250, 1, false)).toBe("");
  expect(encodeMouseReport("utf8", 0, 230, 10, true)).toBe(
    `\x1b[M${String.fromCodePoint(35, 32 + 230, 32 + 10)}`,
  );
  applyTerminalModeSequence(modeState, "\x1bc");
  expect(modeState).toEqual(createTerminalModeState());
});

test("reports held middle and right buttons to a TUI", () => {
  const codes = (result: { reports: Array<{ code: number; release: boolean; motion: boolean }> }) =>
    result.reports.map((report) => `${report.code}${report.motion ? "~" : report.release ? "m" : "M"}`);
  // Left: press, drag with button-event tracking, release.
  let step = terminalMouseReports(1002, null, { kind: "down", button: 0 });
  expect(codes(step)).toEqual(["0M"]);
  step = terminalMouseReports(1002, step.held, { kind: "move", pressed: 0 });
  expect(codes(step)).toEqual(["0~"]);
  step = terminalMouseReports(1002, step.held, { kind: "up", button: 0 });
  expect(codes(step)).toEqual(["0m"]);
  expect(step.held).toBe(null);
  // Middle has no press event: its first motion reports the press, then drags.
  step = terminalMouseReports(1002, null, { kind: "move", pressed: 1 });
  expect(codes(step)).toEqual(["1M", "1~"]);
  step = terminalMouseReports(1002, step.held, { kind: "move", pressed: 1 });
  expect(codes(step)).toEqual(["1~"]);
  step = terminalMouseReports(1002, step.held, { kind: "up", button: 1 });
  expect(codes(step)).toEqual(["1m"]);
  // A middle click without motion reports press and release together.
  expect(codes(terminalMouseReports(1000, null, { kind: "up", button: 1 }))).toEqual(["1M", "1m"]);
  // Right goes down with its context menu event and stays held until release.
  step = terminalMouseReports(1003, null, { kind: "down", button: 2 });
  expect(codes(step)).toEqual(["2M"]);
  step = terminalMouseReports(1003, step.held, { kind: "move", pressed: 2 });
  expect(codes(step)).toEqual(["2~"]);
  step = terminalMouseReports(1003, step.held, { kind: "up", button: 2 });
  expect(codes(step)).toEqual(["2m"]);
  // Any-event tracking reports motion with no button as code 3; plain clicks report no motion.
  expect(codes(terminalMouseReports(1003, null, { kind: "move", pressed: null }))).toEqual(["3~"]);
  expect(codes(terminalMouseReports(1000, null, { kind: "move", pressed: null }))).toEqual([]);
  // A new press first releases a button still held; a primary release without a press is dropped.
  expect(codes(terminalMouseReports(1000, 1, { kind: "down", button: 0 }))).toEqual(["1m", "0M"]);
  expect(codes(terminalMouseReports(1000, null, { kind: "up", button: 0 }))).toEqual([]);
});

test("asks before replacing a running SSH daemon", async () => {
  const attempts: boolean[] = [];
  const stubs = modules();
  const upgraded = stubs["outpost-native"]["WorkspaceHost.open"];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": (approved: boolean) => {
          attempts.push(approved);
          return approved ? upgraded() : JSON.stringify({ upgrade: { host: "dev@lab", pid: 123, version: "outpostd 0.1.0" } });
        },
      },
    },
  });
  await app.waitFor("id:remote-upgrade");
  expect(attempts).toEqual([false]);
  await app.press("id:cancel-remote-upgrade");
  await app.waitFor("id:retry-connection");
  expect(attempts).toEqual([false]);
  await app.press("id:retry-connection");
  await app.waitFor("id:remote-upgrade");
  await app.press("id:confirm-remote-upgrade");
  await app.waitFor("id:entry-README.md");
  expect(attempts).toEqual([false, false, true]);
});

test("checkpoints editor input, saves it, and reloads a clean external change", async () => {
  const stubs = modules();
  type Buffer = { path: string; text: string; revision: number; dirty: boolean; conflict: boolean; exists: boolean };
  let buffer: Buffer = { path: "README.md", text: "# Outpost", revision: 0, dirty: false, conflict: false, exists: true };
  let disk = buffer.text;
  const edits: number[] = [];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.read": () => disk,
        "WorkspaceHost.bufferOpen": () => JSON.stringify(buffer),
        "WorkspaceHost.bufferEdit": (_path: string, revision: number, text: string) => {
          edits.push(revision);
          buffer = { ...buffer, text, revision: revision + 1, dirty: text !== disk };
          return JSON.stringify(buffer);
        },
        "WorkspaceHost.bufferSave": (_path: string, revision: number) => {
          if (revision !== buffer.revision) throw new Error("wrong revision");
          disk = buffer.text;
          buffer = { ...buffer, dirty: false };
          return JSON.stringify(buffer);
        },
        "WorkspaceHost.bufferRefresh": (_path: string, action: string) => {
          if (action === "reload" || (!buffer.dirty && disk !== buffer.text)) buffer = { ...buffer, text: disk, revision: buffer.revision + 1, conflict: false, dirty: false };
          return JSON.stringify(buffer);
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.type("id:file-view", " updated");
  await app.waitFor("id:editor-tab-dirty-README.md");
  await app.waitUntil(() => edits.length > 0);
  expect(edits[0]).toBe(0);
  await chooseIn(app, "id:tab-actions", "Save");
  await app.waitUntil(() => !app.shows("id:editor-tab-dirty-README.md"));
  expect(disk).toBe(" updated# Outpost");
  disk = "Replaced by an external editor";
  await app.waitUntil(() => app.value("id:file-view") === disk);
  await app.type("id:file-view", "draft ");
  await app.waitUntil(() => buffer.dirty);
  disk = "Another external change";
  buffer = { ...buffer, conflict: true };
  await app.waitFor("id:file-conflict");
  await app.press("id:compare-conflict");
  await app.waitFor("id:conflict-diff-view");
  expect(app.texts()).toContain("Comparing Disk vs Draft");
  await app.press("id:conflict-compare-layout");
  await app.waitUntil(() => app.texts().includes("Unified"));
  await app.press("id:reload-file");
  await app.waitUntil(() => !app.shows("id:conflict-diff-view") && app.value("id:file-view") === disk);
});

test("creates, recovers, promotes, and persists pathless untitled buffers", async () => {
  const stubs = modules();
  const drafts = new Map<string, { text: string; revision: number }>();
  const savedFiles = new Map<string, string>([
    ["README.md", "# Outpost"],
    ["src/main.rs", "fn main() {}"],
  ]);
  const snapshot = (path: string) => {
    if (path.startsWith("untitled:")) {
      const entry = drafts.get(path);
      return JSON.stringify({
        path,
        text: entry?.text ?? "",
        revision: entry?.revision ?? 0,
        dirty: Boolean(entry?.text.length),
        conflict: false,
        exists: false,
      });
    }
    const disk = savedFiles.get(path);
    if (disk !== undefined) {
      return JSON.stringify({ path, text: disk, revision: 0, dirty: false, conflict: false, exists: true });
    }
    const entry = drafts.get(path);
    return JSON.stringify({
      path,
      text: entry?.text ?? "",
      revision: entry?.revision ?? 0,
      dirty: Boolean(entry),
      conflict: false,
      exists: false,
    });
  };

  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": snapshot,
        "WorkspaceHost.bufferDrafts": () => JSON.stringify({ paths: [...drafts.keys()].sort() }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          const nextRev = revision + 1;
          if (text.length || !path.startsWith("untitled:")) drafts.set(path, { text, revision: nextRev });
          else drafts.delete(path);
          return JSON.stringify({ path, text, revision: nextRev, dirty: text.length > 0, conflict: false, exists: savedFiles.has(path) });
        },
        "WorkspaceHost.bufferSave": (path: string, revision: number) => {
          if (path.startsWith("untitled:")) throw new Error("choose a file path before saving an untitled buffer");
          const entry = drafts.get(path);
          const content = entry?.text ?? savedFiles.get(path) ?? "";
          savedFiles.set(path, content);
          drafts.delete(path);
          return JSON.stringify({ path, text: content, revision, dirty: false, conflict: false, exists: true });
        },
        "WorkspaceHost.bufferRefresh": (path: string, action: string) => {
          if (action === "reload" && path.startsWith("untitled:")) {
            drafts.delete(path);
            return JSON.stringify({ path, text: "", revision: 2, dirty: false, conflict: false, exists: false });
          }
          return snapshot(path);
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  await app.press("id:new-untitled");
  await app.waitFor("id:editor-tab-untitled:1");
  await app.waitUntil(() => app.texts().includes("Untitled-1"));
  await app.paste("id:file-view", { text: "scratch one" });
  await app.waitUntil(() => drafts.get("untitled:1")?.text === "scratch one");

  // Keep draft on close, then open a second untitled tab via Mod+N without ID collision.
  await app.press("id:close-file-untitled:1");
  await app.waitFor("text:Close Untitled-1?");
  await app.press("id:close-keep");
  await app.waitUntil(() => !app.shows("id:editor-tab-untitled:1"));

  await app.keyboard.press("mod+n");
  await app.waitFor("id:editor-tab-untitled:2");
  await app.paste("id:file-view", { text: "scratch two" });
  await app.waitUntil(() => drafts.get("untitled:2")?.text === "scratch two");

  // Recover Untitled-1 from Drafts and promote it via Save -> workspace path.
  await chooseIn(app, "id:tab-actions", "Recovered drafts");
  await app.waitFor("text:Untitled-1");
  await app.press("text:Untitled-1");
  await app.waitFor("id:editor-tab-untitled:1");
  await app.waitUntil(() => app.value("id:file-view") === "scratch one");

  await chooseIn(app, "id:tab-actions", "Save");
  await app.waitFor("id:new-file-path");
  await app.clear("id:new-file-path");
  await app.type("id:new-file-path", "notes.txt");
  await app.press("id:submit-file-path");
  await app.waitFor("id:editor-tab-notes.txt");
  await app.waitUntil(() => !app.shows("id:editor-tab-untitled:1") && savedFiles.get("notes.txt") === "scratch one");
  expect(drafts.has("untitled:1")).toBe(false);

  // Close dirty Untitled-2 via Save confirmation -> prompts for path and closes cleanly after saving.
  await app.press("id:close-file-untitled:2");
  await app.waitFor("text:Close Untitled-2?");
  await app.press("id:close-save");
  await app.waitFor("id:new-file-path");
  await app.clear("id:new-file-path");
  await app.type("id:new-file-path", "second.txt");
  await app.press("id:submit-file-path");
  await app.waitUntil(() => !app.shows("id:editor-tab-untitled:2") && savedFiles.get("second.txt") === "scratch two");
});

test("shows language diagnostics, filters them, and applies formatting", async () => {
  const stubs = modules();
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } };
  let newText = "";
  let savedRevision = -1;
  let savedText = "";
  let clientJson = "{}";
  const serverTexts = new Map<string, string>([
    ["README.md", "# Outpost"],
    ["src/main.rs", "fn main() {}"],
  ]);
  const serverRevisions = new Map<string, number>([
    ["README.md", 0],
    ["src/main.rs", 0],
  ]);
  const dirtyFiles = new Set<string>();
  const getSnapshot = (path: string) => JSON.stringify({
    path,
    text: serverTexts.get(path) ?? "",
    revision: serverRevisions.get(path) ?? 0,
    dirty: dirtyFiles.has(path),
    conflict: false,
    exists: serverTexts.has(path),
  });
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": getSnapshot,
        "WorkspaceHost.bufferRefresh": getSnapshot,
        "WorkspaceHost.bufferSetFormat": getSnapshot,
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
        "WorkspaceHost.clientConfigUpdate": (json: string) => {
          clientJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson });
        },
        "WorkspaceHost.lspRequest": (path: string, _language: string, revision: number, feature: string) => JSON.stringify({
          revision,
          servers: [{
            name: "fixture",
            error: null,
            result: feature === "formatting"
              ? (path.endsWith(".md") ? [{
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: (serverTexts.get(path) ?? "").length } },
                  newText: path === "copy.md" ? "# Formatted copy" : "# Formatted",
                }] : [])
              : (path === "README.md" ? [
                  { range, severity: 1, message: "Error from fixture" },
                  { range, severity: 2, message: "Warning from fixture" },
                ] : []),
          }],
        }),
        "WorkspaceHost.lspWorkspaceDiagnostics": () => JSON.stringify({
          reports: [{
            path: "src/main.rs",
            server: "rust",
            revision: null,
            items: [{
              range,
              severity: 1,
              message: "Other file issue",
              relatedInformation: [{ location: { uri: "file:///home/dev/project/README.md", range }, message: "related note" }],
            }],
          }],
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          newText = text;
          serverTexts.set(path, text);
          serverRevisions.set(path, revision + 1);
          dirtyFiles.add(path);
          return JSON.stringify({ path, revision: revision + 1, text, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.bufferSave": (path: string, revision: number) => {
          savedRevision = revision;
          savedText = serverTexts.get(path) ?? "";
          dirtyFiles.delete(path);
          return JSON.stringify({ path, revision, text: savedText, dirty: false, conflict: false, exists: true });
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.press("id:status-problems");
  await app.waitFor("text:1:1 Warning from fixture · fixture");
  await app.waitFor("text:1:1 Other file issue · rust");
  await app.waitFor("text:↳ project/README.md:1:1 related note");
  expect(app.accessibility("id:status-problems")?.label).toContain("Errors 2 · Warnings 1");
  await app.hover("text:# Outpost");
  await app.waitFor("id:lsp-hover");
  expect(app.texts().join(" ")).toContain("Warning from fixture · fixture");

  // Severity, scope, and text filters.
  await app.press("id:filter-problems");
  expect(app.texts()).toContain("1:1 Error from fixture · fixture");
  expect(app.texts()).toContain("1:1 Other file issue · rust");
  expect(app.texts()).not.toContain("1:1 Warning from fixture · fixture");
  await app.press("id:problems-scope");
  expect(app.texts()).not.toContain("1:1 Other file issue · rust");
  expect(app.accessibility("id:status-problems")?.label).toContain("Errors 2 · Warnings 1");
  await app.press("id:problems-scope");
  await app.type("id:problems-filter", "Other");
  expect(app.texts()).toContain("1:1 Other file issue · rust");
  expect(app.texts()).not.toContain("1:1 Error from fixture · fixture");
  await app.clear("id:problems-filter");
  await app.press("id:filter-problems");

  // Jump across files via diagnostic and related location.
  await app.press("text:1:1 Other file issue · rust");
  await app.waitUntil(() => app.value("id:file-view") === "fn main() {}");
  await app.press("text:↳ project/README.md:1:1 related note");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");

  // Explicit Format command via toolbar and Format on save via Settings.
  await chooseIn(app, "id:tab-actions", "Format Document");
  await app.waitUntil(() => newText === "# Formatted");
  await app.waitUntil(() => app.value("id:file-view") === "# Formatted");

  await app.press("id:open-settings");
  await app.waitFor("id:settings-local-format-on-save");
  await app.press("id:settings-local-format-on-save");
  await app.press("id:settings-save");
  await app.waitUntil(() => JSON.parse(clientJson).editor?.formatOnSave === true);
  await app.press("id:close-file-block:settings");
  await app.waitFor("id:file-view");

  await app.type("id:file-view", "dirty ");
  await chooseIn(app, "id:tab-actions", "Save");
  await app.waitUntil(() => savedRevision > 0);
  expect(savedText).toBe("# Formatted");
  await app.waitUntil(() => app.value("id:file-view") === "# Formatted");

  // Also verify Format document from Command Palette.
  await app.type("id:file-view", "again ");
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-format");
  await app.press("id:palette-format");
  await app.waitUntil(() => app.value("id:file-view") === "# Formatted");

  await chooseIn(app, "id:tab-actions", "Save As…");
  await app.clear("id:new-file-path");
  await app.type("id:new-file-path", "copy.md");
  await app.press("id:submit-file-path");
  await app.waitUntil(() => savedText === "# Formatted copy" && app.value("id:file-view") === savedText);
});

test("formats UTF-16 ranges and colocated edits in one undo step with format on save off by default", async () => {
  const path = "fixture.json";
  const original = '{"🚀":  1,\n"b":2}';
  const formatted = '{"🚀": 1,\n  "b": 2\n}';
  const edit = (line: number, start: number, end: number, newText: string) => ({
    range: { start: { line, character: start }, end: { line, character: end } }, newText,
  });
  let text = original;
  let revision = 0;
  let dirty = false;
  let savedText: string | undefined;
  let formatRequests = 0;
  const snapshot = () => JSON.stringify({ path, text, revision, dirty, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", entries: [{ name: path, kind: "file" }] }),
        "WorkspaceHost.bufferOpen": snapshot,
        "WorkspaceHost.bufferRefresh": snapshot,
        "WorkspaceHost.bufferEdit": (_path: string, expected: number, value: string) => {
          expect(expected).toBe(revision);
          text = value;
          revision++;
          dirty = true;
          return snapshot();
        },
        "WorkspaceHost.bufferSave": () => {
          savedText = text;
          dirty = false;
          return snapshot();
        },
        "WorkspaceHost.lspRequest": (_path: string, language: string, expected: number, feature: string) => {
          if (feature !== "formatting") return JSON.stringify({ revision: expected, servers: [] });
          expect(language).toBe("json");
          formatRequests++;
          return JSON.stringify({ revision: expected, servers: [{ name: "json", error: null, result: [
            edit(1, 5, 5, "\r\n"),
            edit(0, 6, 6, " "),
            edit(1, 0, 0, " "),
            edit(0, 6, 8, ""),
            edit(1, 0, 0, " "),
            edit(1, 4, 4, " "),
          ] }] });
        },
      },
    },
  });
  await app.press("id:entry-fixture.json");
  await app.waitUntil(() => app.value("id:file-view") === original);
  await app.press("id:top-command-trigger");
  await app.press("id:palette-format");
  await app.waitUntil(() => text === formatted && app.value("id:file-view") === formatted);
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => app.value("id:file-view") === original);
  await chooseIn(app, "id:tab-actions", "Save");
  await app.waitUntil(() => savedText === original);
  expect(formatRequests).toBe(1);
});

test("organizes imports from the palette with a single undo and reports no action", async () => {
  const path = "imports.py";
  const uri = "file:///home/dev/project/imports.py";
  const original = "import sys\nimport os\n\nprint(os, sys)\n";
  const organized = "import os\nimport sys\n\nprint(os, sys)\n";
  const action = { title: "Organize imports (Ruff)", kind: "source.organizeImports.ruff", data: { uri } };
  const edit = { changes: { [uri]: [{
    range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
    newText: "import os\nimport sys\n",
  }] } };
  let text = original;
  let revision = 0;
  let requests = 0;
  let resolves = 0;
  let canceled = false;
  const large = fakeLargeFile(8);
  const snapshot = () => JSON.stringify({ path, text, revision, dirty: text !== original, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project",
          entries: [{ name: path, kind: "file" }, { name: "big.log", kind: "file" }],
        }),
        "WorkspaceHost.bufferOpen": (target: string) => {
          if (target === "big.log") throw new Error("file is larger than 1 MiB");
          return snapshot();
        },
        "WorkspaceHost.bufferRefresh": snapshot,
        "WorkspaceHost.large": large.handle,
        "WorkspaceHost.bufferEdit": (target: string, expected: number, value: string) => {
          expect(target).toBe(path);
          expect(expected).toBe(revision);
          text = value;
          revision++;
          return snapshot();
        },
        "WorkspaceHost.lspCodeActions": (
          target: string, language: string, expected: number,
          _startLine: number, _startColumn: number, _endLine: number, _endColumn: number,
          diagnostics: string, only: string[],
        ) => {
          expect(target).toBe(path);
          expect(language).toBe("python");
          expect(expected).toBe(revision);
          expect(JSON.parse(diagnostics)).toEqual([]);
          expect(only).toEqual(["source.organizeImports"]);
          requests++;
          const result = text === original ? [
            { ...action, title: "Unrelated quick fix", kind: "quickfix" },
            { ...action, title: "Disabled organize action", disabled: { reason: "Unavailable" } },
            action,
          ] : [];
          return JSON.stringify({ revision, servers: [{ name: "ruff", error: null, result }] });
        },
        "WorkspaceHost.lspCodeActionResolve": (server: string, raw: string) => {
          expect(server).toBe("ruff");
          expect(JSON.parse(raw)).toEqual(action);
          resolves++;
          return JSON.stringify({ server, action: { ...action, edit } });
        },
        "WorkspaceHost.lspWorkspaceEditPreview": (_title: string, raw: string, revisions: string) => {
          expect(JSON.parse(raw)).toEqual(edit);
          expect(JSON.parse(revisions)).toEqual([{ path, revision }]);
          return JSON.stringify({
            proposal_id: "organize",
            files: [{ path, kind: "edit", open_buffer: true, old_text: original, new_text: organized }],
          });
        },
        "WorkspaceHost.lspWorkspaceEditCancel": (id: string) => {
          expect(id).toBe("organize");
          canceled = true;
        },
      },
    },
  });
  await app.press("id:entry-imports.py");
  await app.waitUntil(() => app.value("id:file-view") === original);
  await app.press("id:entry-big.log");
  await app.waitFor("id:large-file-view");
  await app.press("id:top-command-trigger");
  await app.press("id:palette-organize-imports");
  await app.waitFor("id:status-organize-imports");
  expect(requests).toBe(0);
  await app.press("id:large-file-close");
  await app.waitUntil(() => app.value("id:file-view") === original);
  await app.press("id:top-command-trigger");
  await app.press("id:palette-organize-imports");
  await app.waitUntil(() => text === organized && app.value("id:file-view") === organized);
  expect(canceled).toBe(true);
  await app.press("id:top-command-trigger");
  await app.press("id:palette-organize-imports");
  await app.waitFor("id:status-organize-imports");
  expect(app.texts()).toContain("No import changes available.");
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => text === original && app.value("id:file-view") === original);
  expect(requests).toBe(2);
  expect(resolves).toBe(1);
});

test("opens a fuzzy path and runs a project search from the command palette", async () => {
  const stubs = modules();
  const queries: string[] = [];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.quickOpen": (query: string) => {
          queries.push(query);
          return JSON.stringify({ paths: query === "src/main.rs" ? ["src/main.rs"] : [], truncated: false });
        },
        "WorkspaceHost.workspaceSearch": (query: string) => JSON.stringify({
          matches: query === "Outpost" ? [{ path: "README.md", line: 1, column: 3, snippet: "# Outpost" }] : [], truncated: false,
        }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:top-command-trigger");
  await app.waitFor("id:command-palette");
  const card = app.layout("id:command-palette")!;
  const backdrop = app.layout("id:command-palette-backdrop")!;
  expect(card.width).toBe(600);
  expect(Math.abs(card.x - (1050 - 600) / 2)).toBeLessThanOrEqual(2);
  expect(backdrop.width).toBe(1050);
  expect(backdrop.height).toBe(700);
  expect(app.shows("id:palette-search-icon")).toBe(true);
  expect(app.shows("id:palette-kbd-quick-open")).toBe(true);
  expect(app.viewStyle("id:palette-quick-open")?.backgroundColor?.startsWith(colors.selected)).toBe(true);
  expect(app.spanStyle("id:palette-quick-open >> text:Navigation").color.startsWith(colors.muted)).toBe(true);
  await app.press("id:command-palette-backdrop", { position: { x: 10, y: 10 } });
  await app.waitUntil(() => !app.shows("id:command-palette"));

  await app.keyboard.press("mod+p");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "src/main.rs:5:2");
  await app.waitFor("id:palette-src/main.rs");
  expect(queries).toContain("src/main.rs");
  await app.submit("id:palette-query");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:top-command-trigger");
  await app.press("id:palette-search");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "Outpost");
  await app.waitFor("text:README.md:1:3");
  await app.submit("id:palette-query");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
});

test("hides .git, filters explorer live, and renders file type glyphs", async () => {
  const stubs = modules();
  const rootEntries = [
    { name: ".git", kind: "directory" },
    { name: "src", kind: "directory" },
    { name: "Cargo.toml", kind: "file" },
    { name: "README.md", kind: "file" },
    { name: "app.tsx", kind: "file" },
    { name: "unknown.xyz", kind: "file" },
  ];
  const srcEntries = [
    { name: ".git", kind: "directory" },
    { name: "main.rs", kind: "file" },
    { name: "lib.rs", kind: "file" },
  ];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: null, entries: rootEntries }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? srcEntries : rootEntries),
      },
    },
  });
  await app.waitFor("id:entry-src");
  expect(app.shows("id:entry-.git")).toBe(false);
  expect(app.shows("id:entry-icon-src")).toBe(true);
  expect(app.shows("id:entry-icon-Cargo.toml")).toBe(true);
  expect(app.shows("id:entry-icon-README.md")).toBe(true);
  expect(app.shows("id:entry-icon-app.tsx")).toBe(true);
  expect(app.shows("id:entry-icon-unknown.xyz")).toBe(true);
  expect(fileIconAsset("src", "directory")).not.toBe(fileIconAsset("Cargo.toml", "file"));
  expect(fileIconAsset("Cargo.toml", "file")).not.toBe(fileIconAsset("README.md", "file"));
  expect(fileIconAsset("app.tsx", "file")).not.toBe(fileIconAsset("unknown.xyz", "file"));

  await chooseIn(app, "id:explorer-view-options", "Filter files");
  await app.type("id:explorer-filter", "read");
  await app.wait(200);
  expect(app.shows("id:entry-README.md")).toBe(true);
  expect(app.shows("id:entry-Cargo.toml")).toBe(false);
  expect(app.shows("id:entry-src")).toBe(false);

  await chooseIn(app, "id:explorer-view-options", "Refresh");
  await app.waitFor("id:entry-README.md");
  expect(app.value("id:explorer-filter")).toBe("read");
  expect(app.shows("id:entry-Cargo.toml")).toBe(false);

  await app.type("id:explorer-filter", "zzz");
  await app.wait(200);
  await app.waitFor("text:No matching files or folders");

  await app.press("id:clear-explorer-filter");
  await app.waitFor("id:entry-src");

  await chooseIn(app, "id:explorer-view-options", "Filter files");
  await app.type("id:explorer-filter", "SR");
  await app.wait(200);
  expect(app.shows("id:entry-src")).toBe(true);
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  expect(app.shows("id:entry-src/.git")).toBe(false);
  // The filter covers the whole tree and stays; an open matching folder shows all it holds.
  expect(app.value("id:explorer-filter")).toBe("SR");
  expect(app.shows("id:entry-icon-src/main.rs")).toBe(true);
  expect(fileIconAsset("main.rs", "file")).not.toBe(fileIconAsset("unknown.xyz", "file"));
  expect(app.shows("id:entry-src/lib.rs")).toBe(true);
  // Files in listed folders are found by the filter too.
  await app.press("id:clear-explorer-filter");
  await chooseIn(app, "id:explorer-view-options", "Filter files");
  await app.type("id:explorer-filter", "lib");
  await app.wait(200);
  await app.waitUntil(() => !app.shows("id:entry-src/main.rs"));
  expect(app.shows("id:entry-src/lib.rs")).toBe(true);
  expect(app.shows("id:entry-README.md")).toBe(false);
});

test("separates ignored files, previews a tab, and moves a cut entry", async () => {
  const stubs = modules();
  const rootEntries = [
    { name: ".env", kind: "directory" },
    { name: "src", kind: "directory" },
    { name: "secret.txt", kind: "file", ignored: true },
    { name: "NOTES.md", kind: "file" },
    { name: "README.md", kind: "file" },
  ];
  const srcEntries = [{ name: "main.rs", kind: "file" }];
  const renamed: string[] = [];
  const app = await open("./App.tsx", {
    width: 1100,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: rootEntries }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? srcEntries : rootEntries),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path, text: path, revision: 0, dirty: false, conflict: false, exists: true,
        }),
        "WorkspaceHost.explorerRename": (from: string, to: string, overwrite: boolean) => {
          renamed.push(`${from}->${to}:${overwrite}`);
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  const listed = () => app.texts().filter((text) => text === "src" || text === "NOTES.md" || text === "README.md");
  expect(listed()[0]).toBe("src");
  expect(app.shows("id:entry-.env")).toBe(false);
  expect(app.shows("id:entry-secret.txt")).toBe(false);
  await chooseIn(app, "id:explorer-view-options", "Sort folders first");
  expect(listed()[0]).toBe("NOTES.md");
  await chooseIn(app, "id:explorer-view-options", "Show hidden files");
  await app.waitFor("id:entry-.env");
  expect(app.shows("id:entry-secret.txt")).toBe(false);
  await chooseIn(app, "id:explorer-view-options", "Show ignored files");
  await app.waitFor("id:entry-secret.txt");

  await app.press("id:entry-README.md");
  await app.waitFor("id:editor-preview-README.md");
  await app.press("id:entry-NOTES.md");
  await app.waitFor("id:editor-preview-NOTES.md");
  expect(app.shows("id:editor-tab-README.md")).toBe(false);
  await chooseIn(app, "id:tab-actions", "Pin tab");
  await app.waitUntil(() => !app.shows("id:editor-preview-NOTES.md"));
  expect(app.shows("id:editor-tab-NOTES.md")).toBe(true);

  await chooseIn(app, "id:explorer-view-options", "Select files");
  await app.press("id:select-entry-README.md");
  await app.press("id:explorer-cut");
  await app.waitFor("id:explorer-cut-status");
  expect(app.viewStyle("id:entry-README.md")?.effectiveOpacity).toBeLessThan(1);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:explorer-cut-status"));

  await app.press("id:explorer-cut");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await chooseIn(app, "id:explorer-view-options", "Paste");
  await app.waitUntil(() => renamed.includes("README.md->src/README.md:false"));

  await app.press("id:top-command-trigger");
  await app.press("id:palette-reveal-active-file");
  await app.waitFor("id:entry-NOTES.md");
});

test("shows Source Control folder tree, diffs vs HEAD, confirms revert/delete, and stages/commits", async () => {
  const stubs = modules();
  let repo = true;
  let diskMain = "fn main() { println!(\"changed\"); }\n";
  let entries = [
    { path: "src/main.rs", staged: " ", unstaged: "M", original_path: null as string | null },
    { path: "src/extra.rs", staged: "?", unstaged: "?", original_path: null as string | null },
    { path: "docs/moved.md", staged: "R", unstaged: " ", original_path: "docs/old.md" as string | null },
  ];
  const calls: string[] = [];
  let rootFiles = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];
  let dialogReply = "Cancel";

  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [
          { name: "main.rs", kind: "file" },
          ...(entries.some((e) => e.path === "src/extra.rs") ? [{ name: "extra.rs", kind: "file" }] : []),
        ] : rootFiles),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path,
          text: path === "src/main.rs" ? diskMain : "# Outpost",
          revision: 0,
          dirty: false,
          conflict: false,
          exists: true,
        }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({
          path,
          text: path === "src/main.rs" ? diskMain : "# Outpost",
          revision: 1,
          dirty: false,
          conflict: false,
          exists: true,
        }),
        "WorkspaceHost.gitStatus": () => JSON.stringify({ repo, branch: "main", entries }),
        "WorkspaceHost.gitDiff": (path: string) => JSON.stringify({
          path,
          old_text: path === "src/main.rs" ? "fn main() {}\n" : "",
          new_text: path === "src/main.rs" ? diskMain : "// extra\n",
          old_exists: path !== "src/extra.rs",
          new_exists: true,
          binary: false,
          truncated: false,
        }),
        "WorkspaceHost.gitStage": (path: string) => {
          calls.push(`stage:${path}`);
          entries = entries.map((e) => e.path === path ? { ...e, staged: e.staged === "?" ? "A" : "M", unstaged: " " } : e);
        },
        "WorkspaceHost.gitUnstage": (path: string) => {
          calls.push(`unstage:${path}`);
          entries = entries.map((e) => e.path === path ? { ...e, staged: " ", unstaged: "M" } : e);
        },
        "WorkspaceHost.gitRevert": (path: string) => {
          calls.push(`revert:${path}`);
          if (path === "src/main.rs") diskMain = "fn main() {}\n";
          entries = entries.filter((e) => e.path !== path);
        },
        "WorkspaceHost.gitRemoveUntracked": (path: string) => {
          calls.push(`remove:${path}`);
          entries = entries.filter((e) => e.path !== path);
        },
        "WorkspaceHost.gitCommit": (message: string) => {
          calls.push(`commit:${message}`);
          entries = entries.filter((e) => e.staged === " " || e.staged === "?");
        },
        "WorkspaceHost.gitPull": () => {
          calls.push("pull");
          diskMain = "fn main() { println!(\"pulled\"); }\n";
          return "Fast-forward";
        },
        "WorkspaceHost.gitPush": () => {
          calls.push("push");
          return "main -> main";
        },
      },
    },
  });
  app.onDialog(() => dialogReply);

  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe(diskMain);

  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-commit-message");
  expect(app.texts()).toContain("main*");
  expect(app.shows("id:sc-dir-changes:dir:src")).toBe(true);
  expect(app.shows("id:sc-dir-changes:dir:src >> text:2")).toBe(true);
  expect(app.shows("id:sc-dir-staged:dir:docs >> text:1")).toBe(true);
  expect(app.shows("id:sc-open-staged:file:docs/moved.md >> text:← docs/old.md")).toBe(true);

  await app.press("id:sc-dir-changes:dir:src");
  expect(app.shows("id:sc-open-changes:file:src/main.rs")).toBe(false);
  await app.press("id:sc-dir-changes:dir:src");
  await app.waitFor("id:sc-open-changes:file:src/main.rs");

  await app.press("id:sc-open-changes:file:src/main.rs");
  await app.waitFor("id:diff-pane");
  expect(app.shows("id:diff-view")).toBe(true);
  expect(app.shows("id:file-view")).toBe(false);
  await app.press("id:diff-layout");
  await app.waitUntil(() => app.accessibility("id:diff-layout")?.label === "Show side by side");

  await app.press("id:diff-open-file");
  await app.waitFor("id:file-view");
  expect(app.shows("id:diff-pane")).toBe(false);

  await app.press("id:sc-open-changes:file:src/main.rs");
  await app.waitFor("id:diff-pane");

  dialogReply = "Cancel";
  await app.press("id:sc-revert-src/main.rs");
  expect(app.dialogs()[0]).toMatchObject({ title: "Revert src/main.rs?" });
  expect(calls).toEqual([]);
  expect(app.shows("id:diff-pane")).toBe(true);

  dialogReply = "Revert";
  await app.press("id:sc-revert-src/main.rs");
  await app.waitUntil(() => calls.includes("revert:src/main.rs"));
  await app.waitUntil(() => !app.shows("id:diff-pane"));
  expect(app.value("id:file-view")).toBe("fn main() {}\n");

  dialogReply = "Cancel";
  await app.press("id:sc-revert-src/extra.rs");
  expect(app.dialogs()[2]).toMatchObject({ title: "Delete src/extra.rs?" });
  expect(calls).toEqual(["revert:src/main.rs"]);

  dialogReply = "Delete";
  await app.press("id:sc-revert-src/extra.rs");
  await app.waitUntil(() => calls.includes("remove:src/extra.rs"));
  expect(app.shows("id:sc-open-changes:file:src/extra.rs")).toBe(false);

  await app.press("id:sc-unstage-docs/moved.md");
  await app.waitFor("id:sc-open-changes:file:docs/moved.md");
  await app.press("id:sc-stage-docs/moved.md");
  await app.waitFor("id:sc-open-staged:file:docs/moved.md");

  await app.type("id:sc-commit-message", "ship it");
  await app.press("id:sc-commit");
  await app.waitFor("id:sc-clean");
  expect(calls).toContain("commit:ship it");
  expect(app.value("id:sc-commit-message")).toBe("");

  await chooseIn(app, "id:sc-more", "Pull");
  await app.waitUntil(() => calls.includes("pull"));
  await app.waitUntil(() => app.value("id:file-view") === "fn main() { println!(\"pulled\"); }\n");
  expect(app.texts()).toContain("Fast-forward");

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-git-push");
  await app.press("id:palette-git-push");
  await app.waitUntil(() => calls.includes("push"));
  expect(app.texts()).toContain("main -> main");

  repo = false;
  entries = [];
  await app.press("id:sc-refresh");
  await app.waitFor("id:sc-not-repo");
});

test("edits local, daemon, and workspace settings live and reloads daemon config", async () => {
  const stubs = modules();
  let clientJson = "{}";
  let daemonJson = "{}";
  let workspaceJson = "{}";
  let reloadCalls = 0;
  const rootEntries = [
    { name: ".git", kind: "directory" },
    { name: "dist", kind: "directory" },
    { name: "cache.pyc", kind: "file" },
    { name: "README.md", kind: "file" },
  ];

  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 750,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: null, entries: rootEntries }),
        "WorkspaceHost.list": () => JSON.stringify(rootEntries),
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
        "WorkspaceHost.clientConfigUpdate": (json: string) => {
          clientJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson });
        },
        "WorkspaceHost.daemonConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: daemonJson }),
        "WorkspaceHost.daemonConfigUpdate": (json: string) => {
          daemonJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: daemonJson });
        },
        "WorkspaceHost.daemonReload": () => {
          reloadCalls++;
          daemonJson = JSON.stringify({ terminal: { shell: "/bin/fish", args: ["-i"] } });
          return JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: daemonJson });
        },
        "WorkspaceHost.workspaceConfig": () => JSON.stringify({ path: "/home/dev/project/.outpost/settings.json", json: workspaceJson }),
        "WorkspaceHost.workspaceConfigUpdate": (json: string) => {
          workspaceJson = json;
          return JSON.stringify({ path: "/home/dev/project/.outpost/settings.json", json: workspaceJson });
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  expect(app.shows("id:entry-dist")).toBe(true);
  expect(app.shows("id:entry-cache.pyc")).toBe(true);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.hover("id:settings-save");
  await app.hover("id:settings-toggle-raw");
  await app.waitFor("text:Edit /home/dev/.config/outpost/client.json");
  expect(app.texts()).toContain("Categories");
  expect(app.texts()).toContain("Editor");
  const categoriesBox = app.layout("id:settings-categories")!;
  const formBox = app.layout("id:settings-form")!;
  expect(formBox.x).toBeGreaterThanOrEqual(categoriesBox.x + categoriesBox.width);

  await app.type("id:settings-local-editor-font-size", "16");
  await app.press("id:settings-local-word-wrap");
  await app.press("id:settings-category-terminal");
  await app.waitFor("id:settings-local-terminal-font-size");
  expect(app.texts()).toContain("Terminal");
  await app.type("id:settings-local-terminal-font-size", "15");
  await app.press("id:settings-category-explorer");
  await app.waitFor("id:settings-local-hidden-patterns");
  await app.type("id:settings-local-hidden-patterns", ".git, *.pyc, dist");
  await app.press("id:settings-category-interface");
  await app.waitFor("id:settings-local-animation");
  await app.press("id:settings-local-animation-natural");
  await app.press("id:settings-category-keybindings");
  await app.waitFor("id:settings-kb-key");
  await app.press("id:settings-kb-key");
  await app.waitFor("text:Press the keys...");
  // Recording takes a key that runs a command elsewhere (Quick Open).
  await app.keyboard.press("mod+p");
  await app.waitFor("text:Ctrl+P");
  expect(app.shows("id:command-palette")).toBe(false);
  // One press ends the recording, so the next shortcut runs.
  await app.keyboard.press("mod+p");
  await app.waitFor("id:command-palette");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:command-palette"));
  await app.press("id:settings-kb-key");
  await app.keyboard.press("mod+j");
  await app.waitFor("text:Ctrl+J");
  await app.press("id:settings-kb-context-editor");
  await app.press("id:settings-kb-pick-toggleWrap");
  await app.press("id:settings-add-keybinding");
  await app.press("id:settings-save");
  await app.waitFor("id:settings-status");

  const savedClient = JSON.parse(clientJson);
  expect(savedClient.editor.fontSize).toBe(16);
  expect(savedClient.terminal.fontSize).toBe(15);
  expect(savedClient.editor.wordWrap).toBe(true);
  expect(savedClient.appearance).toEqual({ animation: "natural" });
  expect(savedClient.explorer.hiddenPatterns).toEqual([".git", "*.pyc", "dist"]);
  expect(savedClient.keybindings).toEqual([{ key: "mod+j", action: "toggleWrap", context: "editor" }]);
  expect(app.shows("id:entry-dist")).toBe(false);
  expect(app.shows("id:entry-cache.pyc")).toBe(false);
  expect(app.shows("id:entry-README.md")).toBe(true);

  await app.press("id:settings-scope-daemon");
  await app.waitFor("id:settings-daemon-shell");
  await app.hover("id:settings-save");
  await app.hover("id:settings-toggle-raw");
  await app.waitFor("text:Edit /home/dev/.config/outpost/config.json");
  await app.type("id:settings-daemon-shell", "/bin/zsh");
  await app.type("id:settings-daemon-args", "-l -i");
  await app.press("id:settings-category-lsp");
  await app.waitFor("id:settings-lsp-tombi-enabled");
  await app.press("id:settings-lsp-tombi-enabled");
  await app.clear("id:settings-lsp-ty-command");
  await app.type("id:settings-lsp-ty-command", "/opt/bin/ty");
  await app.press("id:settings-save");
  await app.waitFor("id:settings-status");

  const savedDaemon = JSON.parse(daemonJson);
  expect(savedDaemon.terminal).toEqual({ shell: "/bin/zsh", args: ["-l", "-i"] });
  expect(savedDaemon.lsp.servers.map((server: { name: string }) => server.name)).toEqual(["ruff", "ty", "clangd", "rust-analyzer", "json"]);
  expect(savedDaemon.lsp.servers[1].command).toBe("/opt/bin/ty");

  await app.press("id:settings-daemon-reload");
  await app.waitUntil(() => reloadCalls === 1);
  await app.press("id:settings-category-terminal");
  await app.waitFor("id:settings-daemon-shell");
  expect(app.value("id:settings-daemon-shell")).toBe("/bin/fish");

  await app.press("id:settings-scope-workspace");
  await app.waitFor("id:settings-workspace-word-wrap-off");
  await app.hover("id:settings-save");
  await app.hover("id:settings-toggle-raw");
  await app.waitFor("text:Edit /home/dev/project/.outpost/settings.json");
  await app.press("id:settings-workspace-word-wrap-off");
  await app.press("id:settings-category-explorer");
  await app.waitFor("id:settings-workspace-hidden-patterns");
  await app.type("id:settings-workspace-hidden-patterns", ".git");
  await app.press("id:settings-save");
  await app.waitFor("id:settings-status");

  const savedWorkspace = JSON.parse(workspaceJson);
  expect(savedWorkspace.editor.wordWrap).toBe(false);
  expect(savedWorkspace.explorer.hiddenPatterns).toEqual([".git"]);
  expect(app.shows("id:entry-dist")).toBe(true);
  expect(app.shows("id:entry-cache.pyc")).toBe(true);

  await app.press("id:settings-toggle-raw");
  await app.waitFor("id:settings-raw-json");
  expect(JSON.parse(app.value("id:settings-raw-json") ?? "{}").editor.wordWrap).toBe(false);

  await app.press("id:close-file-block:settings");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  expect(app.shows("id:settings-view")).toBe(false);
});

test("applies context-aware keybindings across global, editor, and terminal focus", async () => {
  const stubs = modules();
  let clientJson = JSON.stringify({
    keybindings: [
      { key: "mod+k", action: "toggleWrap", context: "editor" },
      { key: "mod+s", action: null, context: "terminal" },
    ],
  });
  let savedCount = 0;
  let reloadCalls = 0;
  let buffer = { text: "# Outpost", revision: 0, dirty: false };
  const snapshot = (path: string) => JSON.stringify({ path, ...buffer, conflict: false, exists: true });

  const app = await open("./App.tsx", {
    width: 1100,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
        "WorkspaceHost.clientConfigUpdate": (json: string) => {
          clientJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson });
        },
        "WorkspaceHost.daemonReload": () => {
          reloadCalls++;
          return JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: "{}" });
        },
        "WorkspaceHost.bufferRefresh": snapshot,
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          buffer = { text, revision: revision + 1, dirty: true };
          return snapshot(path);
        },
        "WorkspaceHost.bufferSave": (path: string) => {
          savedCount++;
          buffer.dirty = false;
          return snapshot(path);
        },
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number) => JSON.stringify({ cwd: "/home/dev/project", text: "", offset, dropped: 0, eof: false }),
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");

  // While focus is not on the editor, editor-only mod+k should NOT trigger toggleWrap.
  await chooseIn(app, "id:explorer-view-options", "Filter files");
  await app.type("id:explorer-filter", "r");
  await app.wait(200);
  await app.keyboard.press("mod+k");
  expect(await menuChecked(app, "id:tab-actions", "Word wrap")).toBe(false);
  await app.press("id:clear-explorer-filter");

  // Focusing the editor enables editor-scoped mod+k.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+k");
  expect(await menuChecked(app, "id:tab-actions", "Word wrap")).toBe(true);

  // Modify the file, then spawn/focus terminal where mod+s is unbound.
  await app.type("id:file-view", "edited");
  await app.waitFor("id:editor-tab-dirty-README.md");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.type("id:terminal-surface-1", " ");
  await app.keyboard.press("mod+s");
  expect(savedCount).toBe(0);

  // Refocusing the editor restores global mod+s and saves the file.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => savedCount === 1);

  // Command palette includes Reload daemon config.
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-daemon-reload");
  await app.press("id:palette-daemon-reload");
  await app.waitUntil(() => reloadCalls === 1);
});

test("reconnects automatically with backoff after daemon drop and reconciles unsaved edits", async () => {
  const stubs = modules();
  let connected = true;
  let openCalls = 0;
  let openFailuresRemaining = 0;
  let daemonRevision = 0;
  let daemonText = "# Outpost";
  const savedEdits: Array<{ revision: number; text: string }> = [];

  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    clock: {},
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => {
          openCalls++;
          if (openFailuresRemaining > 0) {
            openFailuresRemaining--;
            throw new Error("Disconnected from outpostd: connection refused");
          }
          connected = true;
          return JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root });
        },
        "WorkspaceHost.list": () => {
          if (!connected) throw new Error("Disconnected from outpostd: outpostd closed the connection");
          return JSON.stringify(root);
        },
        "WorkspaceHost.bufferOpen": (path: string) => {
          if (!connected) throw new Error("Disconnected from outpostd: outpostd closed the connection");
          return JSON.stringify({ path, text: daemonText, revision: daemonRevision, dirty: false, conflict: false, exists: true });
        },
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          if (!connected) throw new Error("Disconnected from outpostd: outpostd closed the connection");
          savedEdits.push({ revision, text });
          daemonText = text;
          daemonRevision = revision + 1;
          return JSON.stringify({ path, text, revision: daemonRevision, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.bufferRefresh": (path: string) => {
          if (!connected) throw new Error("Disconnected from outpostd: outpostd closed the connection");
          return JSON.stringify({ path, text: daemonText, revision: daemonRevision, dirty: false, conflict: false, exists: true });
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  expect(app.accessibility("id:status-host")?.label).toBe("dev@lab · Connected");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");

  // Type local edits and simulate a drop before the edit is flushed, followed by 2 failed reconnect attempts.
  await app.type("id:file-view", "local ");
  connected = false;
  openFailuresRemaining = 2;
  daemonText = "# Outpost";
  daemonRevision = 10;

  await app.clock!.fastForward(200);
  await app.waitFor("id:reconnect-now");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Reconnecting (attempt 1, 0.5s)")));

  await app.clock!.fastForward(500);
  await app.waitUntil(() => app.texts().some((text) => text.includes("Reconnecting (attempt 2, 1s)")));

  await app.clock!.fastForward(1000);
  await app.waitUntil(() => app.texts().some((text) => text.includes("Reconnecting (attempt 3, 2s)")));

  await app.clock!.fastForward(2000);
  await app.waitUntil(() => app.accessibility("id:status-host")?.label === "dev@lab · Connected");
  expect(openCalls).toBe(4);
  expect(app.value("id:file-view")).toBe("local # Outpost");
  expect(savedEdits.some((entry) => entry.revision === 10 && entry.text === "local # Outpost")).toBe(true);
});

test("retries a second drop during Agent Manager reconnect recovery", async () => {
  let opens = 0;
  let dropStream = false;
  let agentListDropped = false;
  const disconnected = () => new Error("Disconnected from outpostd: outpostd closed the event stream");
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.open": () => {
          opens++;
          return JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root });
        },
        "WorkspaceHost.listMany": async (paths: string[]) => {
          // Keep the first recovery running through the second drop and its retry delay.
          if (opens === 2) await new Promise((resolve) => setTimeout(resolve, 1500));
          return JSON.stringify(paths.map((path) => ({ path, entries: root })));
        },
        "WorkspaceHost.agentList": () => {
          if (opens === 2) {
            agentListDropped = true;
            throw disconnected();
          }
          return "[]";
        },
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (dropStream && opens === 1) throw disconnected();
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [] });
        },
      },
    },
  });

  await app.press("id:tab-agents");
  await app.waitFor("id:agent-live-empty");
  dropStream = true;
  await app.waitFor("id:reconnect-now");
  await app.waitUntil(() => opens === 3 && app.accessibility("id:status-host")?.label === "dev@lab · Connected", { timeout: 7000 });
  expect(agentListDropped).toBe(true);
});

test("reconnects every time the event stream drops, not only the first time", async () => {
  let opens = 0;
  let dropAt = 0;
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.open": () => {
          opens++;
          return JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root });
        },
        "WorkspaceHost.agentList": () => "[]",
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          // Each connection's stream ends once, as when the host's daemon is killed.
          if (opens === dropAt) throw new Error("Disconnected from outpostd: outpostd closed the event stream");
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [] });
        },
      },
    },
  });

  await app.press("id:tab-agents");
  await app.waitFor("id:agent-live-empty");
  dropAt = 1;
  await app.waitUntil(() => opens === 2 && app.accessibility("id:status-host")?.label === "dev@lab · Connected", { timeout: 7000 });
  dropAt = 2;
  await app.waitUntil(() => opens === 3 && app.accessibility("id:status-host")?.label === "dev@lab · Connected", { timeout: 7000 });
});

test("drags tree entries into folders, lists the tree in one request, and filters after typing pauses", async () => {
  const stubs = modules();
  const listing: Record<string, Array<{ name: string; kind: string }>> = {
    ".": [{ name: "docs", kind: "directory" }, { name: "src", kind: "directory" }, { name: "README.md", kind: "file" }],
    docs: [{ name: "guide.md", kind: "file" }],
    src: [{ name: "main.rs", kind: "file" }],
  };
  const batches: string[][] = [];
  const singles: string[] = [];
  const moves: string[] = [];
  const move = (from: string, to: string) => {
    const split = (path: string) => {
      const at = path.lastIndexOf("/");
      return at < 0 ? [".", path] : [path.slice(0, at), path.slice(at + 1)];
    };
    const [fromParent, name] = split(from);
    const [toParent, newName] = split(to);
    const entry = listing[fromParent]!.find((item) => item.name === name)!;
    listing[fromParent] = listing[fromParent]!.filter((item) => item.name !== name);
    listing[toParent] = [...(listing[toParent] ?? []), { ...entry, name: newName! }];
    for (const key of Object.keys(listing)) {
      if (key === from || key.startsWith(from + "/")) {
        listing[to + key.slice(from.length)] = listing[key]!;
        delete listing[key];
      }
    }
  };
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: listing["."] }),
        "WorkspaceHost.list": (path: string) => {
          singles.push(path);
          return JSON.stringify(listing[path || "."] ?? []);
        },
        "WorkspaceHost.listMany": (paths: string[]) => {
          batches.push(paths);
          return JSON.stringify(paths.map((path) => listing[path]
            ? { path, entries: listing[path] }
            : { path, error: "No such folder" }));
        },
        "WorkspaceHost.explorerRename": (from: string, to: string, overwrite: boolean) => {
          moves.push(`${from}->${to}:${overwrite}`);
          move(from, to);
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");

  // Open both folders, then refresh: one listing request for the whole tree.
  await app.press("id:entry-docs");
  await app.waitFor("id:entry-docs/guide.md");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  singles.length = 0;
  batches.length = 0;
  await chooseIn(app, "id:explorer-view-options", "Refresh");
  await app.waitUntil(() => batches.length === 1);
  expect(batches[0]).toEqual([".", "docs", "src"]);
  expect(singles).toEqual([]);

  // Rows: docs, docs/guide.md, src, src/main.rs, README.md (22 points each).
  // README.md dropped on src/main.rs lands in src, the file's folder.
  await app.drag("id:entry-README.md", { y: -22 });
  await app.waitUntil(() => moves.length === 1);
  expect(moves).toEqual(["README.md->src/README.md:false"]);
  await app.waitFor("id:entry-src/README.md");
  expect(app.shows("id:entry-README.md")).toBe(false);

  // A folder dropped on a folder row moves into it; the target opens to show it.
  await app.press("id:entry-docs");
  await app.waitUntil(() => !app.shows("id:entry-docs/guide.md"));
  // Rows: docs, src, src/main.rs, src/README.md. Drag src onto docs.
  await app.drag("id:entry-src", { y: -22 });
  await app.waitUntil(() => moves.length === 2);
  expect(moves[1]).toBe("src->docs/src:false");
  await app.waitFor("id:entry-docs/src/main.rs");

  // A drop back in the entry's own folder does nothing.
  await app.drag("id:entry-docs/guide.md", { y: 0 });
  await app.wait(100);
  expect(moves.length).toBe(2);

  // The filter applies once typing pauses, and at once when cleared.
  await chooseIn(app, "id:explorer-view-options", "Filter files");
  await app.type("id:explorer-filter", "guide");
  expect(app.shows("id:entry-docs/src")).toBe(true);
  await app.wait(200);
  await app.waitUntil(() => !app.shows("id:entry-docs/src"));
  expect(app.shows("id:entry-docs/guide.md")).toBe(true);
  await app.press("id:clear-explorer-filter");
  await app.waitFor("id:entry-docs/src");

  // Cancelling a rename leaves nothing selected, so the row checkboxes go away.
  await app.rightClick("id:entry-docs/guide.md");
  await app.chooseMenuItem("Rename");
  await app.waitFor("id:explorer-rename-input");
  expect(app.shows("id:select-entry-docs/guide.md")).toBe(true);
  await app.press("id:explorer-rename-cancel");
  await app.waitUntil(() => !app.shows("id:explorer-rename-input"));
  expect(app.shows("id:select-entry-docs/guide.md")).toBe(false);
});

test("lists the tree one folder at a time when the host has no batched listing", async () => {
  const stubs = modules();
  const singles: string[] = [];
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.list": (path: string) => {
          singles.push(path);
          return JSON.stringify(path === "src" ? [{ name: "main.rs", kind: "file" }] : root);
        },
        "WorkspaceHost.listMany": () => {
          throw new Error("unknown request");
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  singles.length = 0;
  await chooseIn(app, "id:explorer-view-options", "Refresh");
  await app.waitUntil(() => singles.length === 2);
  expect(singles).toEqual([".", "src"]);
  expect(app.shows("id:entry-src/main.rs")).toBe(true);
});

test("walks the explorer tree with the arrow keys, creates entries, and badges Git changes", async () => {
  const stubs = modules();
  const listing: Record<string, Array<{ name: string; kind: string }>> = {
    ".": [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }],
    src: [{ name: "lib", kind: "directory" }, { name: "main.rs", kind: "file" }],
    "src/lib": [{ name: "parse.rs", kind: "file" }],
  };
  const created: string[] = [];
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: listing["."] }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(listing[path || "."] ?? []),
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: [
            { path: "src/main.rs", staged: " ", unstaged: "M", original_path: null },
            { path: "src/lib/parse.rs", staged: "?", unstaged: "?", original_path: null },
          ],
        }),
        "WorkspaceHost.explorerCreate": (path: string, directory: boolean) => {
          created.push(`${path}:${directory}`);
          const at = path.lastIndexOf("/");
          const parent = at < 0 ? "." : path.slice(0, at);
          listing[parent] = [...(listing[parent] ?? []), { name: path.slice(at + 1), kind: directory ? "directory" : "file" }];
          if (directory) listing[path] = [];
        },
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({ path, text: "", revision: 0, dirty: false, conflict: false, exists: true }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({ path, text: "", revision: 0, dirty: false, conflict: false, exists: true }),
      },
    },
  });
  await app.waitFor("id:entry-src");

  // Git: a changed folder shows a dot, a changed file its status letter.
  await app.waitFor("id:entry-git-src");
  expect(app.shows("id:entry-git-README.md")).toBe(false);

  // Down selects the first row; Right opens a folder, then steps into it.
  await app.keyboard.press("down");
  await app.waitUntil(() => app.accessibility("id:entry-src")?.selected === true);
  await app.keyboard.press("right");
  await app.waitFor("id:entry-src/lib");
  await app.keyboard.press("right");
  await app.waitUntil(() => app.accessibility("id:entry-src/lib")?.selected === true);
  await app.keyboard.press("right");
  await app.waitFor("id:entry-src/lib/parse.rs");
  expect(app.texts()).toContain("U");
  await app.keyboard.press("down");
  await app.waitUntil(() => app.accessibility("id:entry-src/lib/parse.rs")?.selected === true);
  // Left steps out to the parent, then closes it.
  await app.keyboard.press("left");
  await app.waitUntil(() => app.accessibility("id:entry-src/lib")?.selected === true);
  await app.keyboard.press("left");
  await app.waitUntil(() => !app.shows("id:entry-src/lib/parse.rs"));
  await app.keyboard.press("down");
  await app.waitUntil(() => app.accessibility("id:entry-src/main.rs")?.selected === true);
  expect(app.texts()).toContain("M");
  await app.keyboard.press("up");
  await app.waitUntil(() => app.accessibility("id:entry-src/lib")?.selected === true);

  // New file goes into the selected folder and opens.
  await app.press("id:explorer-new-file");
  await app.waitFor("id:explorer-create");
  expect(app.texts()).toContain("New file in src/lib");
  await app.type("id:explorer-create-input", "util.rs");
  await app.press("id:explorer-create-save");
  await app.waitFor("id:entry-src/lib/util.rs");
  await app.waitFor("id:editor-tab-src/lib/util.rs");
  expect(created).toEqual(["src/lib/util.rs:false"]);
  expect(app.shows("id:explorer-create")).toBe(false);

  // New folder, nested, goes next to the selected file.
  await app.press("id:explorer-new-folder");
  await app.waitFor("id:explorer-create");
  expect(app.texts()).toContain("New folder in src/lib");
  await app.type("id:explorer-create-input", "../escape");
  await app.press("id:explorer-create-save");
  expect(created.length).toBe(1);
  await app.press("id:explorer-create-cancel");
  await app.waitUntil(() => !app.shows("id:explorer-create"));

  // Switching to a tab opens the tree down to its file.
  await app.press("id:entry-README.md");
  await app.waitFor("id:editor-tab-README.md");
  await chooseIn(app, "id:explorer-view-options", "Collapse folders");
  await app.waitUntil(() => !app.shows("id:entry-src/lib/util.rs"));
  await app.press("id:editor-tab-src/lib/util.rs");
  await app.waitFor("id:entry-src/lib/util.rs");

  // Right-click a row: create inside a folder, copy a path, rename.
  await app.rightClick("id:entry-src");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  expect(app.menu()!.map((item) => item.label)).toEqual([
    "Open in New Explorer", "New file", "New folder", "Rename", "Cut", "Paste", "Copy path", "Copy relative path", "Delete",
  ]);
  expect(app.menu()!.find((item) => item.label === "Paste")?.disabled).toBe(true);
  await app.chooseMenuItem("New folder");
  await app.waitFor("id:explorer-create");
  expect(app.texts()).toContain("New folder in src");
  await app.press("id:explorer-create-cancel");
  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Copy relative path");
  await app.waitUntil(() => app.clipboard() === "README.md");
  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Rename");
  await app.waitFor("id:explorer-rename-input");
  expect(app.value("id:explorer-rename-input")).toBe("README.md");
  await app.press("id:explorer-rename-cancel");

  // The header's view menu shows what is on with check marks.
  expect(await menuChecked(app, "id:explorer-view-options", "Show hidden files")).toBe(false);
  await chooseIn(app, "id:explorer-view-options", "Show hidden files");
  expect(await menuChecked(app, "id:explorer-view-options", "Show hidden files")).toBe(true);
});

test("persists and restores open tabs, active file, and explorer folder across app restart", async () => {
  const stubs = modules();
  let stateJson = "{}";

  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitUntil(() => app.value("id:file-view") === "fn main() {}");
  await app.press("id:editor-tab-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");

  await app.waitUntil(() => {
    const parsed = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"];
    return parsed?.activeFile === "README.md"
      && parsed?.folder === "src"
      && Array.isArray(parsed?.expandedFolders)
      && parsed.expandedFolders.includes("src")
      && Array.isArray(parsed?.tabs)
      && parsed.tabs.includes("README.md")
      && parsed.tabs.includes("src/main.rs");
  });

  await app.reopen();
  await app.waitFor("id:entry-src/main.rs");
  await app.waitFor("id:editor-tab-README.md");
  await app.waitFor("id:editor-tab-src/main.rs");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  // The saved folder is open again in the tree.
  expect(app.shows("id:entry-src/main.rs")).toBe(true);
});

test("supports editor tab pin, reorder, bulk close, dock splits, and persisted layout restore", async () => {
  const stubs = modules();
  let stateJson = "{}";
  const workspaceEntries = [
    { name: "a.txt", kind: "file" },
    { name: "b.txt", kind: "file" },
    { name: "c.txt", kind: "file" },
    { name: "d.txt", kind: "file" },
  ];
  const texts = new Map<string, string>([
    ["a.txt", "alpha"],
    ["b.txt", "bravo"],
    ["c.txt", "charlie"],
    ["d.txt", "delta"],
  ]);
  const dirtySet = new Set<string>();
  const revisions = new Map<string, number>();

  const snapshot = (path: string) => JSON.stringify({
    path,
    text: texts.get(path) ?? "",
    revision: revisions.get(path) ?? 0,
    dirty: dirtySet.has(path),
    conflict: false,
    exists: true,
  });

  const app = await open("./App.tsx", {
    width: 1150,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: workspaceEntries }),
        "WorkspaceHost.list": () => JSON.stringify(workspaceEntries),
        "WorkspaceHost.bufferOpen": snapshot,
        "WorkspaceHost.bufferRefresh": (path: string, action: string) => {
          if (action === "reload") {
            dirtySet.delete(path);
            texts.set(path, path === "a.txt" ? "alpha" : texts.get(path) ?? "");
          }
          return snapshot(path);
        },
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          texts.set(path, text);
          revisions.set(path, revision + 1);
          dirtySet.add(path);
          return snapshot(path);
        },
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
      },
    },
  });

  // Unit assertions for pure DockArea layout helpers.
  const initialLayout = syncEditorLayout(null, ["a.txt", "b.txt", "c.txt"], "b.txt", new Set(["b.txt"]));
  expect(initialLayout?.center).toEqual({ type: "tabs", panels: ["b.txt", "a.txt", "c.txt"], activeIndex: 0 });
  const movedRight = movePanelInGroup(initialLayout, "a.txt", 1, new Set(["b.txt"]));
  expect(movedRight?.center).toEqual({ type: "tabs", panels: ["b.txt", "c.txt", "a.txt"], activeIndex: 2 });
  const pinnedBlocked = movePanelInGroup(movedRight, "c.txt", -1, new Set(["b.txt"]));
  expect(pinnedBlocked).toBe(movedRight);
  const splitTree = splitPanelInLayout(movedRight, "a.txt", "right");
  expect(bulkCloseTargets(splitTree, ["b.txt", "c.txt", "a.txt"], new Set(["b.txt"]), "others", "c.txt", () => false)).toEqual([]);

  // Open 3 files and verify reorder + pin + horizontal dock split.
  await app.waitFor("id:entry-a.txt");
  await app.press("id:entry-a.txt");
  await app.press("id:entry-a.txt");
  await app.press("id:entry-b.txt");
  await app.press("id:entry-b.txt");
  await app.press("id:entry-c.txt");
  await app.press("id:entry-c.txt");
  await app.waitUntil(() => app.value("id:file-view") === "charlie");

  await app.press("id:editor-tab-b.txt");
  await chooseIn(app, "id:tab-actions", "Move tab right");
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"]?.editorLayout;
    return saved?.center ? JSON.stringify(collectNodePanels(saved.center)) === JSON.stringify(["a.txt", "c.txt", "b.txt"]) : false;
  });

  // Pinning b.txt moves it to the front and marks it pinned.
  await chooseIn(app, "id:tab-actions", "Pin tab");
  await app.waitFor("id:editor-tab-pin-b.txt");
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"];
    return saved?.pinnedTabs?.includes("b.txt")
      && saved?.editorLayout?.center
      && JSON.stringify(collectNodePanels(saved.editorLayout.center)) === JSON.stringify(["b.txt", "a.txt", "c.txt"]);
  });

  // Split c.txt to the right and verify side-by-side DockArea split layout + persistence.
  await app.press("id:editor-tab-c.txt");
  await app.waitFor("id:editor-split-right-c.txt");
  await app.press("id:editor-split-right-c.txt");
  await app.waitFor("id:editor-pane-c.txt");
  await app.waitFor("id:editor-pane-a.txt");
  const leftPane = app.layout("id:editor-pane-a.txt")!;
  const rightPane = app.layout("id:editor-pane-c.txt")!;
  expect(rightPane.x).toBeGreaterThan(leftPane.x);

  // Switch active focus to split pane 0 via its editor surface and verify reopen restores split + pinned state.
  await app.type("id:file-view-a.txt", "");
  await app.waitUntil(() => app.value("id:file-view") === "alpha");
  await app.waitUntil(() => {
    const center = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"]?.editorLayout?.center;
    return center?.type === "split" && Array.isArray(center.children) && center.children.length === 2;
  });

  await app.reopen();
  await app.waitFor("id:editor-tab-pin-b.txt");
  await app.waitFor("id:editor-pane-a.txt");
  await app.waitFor("id:editor-pane-c.txt");
  expect(app.layout("id:editor-pane-c.txt")!.x).toBeGreaterThan(app.layout("id:editor-pane-a.txt")!.x);
  expect(app.value("id:file-view")).toBe("alpha");

  // Open d.txt cleanly in pane 0, make a.txt dirty, and test Close Saved + Close to the Right with dirty queue + Close All.
  await app.press("id:entry-d.txt");
  await app.waitUntil(() => app.value("id:file-view") === "delta");
  await app.press("id:editor-tab-a.txt");
  await app.type("id:file-view", "1");
  await app.waitFor("id:editor-tab-dirty-a.txt");

  await app.press("id:tab-actions");
  await app.chooseMenuItem("Close Saved");
  await app.waitUntil(() => !app.shows("id:editor-tab-d.txt"));
  expect(app.shows("id:editor-tab-b.txt")).toBe(true);
  expect(app.shows("id:editor-tab-a.txt")).toBe(true);

  await app.press("id:entry-d.txt");
  await app.press("id:editor-tab-b.txt");
  await app.press("id:tab-actions");
  await app.chooseMenuItem("Close to the Right");
  await app.waitFor("text:Close a.txt?");
  await app.press("id:close-discard");
  await app.waitUntil(() => !app.shows("id:editor-tab-a.txt") && !app.shows("id:editor-tab-d.txt"));
  expect(app.shows("id:editor-tab-b.txt")).toBe(true);

  await app.press("id:entry-a.txt");
  await app.press("id:editor-tab-b.txt");
  await app.press("id:tab-actions");
  await app.chooseMenuItem("Close Others");
  await app.waitUntil(() => !app.shows("id:editor-tab-a.txt"));

  await app.type("id:file-view-c.txt", "");
  await app.press("id:entry-d.txt");
  await chooseIn(app, "id:tab-actions", "Split down");
  await app.waitFor("id:editor-pane-d.txt");
  expect(app.layout("id:editor-pane-d.txt")!.y).toBeGreaterThan(app.layout("id:editor-pane-c.txt")!.y);

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-close-all-tabs");
  await app.press("id:palette-close-all-tabs");
  await app.waitFor("id:dashboard");
});

test("supports Server status, Stop server, Restart server, and Reload in command palette", async () => {
  const stubs = modules();
  let running = true;
  let pid = 4100;
  const calls: string[] = [];

  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonStatus": () => {
          calls.push("status");
          return JSON.stringify({
            running,
            host: "dev@lab",
            pid: running ? pid : null,
            version: running ? "0.5.0" : null,
            protocolVersion: running ? 8 : null,
            uptimeSecs: running ? 42 : null,
            activeSessions: running ? 2 : null,
            configPath: "/home/dev/.config/outpost/config.json",
          });
        },
        "WorkspaceHost.daemonStop": () => {
          calls.push("stop");
          running = false;
        },
        "WorkspaceHost.daemonRestart": () => {
          calls.push("restart");
          running = true;
          pid++;
          return JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root });
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-server-status");
  await app.press("id:palette-server-status");
  await app.waitFor("id:server-status-banner");
  expect(app.texts().some((text) => text.includes("PID 4100") && text.includes("protocol v8"))).toBe(true);

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-server-stop");
  await app.press("id:palette-server-stop");
  await app.waitUntil(() => app.accessibility("id:status-host")?.label === "dev@lab · Server stopped");
  expect(app.shows("id:reconnect-now")).toBe(true);

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-server-restart");
  await app.press("id:palette-server-restart");
  await app.waitUntil(() => app.accessibility("id:status-host")?.label === "dev@lab · Connected");
  await app.waitUntil(() => app.texts().includes("Daemon restarted"));
  expect(calls).toEqual(["status", "stop", "restart"]);
});

test("resolves Markdown preview links, paths, and task toggles", () => {
  expect(isMarkdownFile("README.md")).toBe(true);
  expect(isMarkdownFile("docs/NOTE.MARKDOWN")).toBe(true);
  expect(isMarkdownFile("pages/intro.mdx")).toBe(true);
  expect(isMarkdownFile("src/main.rs")).toBe(false);

  expect(resolveMarkdownTarget("docs/guide.md", "#section")).toEqual({ kind: "anchor", anchor: "section" });
  expect(resolveMarkdownTarget("docs/guide.md", "https://nsh.dev/docs")).toEqual({ kind: "external", url: "https://nsh.dev/docs" });
  expect(resolveMarkdownTarget("docs/guide.md", "javascript:alert(1)")).toEqual({ kind: "unsupported", url: "javascript:alert(1)" });
  expect(resolveMarkdownTarget("docs/guide.md", "../../etc/passwd")).toEqual({ kind: "outside", url: "../../etc/passwd" });
  expect(resolveMarkdownTarget("docs/guide.md", "../src/main.rs#L12C4")).toEqual({
    kind: "workspace",
    path: "src/main.rs",
    location: { path: "src/main.rs", line: 12, column: 4 },
    anchor: "L12C4",
  });

  const md = [
    "```markdown",
    "- [ ] ignored inside fence",
    "```",
    "- [ ] first task",
    "1. [x] second task",
  ].join("\n");
  const toggled = toggleMarkdownTask(md, 0, true);
  expect(toggled).toContain("- [ ] ignored inside fence");
  expect(toggled).toContain("- [x] first task");
  expect(toggleMarkdownTask(toggled, 1, false)).toContain("1. [ ] second task");
});

test("renders Markdown preview and split mode with Mermaid diagrams and link routing", async () => {
  const stubs = modules();
  const guide = [
    "# Preview Guide",
    "",
    "| Col | Value |",
    "| --- | --- |",
    "| Row | 42 |",
    "",
    "- [ ] Ship preview",
    "",
    "```mermaid",
    "graph TD",
    "  A --> B",
    "```",
    "",
    "Read [Main](../src/main.rs#L1), [Section](#preview-guide), or [nsh](https://nsh.dev).",
  ].join("\n");

  const files: Record<string, string> = {
    "README.md": "# Outpost",
    "src/main.rs": "fn main() {}",
    "docs/guide.md": guide,
  };
  const docsFolder = [{ name: "guide.md", kind: "file" }];
  const withDocsRoot = [...root, { name: "docs", kind: "directory" }];

  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: withDocsRoot }),
        "WorkspaceHost.list": (folder: string) => JSON.stringify(
          folder === "docs" ? docsFolder
            : folder === "src" ? [{ name: "main.rs", kind: "file" }]
              : withDocsRoot,
        ),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path,
          text: files[path] ?? "",
          revision: 0,
          dirty: false,
          conflict: false,
          exists: path in files,
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          files[path] = text;
          return JSON.stringify({ path, text, revision: revision + 1, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({
          path,
          text: files[path] ?? "",
          revision: 0,
          dirty: false,
          conflict: false,
          exists: path in files,
        }),
      },
    },
  });

  // Non-Markdown files do not show preview controls.
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  expect(app.shows("id:markdown-open-preview")).toBe(false);

  // Open docs/guide.md in the Explorer tree.
  await app.waitFor("id:entry-docs");
  await app.press("id:entry-docs");
  await app.waitFor("id:entry-docs/guide.md");
  await app.press("id:entry-docs/guide.md");
  await app.waitFor("id:markdown-open-preview");

  // The preview is a block of its own: it opens to the right of the source and draws the Mermaid block as an image.
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:markdown-preview");
  expect(app.shows("id:block-preview-docs-guide-md")).toBe(true);
  await app.waitFor("id:mermaid-diagram");
  expect(app.shows("id:mermaid-card")).toBe(true);
  expect(app.texts()).toContain("Preview Guide");
  expect(app.texts()).toContain("42");
  expect(app.texts()).toContain("Mermaid diagram");
  // The source tab beside it shows each line on its own; the card's source is one block.
  const cardSource = (text: string) => text.includes("graph TD") && text.includes("A --> B");
  expect(app.texts().some(cardSource)).toBe(false);
  // Source shows the text in place of the drawing, and Diagram brings it back.
  await app.press("id:mermaid-toggle-source");
  await app.waitUntil(() => app.texts().some(cardSource));
  expect(app.shows("id:mermaid-diagram")).toBe(false);
  await app.press("id:mermaid-toggle-source");
  await app.waitFor("id:mermaid-diagram");

  // Copy button copies Mermaid source.
  await app.press("id:mermaid-copy");
  await app.waitUntil(() => app.clipboard() === "graph TD\n  A --> B");

  // The source stays beside it, and the preview follows edits as they are typed.
  expect(app.shows("id:file-view-docs/guide.md")).toBe(true);
  await app.type("id:file-view-docs/guide.md", "\nLiveHeading\n");
  await app.waitUntil(() => app.texts().some((text) => text.includes("LiveHeading")));

  // External link calls openUrl; anchor shows inline notice; workspace-relative link opens target file in editor.
  await app.press("id:markdown-preview >> text:Section");
  await app.waitFor("id:markdown-notice");
  expect(app.texts()).toContain("Anchor: #preview-guide");
  await app.press("id:markdown-preview >> text:nsh");
  expect(app.openedUrls()).toEqual(["https://nsh.dev"]);
  await app.press("id:markdown-preview >> text:Main");
  await app.waitUntil(() => app.value("id:file-view") === "fn main() {}");

  // The command palette and Mod+Shift+M go from the file to its preview and back.
  await app.press("id:entry-docs/guide.md");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("LiveHeading"));
  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-markdown-preview");
  await app.press("id:palette-markdown-preview");
  await app.waitUntil(() => !app.shows("id:file-view"));
  expect(app.shows("id:markdown-preview")).toBe(true);

  await app.keyboard.press("mod+shift+m");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("LiveHeading"));
});


test("highlights log levels, timestamps, and paths with UTF-16 positions", () => {
  const decorations = logDecorations("server.log", "😀 2026-12-12T10:30:00Z ERROR /srv/app/main.rs:12");
  expect(decorations.length).toBe(3);
  expect(decorations[0].range.start.column).toBe(24);
  expect(decorations[1].range.start.column).toBe(3);
  expect(decorations[2].range.start.column).toBe(30);
  expect(logDecorations("server.txt", "ERROR /srv/app").length).toBe(0);
});

test("selects explorer entries, copies paths, renames, and confirms batch deletion", async () => {
  const stubs = modules();
  let entries = [
    { name: "a.txt", kind: "file" },
    { name: "b.txt", kind: "file" },
    { name: "c.txt", kind: "file" },
  ];
  const removed: string[] = [];
  const renamed: string[] = [];
  let dialogReply = "Cancel";
  const app = await open("./App.tsx", {
    width: 1050, height: 700, platform: "linux",
    modules: { "outpost-native": {
      ...stubs["outpost-native"],
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: null, entries }),
      "WorkspaceHost.list": () => JSON.stringify(entries),
      "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({ path, text: path, revision: 0, dirty: false, conflict: false, exists: true }),
      "WorkspaceHost.explorerRename": (from: string, to: string) => {
        renamed.push(`${from}:${to}`);
        entries = entries.map((entry) => entry.name === from ? { ...entry, name: to } : entry);
      },
      "WorkspaceHost.explorerDelete": (path: string) => {
        removed.push(path);
        entries = entries.filter((entry) => entry.name !== path);
      },
    } },
  });
  app.onDialog(() => dialogReply);

  // Checkboxes stay hidden until multi-select is active; only file icons show by default.
  await app.waitFor("id:entry-a.txt");
  expect(app.shows("id:entry-icon-a.txt")).toBe(true);
  expect(app.shows("id:select-entry-a.txt")).toBe(false);

  // Ctrl/Cmd+click enters multi-select mode without opening the file and reveals checkboxes.
  await app.keyboard.down("mod");
  await app.press("id:entry-a.txt");
  await app.keyboard.up("mod");
  await app.waitFor("id:select-entry-a.txt");
  expect(app.shows("id:file-view")).toBe(false);
  expect(app.texts()).toContain("1 selected");

  // Shift+click selects a contiguous range.
  await app.keyboard.down("shift");
  await app.press("id:entry-c.txt");
  await app.keyboard.up("shift");
  expect(app.texts()).toContain("3 selected");
  await app.press("id:explorer-copy-relative");
  await app.waitUntil(() => app.clipboard() === "a.txt\nb.txt\nc.txt");

  // Toggling Select exits multi-select and hides checkboxes again.
  await chooseIn(app, "id:explorer-view-options", "Select files");
  await app.waitUntil(() => !app.shows("id:select-entry-a.txt"));

  // Re-entering via Select toggle shows checkboxes and supports copy, rename, Shift+Down, and delete.
  await chooseIn(app, "id:explorer-view-options", "Select files");
  await app.waitFor("id:select-entry-a.txt");
  await app.press("id:select-entry-a.txt");
  await app.press("id:explorer-copy-path");
  await app.waitUntil(() => app.clipboard() === "/home/dev/project/a.txt");
  await app.press("id:explorer-rename");
  await app.clear("id:explorer-rename-input");
  await app.type("id:explorer-rename-input", "renamed.txt");
  await app.press("id:explorer-rename-save");
  await app.waitFor("id:select-entry-renamed.txt");
  expect(renamed).toEqual(["a.txt:renamed.txt"]);
  await app.press("id:select-entry-renamed.txt");
  await app.keyboard.press("shift+up");
  await app.press("id:explorer-copy-relative");
  await app.waitUntil(() => app.clipboard() === "c.txt\nrenamed.txt");
  await app.press("id:explorer-delete");
  expect(removed).toEqual([]);
  dialogReply = "Delete";
  await app.press("id:explorer-delete");
  await app.waitUntil(() => removed.length === 2);
  expect(removed).toEqual(["c.txt", "renamed.txt"]);
});

test("switches named workspaces, edits names and roots, and scopes state per target", async () => {
  const stubs = modules();
  let currentTarget = "/home/dev/project";
  let stateJson = "{}";
  const filesByTarget: Record<string, Record<string, string>> = {
    "/home/dev/project": { "README.md": "project content", "src/main.rs": "fn project() {}" },
    "/home/dev/other": { "README.md": "other content", "src/main.rs": "fn other() {}" },
    "/home/dev/moved": { "README.md": "moved content", "src/main.rs": "fn moved() {}" },
  };
  const ptysByTarget: Record<string, Array<{ id: string; command: string; agent: string | null }>> = {
    "/home/dev/project": [],
    "/home/dev/other": [],
    "/home/dev/moved": [],
  };

  const makeModules = () => ({
    "outpost-native": {
      ...stubs["outpost-native"],
      "WorkspaceHost.open": () => JSON.stringify({ root: currentTarget, host: null, entries: root }),
      "WorkspaceHost.openTarget": (next: string) => {
        currentTarget = next;
        return JSON.stringify({ root: currentTarget, host: null, entries: root });
      },
      "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
        path,
        text: filesByTarget[currentTarget]?.[path] ?? "",
        revision: 0,
        dirty: false,
        conflict: false,
        exists: true,
      }),
      "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({
        path,
        text: filesByTarget[currentTarget]?.[path] ?? "",
        revision: 0,
        dirty: false,
        conflict: false,
        exists: true,
      }),
      "WorkspaceHost.clientState": () => stateJson,
      "WorkspaceHost.clientStateUpdate": (json: string) => {
        stateJson = json;
        return stateJson;
      },
      "WorkspaceHost.ptyList": () => JSON.stringify(ptysByTarget[currentTarget] ?? []),
    },
  });

  const app = await open("./App.tsx", { width: 1280, height: 720, platform: "linux", modules: makeModules() });
  await app.waitFor("id:project-switcher");
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-rail");
  await app.waitFor("id:workspace-select-project");
  await app.press("id:project-switcher");
  await app.waitUntil(() => !app.shows("id:workspace-rail"));
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "project content");

  // Add second named workspace and switch to it cleanly without carrying open tabs across roots.
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-add");
  await app.press("id:workspace-add");
  await app.type("id:workspace-name", "Other");
  await app.type("id:workspace-target", "/home/dev/other");
  await app.press("id:workspace-save");
  await app.waitFor("id:workspace-select-Other");
  await app.press("id:workspace-select-Other");
  await app.waitUntil(() => currentTarget === "/home/dev/other");
  await app.waitFor("id:dashboard");
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "other content");

  // Switching back restores previous workspace's open tab and content.
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-select-project");
  await app.press("id:workspace-select-project");
  await app.waitUntil(() => currentTarget === "/home/dev/project" && app.value("id:file-view") === "project content");

  // Editing active workspace's name updates rail label without reconnect; editing root triggers immediate switch.
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-edit-project");
  await app.press("id:workspace-edit-project");
  await app.clear("id:workspace-name");
  await app.type("id:workspace-name", "Main");
  await app.press("id:workspace-save");
  await app.waitFor("id:workspace-select-Main");
  expect(currentTarget).toBe("/home/dev/project");

  await app.press("id:workspace-edit-Main");
  await app.clear("id:workspace-target");
  await app.type("id:workspace-target", "/home/dev/moved");
  await app.press("id:workspace-save");
  await app.waitUntil(() => currentTarget === "/home/dev/moved");
  await app.waitFor("id:dashboard");
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "moved content");

  // Removing a non-active workspace succeeds while active entry stays protected.
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-rail");
  expect(app.shows("id:workspace-remove-Main")).toBe(false);
  await app.press("id:workspace-remove-Other");
  await app.waitUntil(() => !app.shows("id:workspace-select-Other"));
});

test("shows Athas status bar metrics, toggles sidebar, and colors git-changed explorer entries", async () => {
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1200,
    height: 700,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.list": () => JSON.stringify([{ name: "main.rs", kind: "file" }]),
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "ui-athas",
          entries: [{ path: "src/main.rs", staged: " ", unstaged: "M", original_path: null }],
        }),
        "WorkspaceHost.lspRequest": (path: string, _language: string, revision: number, feature: string) => JSON.stringify({
          revision,
          servers: [{
            name: "rust-analyzer",
            error: null,
            result: feature === "diagnostics" && path === "src/main.rs"
              ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, message: "Sample warning", severity: 2, source: "rust" }]
              : [],
          }],
        }),
      },
    },
  });

  await app.waitFor("id:status-bar");
  await app.waitFor("id:status-branch");
  expect(app.texts()).toContain("ui-athas*");
  expect(app.texts()).toContain("dev@lab");
  expect(app.accessibility("id:status-host")?.label).toBe("dev@lab · Connected");
  expect(app.shows("id:status-problems")).toBe(true);
  expect(app.spanStyle("id:entry-src >> text:src").color.startsWith(colors.git.modified)).toBe(true);
  expect(app.spanStyle("id:entry-README.md >> text:README.md").color.startsWith(colors.foreground)).toBe(true);

  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  expect(app.spanStyle("id:entry-src/main.rs >> text:main.rs").color.startsWith(colors.git.modified)).toBe(true);
  await app.press("id:entry-src/main.rs");
  await app.waitUntil(() => app.value("id:file-view") === "fn main() {}");

  await app.waitFor("id:status-cursor");
  await app.waitFor("id:status-language");
  expect(app.texts()).toContain("Ln 1, Col 1");
  expect(app.texts()).toContain("Rust");
  await app.waitUntil(() => app.accessibility("id:status-problems")?.label?.includes("Errors 0 · Warnings 1") === true);

  await app.press("id:status-problems");
  await app.waitFor("id:problems-panel");

  await app.press("id:toggle-sidebar");
  await app.waitUntil(() => !app.shows("id:entry-src/main.rs"));
  await app.press("id:toggle-sidebar");
  await app.waitFor("id:entry-src/main.rs");
});

test("pastes an image into a Markdown file as a file beside it and a link", async () => {
  const stubs = modules();
  const shot = new URL("./docs/images/ui-status-bar.png", import.meta.url).href;
  const saved: Array<{ folder: string; extension: string }> = [];
  const texts: Record<string, string> = { "docs/notes.md": "# Notes\n", "docs/notes.txt": "Plain\n" };
  let refuse = false;
  const buffer = (path: string) => JSON.stringify({ path, text: texts[path] ?? "", revision: 0, dirty: false, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "docs", kind: "directory" }] }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "docs"
          ? [{ name: "notes.md", kind: "file" }, { name: "notes.txt", kind: "file" }]
          : [{ name: "docs", kind: "directory" }]),
        "WorkspaceHost.bufferOpen": buffer,
        "WorkspaceHost.bufferRefresh": buffer,
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          texts[path] = text;
          return JSON.stringify({ path, text, revision: revision + 1, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.fsSaveImage": (folder: string, extension: string) => {
          if (refuse) throw new Error("No space left on device");
          saved.push({ folder, extension });
          return `${folder}/image${saved.length > 1 ? `-${saved.length - 1}` : ""}.${extension}`;
        },
      },
    },
  });

  await app.waitFor("id:entry-docs");
  await app.press("id:entry-docs");
  await app.waitFor("id:entry-docs/notes.md");
  await app.press("id:entry-docs/notes.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Notes\n");
  await app.type("id:file-view", "");
  await app.keyboard.press("ctrl+end");
  await app.paste("id:file-view", { files: [shot] });
  await app.waitUntil(() => app.value("id:file-view") === "# Notes\n![image](image.png)");
  expect(saved).toEqual([{ folder: "docs", extension: "png" }]);

  // Text wins over a picture of it, and text alone is an ordinary paste.
  await app.paste("id:file-view", { text: " cell", files: [shot] });
  await app.waitUntil(() => app.value("id:file-view") === "# Notes\n![image](image.png) cell");
  expect(saved.length).toBe(1);

  // A failed save leaves the text alone and says why.
  refuse = true;
  await app.paste("id:file-view", { files: [shot] });
  await app.waitUntil(() => app.texts().some((text) => text.includes("No space left on device")));
  expect(app.value("id:file-view")).toBe("# Notes\n![image](image.png) cell");
  refuse = false;

  // Other files take no images.
  await app.press("id:entry-docs/notes.txt");
  await app.waitUntil(() => app.value("id:file-view") === "Plain\n");
  await app.paste("id:file-view", { files: [shot] });
  await app.wait(100);
  expect(saved.length).toBe(1);
  expect(app.value("id:file-view")).toBe("Plain\n");
});

test("supports hover, snippet completions with additional edits, and signature help", async () => {
  const stubs = modules();
  const lspCalls: Array<{ feature: string; position: { line: number; column: number } | null; text: string }> = [];
  const initialPython = "def ok(): pass\n";
  let pythonText = initialPython;
  let pythonRev = 0;
  let heldCompletion: Promise<void> | undefined;

  const app = await open("./App.tsx", {
    width: 1100,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project",
          host: "dev@lab",
          entries: [{ name: "main.py", kind: "file" }],
        }),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path,
          text: pythonText,
          revision: pythonRev,
          dirty: false,
          conflict: false,
          exists: true,
        }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({
          path,
          text: pythonText,
          revision: pythonRev,
          dirty: false,
          conflict: false,
          exists: true,
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          pythonText = text;
          pythonRev = revision + 1;
          return JSON.stringify({ path, text, revision: pythonRev, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.lspRequest": (
          _path: string,
          _language: string,
          revision: number,
          feature: string,
          line: number | null,
          character: number | null,
        ) => {
          lspCalls.push({
            feature,
            position: line !== null && character !== null ? { line, column: character } : null,
            text: pythonText,
          });
          if (feature === "hover") {
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: {
                  contents: {
                    kind: "markdown",
                    value: [
                      "```python",
                      "def ok() -> None",
                      "```",
                      "---",
                      "Hover docs for ok()",
                      "",
                      "x".repeat(180),
                    ].join("\n"),
                  },
                },
              }],
            });
          }
          if (feature === "completion") {
            const late = heldCompletion;
            heldCompletion = undefined;
            const items = [
              {
                label: "build_call",
                kind: 15,
                detail: "snippet",
                documentation: { kind: "markdown", value: "Multi-placeholder snippet" },
                insertText: "build_call(${1:first}, ${2:second})",
                insertTextFormat: 2,
              },
              {
                label: "greet_imported",
                kind: 3,
                detail: "(name, age)",
                documentation: { kind: "markdown", value: "Auto-imported function" },
                insertText: "greet_imported",
                additionalTextEdits: [{
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                  newText: "from helpers import greet_imported\n",
                }],
              },
            ];
            const answer = JSON.stringify({
              revision,
              servers: [{ name: "ty", error: null, result: { isIncomplete: false, items } }],
            });
            return late ? late.then(() => answer) : answer;
          }
          if (feature === "signature_help") {
            const targetLine = line !== null ? (pythonText.split("\n")[line] ?? "") : "";
            const beforeCaret = character !== null ? targetLine.slice(0, character) : targetLine;
            if (!beforeCaret.includes("(")) {
              return JSON.stringify({ revision, servers: [{ name: "ty", error: null, result: null }] });
            }
            const activeParameter = beforeCaret.includes(",") ? 1 : 0;
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: {
                  activeSignature: 0,
                  activeParameter,
                  signatures: [
                    {
                      label: "greet(name: str, age: int = 0) -> str",
                      documentation: "Format a greeting.",
                      parameters: [
                        { label: [6, 15], documentation: "User name" },
                        { label: [17, 29], documentation: "User age" },
                      ],
                    },
                    {
                      label: "greet(name: str) -> str",
                      documentation: "Single-argument overload.",
                      parameters: [{ label: "name: str", documentation: "User name" }],
                    },
                  ],
                },
              }],
            });
          }
          return JSON.stringify({ revision, servers: [] });
        },
      },
    },
  });

  await app.waitFor("id:entry-main.py");
  await app.press("id:entry-main.py");
  await app.waitUntil(() => app.value("id:file-view") === initialPython);

  const typeKeys = async (text: string) => {
    for (const ch of text) {
      if (ch === "\n") await app.keyboard.press("enter");
      else if (ch === " ") await app.keyboard.press("space");
      else if (ch === "(") await app.keyboard.press("shift+9");
      else if (ch === ")") await app.keyboard.press("shift+0");
      else await app.keyboard.press(ch);
      await app.wait(20);
    }
  };

  // 1. Snippet completion expands placeholders and navigates stops with Tab.
  await app.type("id:file-view", "");
  await app.keyboard.press("ctrl+end");
  await typeKeys("bu");
  await app.waitFor("text:build_call");
  await app.keyboard.press("enter");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("build_call(first, second)"));
  await typeKeys("one");
  await app.keyboard.press("tab");
  await typeKeys("two");
  await app.waitUntil(() => app.value("id:file-view") === "def ok(): pass\nbuild_call(one, two)");

  // 2. Completion with additionalTextEdits inserts auto-import at line 0 and syncs bufferEdit.
  await app.keyboard.press("escape");
  await app.keyboard.press("ctrl+end");
  await app.keyboard.press("enter");
  await typeKeys("gr");
  await app.waitFor("text:greet_imported");
  await app.keyboard.press("enter");
  await app.waitUntil(() =>
    app.value("id:file-view") === "from helpers import greet_imported\ndef ok(): pass\nbuild_call(one, two)\ngreet_imported"
    && pythonText === "from helpers import greet_imported\ndef ok(): pass\nbuild_call(one, two)\ngreet_imported",
  );

  // One undo takes the item and its import back together, one redo brings both.
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => app.value("id:file-view") === "def ok(): pass\nbuild_call(one, two)\ngr");
  await app.keyboard.press("mod+shift+z");
  await app.waitUntil(() =>
    app.value("id:file-view") === "from helpers import greet_imported\ndef ok(): pass\nbuild_call(one, two)\ngreet_imported",
  );
  await app.keyboard.press("ctrl+end");

  // An answer that comes after more of the word was typed still ends in a list.
  await app.keyboard.press("enter");
  let release = () => {};
  heldCompletion = new Promise<void>((resolve) => { release = resolve; });
  const asked = () => lspCalls.filter((call) => call.feature === "completion").length;
  const before = asked();
  await typeKeys("g");
  await app.waitUntil(() => asked() === before + 1);
  await typeKeys("re");
  await app.waitUntil(() => pythonText.endsWith("\ngre"));
  // The editor shows the word already, so the list is one more of it.
  const shown = () => app.texts().filter((text) => text.includes("greet_imported")).length;
  const inText = shown();
  release();
  await app.waitUntil(() => shown() > inText);
  expect(asked()).toBe(before + 2);
  await app.keyboard.press("escape");
  for (let i = 0; i < 4; i++) await app.keyboard.press("backspace");
  await app.waitUntil(() => pythonText.endsWith("\ngreet_imported"));

  // 3. Typing '(' triggers signature help; overload switch and ',' parameter progression work; ')' dismisses.
  await typeKeys("(");
  await app.waitFor("id:lsp-signature-help");
  expect(app.texts()).toContain("greet(name: str, age: int = 0) -> str");
  expect(app.texts()).toContain("name: str: User name");
  expect(app.texts()).toContain("1/2");
  await app.press("id:lsp-signature-next");
  await app.waitUntil(() => app.texts().includes("2/2"));
  await app.press("id:lsp-signature-prev");
  await app.waitUntil(() => app.texts().includes("1/2"));
  await typeKeys("1, ");
  await app.waitUntil(() => app.texts().includes("age: int = 0: User age"));
  await typeKeys("2)");
  await app.waitUntil(() => !app.shows("id:lsp-signature-help"));

  // 4. Manual signature help shortcut re-opens inside arguments and Escape dismisses it.
  await app.keyboard.press("left");
  await app.keyboard.press("mod+shift+space");
  await app.waitFor("id:lsp-signature-help");
  expect(app.texts()).toContain("age: int = 0: User age");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:lsp-signature-help"));

  // 5. Hover over word in editor displays lsp-hover card.
  await app.hover("text:def ok(): pass");
  await app.waitFor("id:lsp-hover");
  expect(app.texts()).toContain("def ok() -> None");
  expect(app.texts()).toContain("Hover docs for ok()");
  expect(app.texts().some((text) => text.includes("```"))).toBe(false);
  expect(app.shows("id:lsp-hover-rule")).toBe(true);
  const box = app.layout("id:lsp-hover");
  const docs = app.layout("text:Hover docs for ok()");
  expect(box).toBeTruthy();
  expect(docs).toBeTruthy();
  expect(box!.width).toBeLessThanOrEqual(420);
  expect(box!.height).toBeGreaterThan(40);
  expect(box!.height).toBeLessThan(280);
  expect(box!.clipped).toBe(false);
  expect(docs!.clipped).toBe(false);
  expect(docs!.y + docs!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
});

test("tracks bounded workspace navigation history across back and forward jumps", () => {
  const nav = createNavigationHistory(3);
  const a1 = { path: "a.py", line: 10, column: 4 };
  const b1 = { path: "b.py", line: 2, column: 1 };
  const c1 = { path: "c.py", line: 7, column: 3 };
  const c2 = { path: "c.py", line: 19, column: 8 };
  const d1 = { path: "d.py", line: 1, column: 1 };

  expect(nav.canGoBack()).toBe(false);
  expect(nav.canGoForward()).toBe(false);
  nav.push(a1, a1);
  expect(nav.canGoBack()).toBe(false);
  nav.push(a1, b1);
  nav.push(b1, c1);
  nav.push(c2, d1);
  expect(nav.back()).toEqual([a1, b1, c2]);

  const back1 = nav.stepBack({ path: "d.py", line: 4, column: 2 });
  expect(back1).toEqual(c2);
  expect(nav.canGoForward()).toBe(true);
  const back2 = nav.stepBack(c2);
  expect(back2).toEqual(b1);
  const fwd1 = nav.stepForward(b1);
  expect(fwd1).toEqual(c2);

  nav.push(c2, d1);
  expect(nav.canGoForward()).toBe(false);
  nav.clear();
  expect(nav.canGoBack()).toBe(false);
  expect(nav.canGoForward()).toBe(false);
});

test("supports references, implementations, document and workspace symbols, and navigation history", async () => {
  const stubs = modules();
  const mainText = "import helpers\n\ndef run():\n    return helpers.calc(1)\n";
  const helpersText = "def helper_base(v):\n    return v\n\ndef calc(x):\n    return x + 1\n";
  const implText = "def calc_fast(x):\n    return x * 2\n";
  const files = new Map<string, string>([
    ["main.py", mainText],
    ["helpers.py", helpersText],
    ["impl.py", implText],
  ]);

  const app = await open("./App.tsx", {
    width: 1200,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project",
          host: "dev@lab",
          entries: [
            { name: "main.py", kind: "file" },
            { name: "helpers.py", kind: "file" },
            { name: "impl.py", kind: "file" },
          ],
        }),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path,
          text: files.get(path) ?? "",
          revision: 0,
          dirty: false,
          conflict: false,
          exists: files.has(path),
        }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({
          path,
          text: files.get(path) ?? "",
          revision: 0,
          dirty: false,
          conflict: false,
          exists: files.has(path),
        }),
        "WorkspaceHost.lspResolveMany": (urisJson: string) => JSON.stringify({
          paths: (JSON.parse(urisJson) as string[]).map((uri) =>
            uri.startsWith("file:///home/dev/project/")
              ? uri.replace(/^file:\/\/(?:localhost)?\/home\/dev\/project\//, "")
              : null),
        }),
        "WorkspaceHost.lspWorkspaceSymbols": (query: string) => {
          const all = [
            {
              name: "calc",
              kind: 12,
              containerName: "helpers",
              location: {
                uri: "file:///home/dev/project/helpers.py",
                range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } },
              },
            },
            {
              name: "calc_fast",
              kind: 12,
              containerName: "impl",
              location: {
                uri: "file:///home/dev/project/impl.py",
                range: { start: { line: 0, character: 4 }, end: { line: 0, character: 13 } },
              },
            },
          ];
          const filtered = query ? all.filter((item) => item.name.includes(query)) : all;
          return JSON.stringify({ servers: [{ name: "ty", error: null, result: filtered }] });
        },
        "WorkspaceHost.lspRequest": (
          path: string,
          _language: string,
          revision: number,
          feature: string,
          line?: number,
        ) => {
          if (feature === "definition") {
            const local = { start: { line: 0, character: 7 }, end: { line: 0, character: 14 } };
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: path === "main.py" && line === 2 ? [{
                  targetUri: "file:///home/dev/project/main.py",
                  targetSelectionRange: local,
                  targetRange: { start: { line: 0, character: 0 }, end: local.end },
                }] : [{
                  uri: "file:///home/dev/project/helpers.py",
                  range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } },
                }],
              }],
            });
          }
          if (feature === "references") {
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: [
                  { uri: "file:///home/dev/project/main.py", range: { start: { line: 3, character: 19 }, end: { line: 3, character: 23 } } },
                  { uri: "file:///home/dev/project/helpers.py", range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } } },
                  { uri: "file:///usr/lib/python3/stdlib.py", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } },
                ],
              }],
            });
          }
          if (feature === "implementation") {
            if (path === "impl.py") {
              return JSON.stringify({
                revision,
                servers: [{
                  name: "ty",
                  error: null,
                  result: [
                    { uri: "file:///home/dev/project/main.py", range: { start: { line: 2, character: 4 }, end: { line: 2, character: 7 } } },
                  ],
                }],
              });
            }
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: [
                  { uri: "file:///home/dev/project/helpers.py", range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } } },
                  { uri: "file:///home/dev/project/impl.py", range: { start: { line: 1, character: 4 }, end: { line: 1, character: 10 } } },
                ],
              }],
            });
          }
          if (feature === "document_symbols") {
            return JSON.stringify({
              revision,
              servers: [{
                name: "ty",
                error: null,
                result: [
                  {
                    name: path === "helpers.py" ? "HelperClass" : "run",
                    kind: 12,
                    range: { start: { line: 2, character: 0 }, end: { line: 3, character: 10 } },
                    selectionRange: { start: { line: 2, character: 4 }, end: { line: 2, character: 7 } },
                    children: [
                      {
                        name: "inner_step",
                        kind: 6,
                        range: { start: { line: 3, character: 4 }, end: { line: 3, character: 20 } },
                        selectionRange: { start: { line: 3, character: 4 }, end: { line: 3, character: 14 } },
                      },
                    ],
                  },
                ],
              }],
            });
          }
          return JSON.stringify({ revision, servers: [] });
        },
      },
    },
  });

  await app.waitFor("id:entry-main.py");
  await app.press("id:entry-main.py");
  await app.waitUntil(() => app.value("id:file-view") === mainText);

  // Move caret to line 4 column 12 of main.py and jump to Definition via F12.
  await app.type("id:file-view", "");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  for (let i = 0; i < 11; i++) await app.keyboard.press("right");
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 12"));

  await app.keyboard.press("f12");
  await app.waitUntil(() => app.value("id:file-view") === helpersText);
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 5"));

  // Navigate back preserves departure cursor in main.py (Ln 4, Col 12) and forward returns to helpers.py (Ln 4, Col 5).
  expect(app.enabled("id:nav-back")).toBe(true);
  await app.press("id:nav-back");
  await app.waitUntil(() => app.value("id:file-view") === mainText);
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 12"));
  expect(app.enabled("id:nav-forward")).toBe(true);
  await app.press("id:nav-forward");
  await app.waitUntil(() => app.value("id:file-view") === helpersText);
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 5"));

  // Find References via Shift+F12 opens Locations panel, shows external URI disabled, filters, and jumps.
  await app.keyboard.press("shift+f12");
  await app.waitFor("id:lsp-locations-panel");
  expect(app.texts()).toContain("References (3)");
  expect(app.enabled("id:lsp-location-2")).toBe(false);
  await app.type("id:locations-filter", "main.py");
  await app.waitUntil(() => app.texts().includes("References (1)"));
  await app.press("id:lsp-location-0");
  await app.waitUntil(() => app.value("id:file-view") === mainText);
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 20"));

  // Context menu opens Find References and Go to Implementation opens multiple implementations list.
  await app.rightClick("text:def run():");
  await app.chooseMenuItem("Go to Implementation");
  await app.waitUntil(() => app.texts().includes("Implementations (2)"));
  await app.press("id:lsp-location-1");
  await app.waitUntil(() => app.value("id:file-view") === implText);
  await app.waitUntil(() => app.texts().includes("Ln 2, Col 5"));
  await app.press("id:close-locations");
  await app.waitUntil(() => !app.shows("id:lsp-locations-panel"));

  // Document Symbols palette (Mod+Shift+O) lists nested symbols, filters, and jumps inside current file.
  await app.keyboard.press("alt+[");
  await app.waitUntil(() => app.value("id:file-view") === mainText);
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+shift+o");
  await app.waitFor("id:palette-query");
  await app.waitFor("text:Function: run");
  expect(app.texts()).toContain("Method: inner_step");
  await app.type("id:palette-query", "inner");
  await app.waitUntil(() => !app.shows("text:Function: run"));
  await app.submit("id:palette-query");
  await app.waitUntil(() => app.texts().includes("Ln 4, Col 5"));

  // Workspace Symbols palette (Mod+T) searches workspace symbols and jumps across files, with Back/Forward shortcuts.
  await app.keyboard.press("mod+t");
  await app.waitFor("id:palette-query");
  await app.type("id:palette-query", "fast");
  await app.waitFor("text:Function: calc_fast");
  await app.submit("id:palette-query");
  await app.waitUntil(() => app.value("id:file-view") === implText);
  await app.waitUntil(() => app.texts().includes("Ln 1, Col 5"));

  await app.keyboard.press("alt+[");
  await app.waitUntil(() => app.value("id:file-view") === mainText && app.texts().includes("Ln 4, Col 5"));
  await app.keyboard.press("alt+]");
  await app.waitUntil(() => app.value("id:file-view") === implText && app.texts().includes("Ln 1, Col 5"));

  // Mod+F12 jumps directly when a single workspace implementation is returned.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+f12");
  await app.waitUntil(() => app.value("id:file-view") === mainText && app.texts().includes("Ln 3, Col 5"));

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Go to Definition");
  await app.press("id:palette-definition");
  await app.waitUntil(() => app.value("id:file-view") === mainText && app.texts().includes("Ln 1, Col 8"));
});

test("renames symbols and applies code actions with diff preview across open and closed files", async () => {
  const disk = new Map<string, string>([
    ["main.py", "def greet():\n    return greet_helper()\n"],
    ["helpers.py", "def greet_helper():\n    return 1\n"],
  ]);
  const buffers = new Map<string, { text: string; baseline: string; revision: number }>([
    ["main.py", { text: disk.get("main.py")!, baseline: disk.get("main.py")!, revision: 0 }],
    ["helpers.py", { text: disk.get("helpers.py")!, baseline: disk.get("helpers.py")!, revision: 0 }],
  ]);
  const proposals = new Map<string, {
    title: string;
    failApply?: string;
    openTarget: { path: string; newText: string };
    diskTarget?: { path: string; newText: string };
  }>();
  let nextProposal = 1;
  let canceledProposals = 0;

  const bufferJson = (path: string) => {
    const b = buffers.get(path);
    if (!b) throw new Error(`missing buffer ${path}`);
    return JSON.stringify({
      path,
      text: b.text,
      revision: b.revision,
      dirty: b.text !== b.baseline,
      conflict: false,
      exists: true,
    });
  };

  const base = modules()["outpost-native"];
  const mainUri = "file:///home/dev/project/main.py";
  const helpersUri = "file:///home/dev/project/helpers.py";
  const diag = {
    range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } },
    message: "Missing greeting docstring",
    source: "fake",
    severity: 2,
  };

  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...base,
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project",
          host: "dev@lab",
          entries: [
            { name: "main.py", kind: "file" },
            { name: "helpers.py", kind: "file" },
          ],
        }),
        "WorkspaceHost.openTarget": () => JSON.stringify({
          root: "/home/dev/project",
          host: "dev@lab",
          entries: [
            { name: "main.py", kind: "file" },
            { name: "helpers.py", kind: "file" },
          ],
        }),
        "WorkspaceHost.list": () => JSON.stringify([
          { name: "main.py", kind: "file" },
          { name: "helpers.py", kind: "file" },
        ]),
        "WorkspaceHost.read": (path: string) => disk.get(path) ?? "",
        "WorkspaceHost.bufferOpen": bufferJson,
        "WorkspaceHost.bufferRefresh": bufferJson,
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          const entry = buffers.get(path)!;
          if (entry.revision !== revision) throw new Error("buffer revision changed; refresh before editing");
          if (entry.text !== text) {
            entry.revision += 1;
            entry.text = text;
          }
          return bufferJson(path);
        },
        "WorkspaceHost.lspRequest": (path: string, _lang: string, revision: number, feature: string) => {
          if (feature === "diagnostics" && path === "main.py") {
            return JSON.stringify({ revision, servers: [{ name: "fake", error: null, result: [diag] }] });
          }
          return JSON.stringify({ revision, servers: [] });
        },
        "WorkspaceHost.lspPrepareRename": () => JSON.stringify({
          can_rename: true,
          range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } },
          placeholder: "greet",
          fallback: false,
          error: null,
        }),
        "WorkspaceHost.lspRename": (_path: string, _lang: string, revision: number, _l: number, _c: number, newName: string) => {
          if (newName === "stale_fail") {
            return JSON.stringify({
              revision,
              servers: [{
                name: "fake",
                error: null,
                result: { __mode: "fail", newName },
              }],
            });
          }
          return JSON.stringify({
            revision,
            servers: [{
              name: "fake",
              error: null,
              result: {
                changes: {
                  [mainUri]: [{ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } }, newText: newName }],
                  [helpersUri]: [{ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 16 } }, newText: `${newName}_helper` }],
                },
              },
            }],
          });
        },
        "WorkspaceHost.lspCodeActions": (_path: string, _lang: string, revision: number) => JSON.stringify({
          revision,
          servers: [{
            name: "fake",
            error: null,
            result: [
              {
                title: "Add greeting comment",
                kind: "quickfix",
                isPreferred: true,
                data: { step: "resolve-me" },
              },
              {
                title: "Organize imports command",
                kind: "source.organizeImports",
                command: { title: "Organize imports", command: "fake.organize", arguments: [mainUri] },
              },
              {
                title: "Insert quick fix",
                kind: "quickfix",
                edit: { changes: { [mainUri]: [{
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                  newText: "# direct fix\n",
                }] } },
              },
            ],
          }],
        }),
        "WorkspaceHost.lspCodeActionResolve": (server: string, actionJson: string) => {
          const parsed = JSON.parse(actionJson);
          return JSON.stringify({
            server,
            action: {
              ...parsed,
              edit: {
                __mode: "fix",
              },
            },
          });
        },
        "WorkspaceHost.lspExecuteCommand": () => {
          const entry = buffers.get("main.py")!;
          entry.revision += 1;
          entry.text = "# imports organized\n" + entry.text;
          return JSON.stringify({
            result: { ok: true },
            applied_files: ["main.py"],
            buffers: [{
              path: "main.py",
              text: entry.text,
              revision: entry.revision,
              dirty: entry.text !== entry.baseline,
              conflict: false,
              exists: true,
              deleted: false,
            }],
          });
        },
        "WorkspaceHost.lspWorkspaceEditPreview": (title: string | null, editJson: string) => {
          const id = `edit-${nextProposal++}`;
          const parsed = JSON.parse(editJson);
          const openMain = buffers.get("main.py")!;
          if (parsed.__mode === "fix" || (parsed.changes?.[mainUri] && !parsed.changes?.[helpersUri])) {
            const insertion = parsed.__mode === "fix" ? "# fixed\n" : parsed.changes[mainUri][0].newText;
            const nextMain = insertion + openMain.text;
            proposals.set(id, {
              title: title ?? "Fix",
              openTarget: { path: "main.py", newText: nextMain },
            });
            return JSON.stringify({
              proposal_id: id,
              title: title ?? "Fix",
              files: [{
                kind: "edit",
                path: "main.py",
                old_text: openMain.text,
                new_text: nextMain,
                old_exists: true,
                new_exists: true,
                open_buffer: true,
                dirty_before: openMain.text !== openMain.baseline,
                edit_count: 1,
              }],
            });
          }
          if (parsed.__mode === "fail") {
            proposals.set(id, {
              title: title ?? "Stale failure",
              failApply: "File helpers.py modified on disk since preview",
              openTarget: { path: "main.py", newText: openMain.text.replace("hello", "stale_fail") },
            });
            return JSON.stringify({
              proposal_id: id,
              title: title ?? "Stale failure",
              files: [{
                kind: "edit",
                path: "main.py",
                old_text: openMain.text,
                new_text: openMain.text.replace("hello", "stale_fail"),
                old_exists: true,
                new_exists: true,
                open_buffer: true,
                dirty_before: true,
                edit_count: 1,
              }],
            });
          }
          const newMain = openMain.text.replace("def greet():", "def hello():");
          const oldHelper = disk.get("helpers.py")!;
          const newHelper = oldHelper.replace("greet_helper", "hello_helper");
          proposals.set(id, {
            title: title ?? "Rename",
            openTarget: { path: "main.py", newText: newMain },
            diskTarget: { path: "helpers.py", newText: newHelper },
          });
          return JSON.stringify({
            proposal_id: id,
            title: title ?? "Rename",
            files: [
              {
                kind: "edit",
                path: "main.py",
                old_text: openMain.text,
                new_text: newMain,
                old_exists: true,
                new_exists: true,
                open_buffer: true,
                dirty_before: openMain.text !== openMain.baseline,
                edit_count: 1,
              },
              {
                kind: "edit",
                path: "helpers.py",
                old_text: oldHelper,
                new_text: newHelper,
                old_exists: true,
                new_exists: true,
                open_buffer: false,
                dirty_before: false,
                edit_count: 1,
              },
            ],
          });
        },
        "WorkspaceHost.lspWorkspaceEditApply": (proposalId: string) => {
          const prop = proposals.get(proposalId);
          proposals.delete(proposalId);
          if (!prop) throw new Error("proposal missing");
          if (prop.failApply) throw new Error(prop.failApply);
          const openEntry = buffers.get(prop.openTarget.path)!;
          openEntry.revision += 1;
          openEntry.text = prop.openTarget.newText;
          const applied = [prop.openTarget.path];
          if (prop.diskTarget) {
            disk.set(prop.diskTarget.path, prop.diskTarget.newText);
            const helperBuf = buffers.get(prop.diskTarget.path)!;
            helperBuf.baseline = prop.diskTarget.newText;
            helperBuf.text = prop.diskTarget.newText;
            applied.push(prop.diskTarget.path);
          }
          return JSON.stringify({
            proposal_id: proposalId,
            applied_files: applied,
            buffers: [{
              path: prop.openTarget.path,
              text: openEntry.text,
              revision: openEntry.revision,
              dirty: openEntry.text !== openEntry.baseline,
              conflict: false,
              exists: true,
              deleted: false,
            }],
          });
        },
        "WorkspaceHost.lspWorkspaceEditCancel": (proposalId: string) => {
          proposals.delete(proposalId);
          canceledProposals++;
          return "";
        },
      },
    },
  });

  // Open main.py and make an unsaved buffer edit so Rename exercises open dirty buffer + closed disk file.
  await app.waitFor("id:entry-main.py");
  await app.press("id:entry-main.py");
  await app.waitFor("id:file-view");
  await app.type("id:file-view", "");
  await app.keyboard.press("down");
  await app.keyboard.press("end");
  await app.keyboard.press("enter");
  for (const ch of "x = 1") {
    await app.keyboard.press(ch === " " ? "space" : ch);
    await app.wait(15);
  }
  await app.waitFor("id:editor-tab-dirty-main.py");

  const setRenameInput = async (name: string) => {
    await app.type("id:lsp-rename-input", "");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:lsp-rename-input", name);
  };

  // Move to `greet` and press F2 -> prepareRename fills placeholder, submit opens preview.
  await app.keyboard.press("up");
  await app.keyboard.press("up");
  await app.keyboard.press("home");
  for (let i = 0; i < 4; i++) await app.keyboard.press("right");
  await app.keyboard.press("f2");
  await app.waitFor("id:lsp-rename-modal");
  expect(app.value("id:lsp-rename-input")).toBe("greet");
  await setRenameInput("hello");
  await app.submit("id:lsp-rename-input");
  await app.waitFor("id:lsp-workspace-edit-preview");
  expect(app.shows("id:lsp-edit-diff")).toBe(true);
  expect(app.shows("id:lsp-edit-file-0")).toBe(true);
  expect(app.shows("id:lsp-edit-file-1")).toBe(true);

  // Switch preview file & toggle unified/split, then Cancel leaves buffers & disk unchanged.
  await app.press("id:lsp-edit-file-1");
  await app.press("id:lsp-edit-layout");
  await app.waitUntil(() => app.accessibility("id:lsp-edit-layout")?.label === "Show side by side");
  await app.press("id:lsp-edit-cancel");
  await app.waitUntil(() => !app.shows("id:lsp-workspace-edit-preview"));
  expect(canceledProposals).toBe(1);
  expect(app.value("id:file-view")).toContain("def greet():");
  expect(disk.get("helpers.py")).toContain("def greet_helper():");

  // Re-trigger F2, submit, and Apply: updates dirty main.py buffer AND closed helpers.py on disk.
  await app.type("id:file-view", "");
  await app.keyboard.press("f2");
  await app.waitFor("id:lsp-rename-modal");
  await setRenameInput("hello");
  await app.press("id:lsp-rename-submit");
  await app.waitFor("id:lsp-workspace-edit-preview");
  await app.press("id:lsp-edit-apply");
  await app.waitUntil(() => !app.shows("id:lsp-workspace-edit-preview"));
  await app.waitUntil(() => app.value("id:file-view")!.includes("def hello():"));
  expect(app.shows("id:editor-tab-dirty-main.py")).toBe(true);
  expect(disk.get("helpers.py")).toContain("def hello_helper():");

  // Trigger Code Actions (Mod+.) -> deferred resolve + preview -> Apply.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+.");
  await app.waitFor("id:lsp-code-actions-menu");
  expect(app.texts()).toContain("Add greeting comment");
  expect(app.texts()).toContain("Preferred");
  await app.press("id:lsp-code-action-0");
  await app.waitFor("id:lsp-workspace-edit-preview");
  await app.press("id:lsp-edit-apply");
  await app.waitUntil(() => !app.shows("id:lsp-workspace-edit-preview"));
  await app.waitUntil(() => app.value("id:file-view")!.startsWith("# fixed\n"));

  await app.type("id:file-view", "");
  await app.keyboard.press("mod+.");
  await app.press("text:Insert quick fix");
  await app.press("id:lsp-edit-apply");
  await app.waitUntil(() => app.value("id:file-view")!.startsWith("# direct fix\n# fixed\n"));

  // Command code action runs lspExecuteCommand and applies server-pushed buffer update directly.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+.");
  await app.waitFor("id:lsp-code-actions-menu");
  await app.press("text:Organize imports command");
  await app.waitUntil(() => app.value("id:file-view")!.startsWith("# imports organized\n"));

  // Failed Apply keeps buffer content intact and surfaces the error inside preview until cancelled.
  const beforeFail = app.value("id:file-view")!;
  await app.type("id:file-view", "");
  await app.keyboard.press("f2");
  await app.waitFor("id:lsp-rename-modal");
  await setRenameInput("stale_fail");
  await app.submit("id:lsp-rename-input");
  await app.waitFor("id:lsp-workspace-edit-preview");
  await app.press("id:lsp-edit-apply");
  await app.waitFor("id:lsp-edit-error");
  expect(app.texts().join(" ")).toContain("modified on disk");
  await app.press("id:lsp-edit-cancel");
  await app.waitUntil(() => !app.shows("id:lsp-workspace-edit-preview"));
  expect(app.value("id:file-view")).toBe(beforeFail);
});

test("inspects language server status, views logs, and controls start/stop/restart", async () => {
  type SimServer = {
    name: string;
    command: string;
    languages: string[];
    features: string[];
    state: "running" | "stopped" | "restarting" | "error";
    pid: number | null;
    last_error: string | null;
    progress: string | null;
    logs: Array<{ timestamp_secs: number; source: string; level: string; message: string }>;
  };
  let nextPid = 4200;
  const servers: SimServer[] = [
    {
      name: "ty",
      command: "ty",
      languages: ["python"],
      features: ["diagnostics", "hover", "rename"],
      state: "running",
      pid: 4100,
      last_error: null,
      progress: "Indexing python workspace",
      logs: [
        { timestamp_secs: 1, source: "lifecycle", level: "info", message: "started ty (pid 4100)" },
        { timestamp_secs: 2, source: "logMessage", level: "info", message: "ty ready" },
      ],
    },
    {
      name: "ruff",
      command: "ruff",
      languages: ["python"],
      features: ["diagnostics", "code_actions"],
      state: "error",
      pid: null,
      last_error: "ruff exited with status 1",
      progress: null,
      logs: [
        { timestamp_secs: 1, source: "stderr", level: "stderr", message: "ruff failed: bad config" },
      ],
    },
  ];
  const snapshotStatuses = () => JSON.stringify({
    servers: servers.map((s) => ({
      name: s.name,
      command: s.command,
      languages: s.languages,
      features: s.features,
      state: s.state,
      pid: s.pid,
      last_error: s.last_error,
      progress: s.progress,
      log_count: s.logs.length,
    })),
  });

  const base = modules()["outpost-native"];
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...base,
        "WorkspaceHost.lspServerStatus": snapshotStatuses,
        "WorkspaceHost.lspServerLogs": (name: string) => {
          const found = servers.find((s) => s.name === name);
          return JSON.stringify({ server: name, entries: found ? found.logs : [] });
        },
        "WorkspaceHost.lspServerControl": (name: string, action: string) => {
          const target = servers.find((s) => s.name === name);
          if (!target) throw new Error(`unknown server ${name}`);
          if (action === "stop") {
            target.state = "stopped";
            target.pid = null;
            target.progress = null;
            target.last_error = null;
            target.logs.push({ timestamp_secs: 3, source: "lifecycle", level: "info", message: `stopped ${name}` });
          } else if (action === "start" || action === "restart") {
            target.state = "running";
            target.pid = nextPid++;
            target.last_error = null;
            target.logs.push({ timestamp_secs: 4, source: "lifecycle", level: "info", message: `${action}ed ${name} (pid ${target.pid})` });
          }
          return snapshotStatuses();
        },
      },
    },
  });

  // Open Language Servers panel from status bar trigger and inspect status + logs.
  await app.waitFor("id:status-lsp");
  await app.press("id:status-lsp");
  await app.waitFor("id:lsp-servers-panel");
  expect(app.shows("id:lsp-server-ty")).toBe(true);
  expect(app.shows("id:lsp-server-ruff")).toBe(true);
  await app.waitUntil(() => app.texts().join(" ").includes("Running · PID 4100"));
  expect(app.texts()).toContain("Indexing python workspace");
  expect(app.texts()).toContain("[logMessage/info] ty ready");

  // Switch logs viewer to ruff and inspect its stderr error line.
  await app.press("id:lsp-server-logs-ruff");
  await app.waitUntil(() => app.texts().includes("[stderr/stderr] ruff failed: bad config"));
  expect(app.texts()).toContain("ruff exited with status 1");

  servers[1].state = "restarting";
  servers[1].progress = "Automatic restart 1 of 3";
  await app.press("id:lsp-servers-refresh");
  await app.waitUntil(() => app.texts().includes("Restarting"));
  expect(app.accessibility("id:status-lsp")?.label).toContain("LSP: 1 restarting");
  expect(app.texts()).toContain("Automatic restart 1 of 3");
  expect(app.shows("id:lsp-server-stop-ruff")).toBe(true);

  // Stop ty -> state transitions to Stopped with Start button enabled, logs retained.
  await app.press("id:lsp-server-stop-ty");
  await app.waitUntil(() => app.shows("id:lsp-server-start-ty"));
  expect(app.texts()).toContain("[lifecycle/info] stopped ty");

  // Start ty -> transitions to Running with new PID 4200, then Restart -> PID 4201.
  await app.press("id:lsp-server-start-ty");
  await app.waitUntil(() => app.texts().includes("Running · PID 4200"));
  await app.press("id:lsp-server-restart-ty");
  await app.waitUntil(() => app.texts().includes("Running · PID 4201"));

  await app.press("id:close-servers");
  await app.waitUntil(() => !app.shows("id:lsp-servers-panel"));
});

test("shows pushed language server install stages and failure details", async () => {
  let install: LspInstallStatus | undefined;
  let queued: LspInstallStatus | undefined;
  const publish = (stage: LspInstallStatus["stage"], error?: string) => {
    install = { server: "json", version: "0.1.0", stage, error };
    queued = install;
  };
  const app = await open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.lspServerStatus": () => JSON.stringify({
          servers: [{
            name: "json", command: "light-json-lsp", languages: ["json"], features: ["formatting"],
            state: install?.stage === "failed" ? "error" : "stopped",
            pid: null, install, log_count: 0,
          }],
        }),
        "WorkspaceHost.workspaceEventsNext": async (lsp: number, ptys: number) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const lsp_installs = queued ? [queued] : [];
          queued = undefined;
          return JSON.stringify({ lsp, ptys, commands: [], lsp_installs });
        },
      },
    },
  });
  await app.waitFor("id:status-lsp");
  publish("downloading");
  await app.waitFor("text:LSP: 1 installing");
  await app.press("id:status-lsp");
  await app.waitFor("text:Downloading 0.1.0");
  publish("verifying");
  await app.waitFor("text:Verifying 0.1.0");
  publish("failed", "Fixture checksum mismatch");
  await app.waitFor("text:LSP: 1 failed to install");
  await app.waitFor("text:Could not install 0.1.0");
  expect(app.texts()).toContain("Fixture checksum mismatch");
  publish("extracting");
  await app.waitFor("text:Extracting 0.1.0");
  publish("ready");
  await app.waitFor("text:Installed 0.1.0");
  expect(app.texts()).not.toContain("Fixture checksum mismatch");
});

test("supports in-buffer find, replace, query replace, search options, and terminal Ctrl+F isolation", async () => {
  expect(formatEditorSearchStatus("x", { count: 10000, current: 0 })).toEqual({
    text: "1 of 10000+",
    isError: false,
    bounded: true,
  });
  expect(formatEditorSearchStatus("x", { count: 0, error: "bad regex" })).toEqual({
    text: "bad regex",
    isError: true,
    bounded: false,
  });
  expect(previewReplacementText("foo_1", "foo_(\\d+)", "bar_$1", {
    caseSensitive: true,
    wholeWord: false,
    regex: true,
  })).toBe("bar_1");

  const stubs = modules()["outpost-native"];
  let stateJson = "{}";
  const initialSource = "foo Foo foobar\nfoo_1 foo_2\nend";
  let currentText = initialSource;
  let revision = 0;
  const ptyInputs: string[] = [];
  const snapshot = (path: string) => JSON.stringify({
    path,
    text: path === "src/main.rs" ? currentText : "# Outpost",
    revision,
    dirty: path === "src/main.rs" && currentText !== initialSource,
    conflict: false,
    exists: true,
  });

  const app = await open("./App.tsx", {
    width: 1100,
    height: 750,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs,
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.bufferOpen": snapshot,
        "WorkspaceHost.bufferRefresh": snapshot,
        "WorkspaceHost.bufferEdit": (path: string, rev: number, text: string) => {
          currentText = text;
          revision = rev + 1;
          return JSON.stringify({
            path, text, revision, dirty: text !== initialSource, conflict: false, exists: true,
          });
        },
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
          if (input) ptyInputs.push(input);
          return JSON.stringify({ cwd: "/home/dev/project", text: "", offset, dropped: 0, eof: false });
        },
      },
    },
  });

  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");

  // Open find bar via mod+f in editor focus.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-query");
  await app.type("id:find-query", "foo");
  await app.waitUntil(() => app.texts().some((text) => text.includes("5 matches") || text.includes("of 5")));

  // Toggle case-sensitive and whole-word filters.
  await app.press("id:find-case");
  await app.waitUntil(() => app.texts().some((text) => text.includes("4 matches") || text.includes("of 4")));
  await app.press("id:find-word");
  await app.waitUntil(() => app.texts().some((text) => text.includes("1 match") || text.includes("1 of 1")));

  // Toggle off word & switch to regex; test invalid regex error safely.
  await app.press("id:find-word");
  await app.press("id:find-regex");
  await app.clear("id:find-query");
  await app.type("id:find-query", "[unclosed");
  await app.waitFor("id:find-error");

  // Valid regex capture group search + Query Replace match-by-match review (skip first, accept second).
  await app.clear("id:find-query");
  await app.type("id:find-query", "foo_(\\d+)");
  await app.waitUntil(() => app.texts().some((text) => text.includes("2 matches") || text.includes("of 2")));
  await app.press("id:find-toggle-replace");
  await app.waitFor("id:find-replace-input");
  await app.type("id:find-replace-input", "bar_$1");
  await app.press("id:find-query-replace-toggle");
  await app.waitFor("id:query-replace-review");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Match 1/2")));
  expect(app.texts().some((text) => text.includes("→ \"bar_1\""))).toBe(true);

  // Skip first match (foo_1), then accept second match (foo_2 -> bar_2).
  await app.press("id:query-replace-skip");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Match 2/2")));
  await app.press("id:query-replace-accept");
  await app.waitUntil(() => app.value("id:file-view") === "foo Foo foobar\nfoo_1 bar_2\nend");

  // Replace All as one edit on remaining literal matches.
  await app.press("id:find-regex");
  await app.press("id:find-case");
  await app.clear("id:find-query");
  await app.type("id:find-query", "foo");
  await app.clear("id:find-replace-input");
  await app.type("id:find-replace-input", "baz");
  await app.press("id:query-replace-all");
  await app.waitFor("id:find-replace-notice");
  await app.waitUntil(() => app.value("id:file-view") === "baz baz bazbar\nbaz_1 bar_2\nend");

  // Undo reverts Replace All as one edit.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => app.value("id:file-view") === "foo Foo foobar\nfoo_1 bar_2\nend");
  await app.keyboard.press("mod+shift+z");
  await app.waitUntil(() => app.value("id:file-view") === "baz baz bazbar\nbaz_1 bar_2\nend");

  // Close find bar with Escape when find bar input has focus.
  await app.type("id:find-query", "");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:editor-find-bar"));

  // Check selection-scoped search via Select Line on line 1.
  await app.type("id:file-view", "");
  await app.keyboard.press("ctrl+home");
  await app.keyboard.press("mod+l");
  await app.keyboard.press("mod+f");
  await app.waitFor("id:find-query");
  await app.clear("id:find-query");
  await app.type("id:find-query", "baz");
  await app.press("id:find-in-selection");
  await app.waitUntil(() => app.texts().some((text) => text.includes("3 matches") || text.includes("of 3")));
  await app.press("id:find-close");

  // Verify terminal Ctrl+F is not stolen when terminal has focus.
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.type("id:terminal-surface-1", " ");
  await app.keyboard.press("ctrl+f");
  expect(app.shows("id:editor-find-bar")).toBe(false);
  await app.waitUntil(() => ptyInputs.includes("\x06"));

  // Persisted workspace search options survive state persistence.
  await app.waitUntil(() => stateJson.includes("editorSearch"));
});

test("workspace search and replace panel supports filters, cancellation, preview, conflicts, and buffer updates", async () => {
  expect(parseGlobList("src/**/*.rs, tests/*.rs\ndocs/*.md")).toEqual([
    "src/**/*.rs",
    "tests/*.rs",
    "docs/*.md",
  ]);
  expect(groupSearchMatches([
    { path: "a.rs", line: 1, column: 1, match_len: 3, snippet: "foo", open_buffer: true, dirty: true },
    { path: "a.rs", line: 2, column: 1, match_len: 3, snippet: "foo", open_buffer: false, dirty: false },
    { path: "b.rs", line: 5, column: 2, match_len: 3, snippet: "foo", open_buffer: false, dirty: false },
  ]).map((g) => [g.path, g.dirty, g.matches.length])).toEqual([
    ["a.rs", true, 2],
    ["b.rs", false, 1],
  ]);

  const queryCalls: Array<{
    searchId: string | null;
    query: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regex: boolean;
    include: string[];
    exclude: string[];
    respectIgnore: boolean;
  }> = [];
  const canceledIds: string[] = [];
  let applyAttempt = 0;
  let appliedSelection: string[] | null = null;
  let mainText = "fn foo() {}\n// foo";
  let mainRevision = 1;

  const mods = modules();
  const readMockBuffer = (path: string) => {
    if (path === "src/main.rs") {
      return JSON.stringify({ path, text: mainText, revision: mainRevision, dirty: false, conflict: false, exists: true });
    }
    return JSON.stringify({ path, text: "foo in other", revision: 1, dirty: false, conflict: false, exists: true });
  };
  mods["outpost-native"]["WorkspaceHost.bufferOpen"] = readMockBuffer;
  mods["outpost-native"]["WorkspaceHost.bufferRefresh"] = readMockBuffer;
  mods["outpost-native"]["WorkspaceHost.read"] = (path: string) => JSON.parse(readMockBuffer(path)).text;
  mods["outpost-native"]["WorkspaceHost.workspaceSearchQuery"] = (
    searchId: string | null,
    query: string,
    _limit: number,
    caseSensitive: boolean,
    wholeWord: boolean,
    regex: boolean,
    includeJson: string,
    excludeJson: string,
    respectIgnore: boolean,
  ) => {
    queryCalls.push({
      searchId,
      query,
      caseSensitive,
      wholeWord,
      regex,
      include: JSON.parse(includeJson),
      exclude: JSON.parse(excludeJson),
      respectIgnore,
    });
    if (query === "canceled_query") {
      return JSON.stringify({
        search_id: searchId,
        matches: [],
        truncated: false,
        canceled: true,
      });
    }
    return JSON.stringify({
      search_id: searchId,
      matches: [
        { path: "src/main.rs", line: 1, column: 4, match_len: 3, snippet: "fn foo() {}", open_buffer: true, dirty: false },
        { path: "src/other.rs", line: 1, column: 1, match_len: 3, snippet: "foo in other", open_buffer: false, dirty: false },
      ],
      truncated: false,
      canceled: false,
    });
  };
  mods["outpost-native"]["WorkspaceHost.workspaceSearchCancel"] = (searchId: string) => {
    canceledIds.push(searchId);
  };
  mods["outpost-native"]["WorkspaceHost.workspaceReplacePreview"] = () => JSON.stringify({
    proposal_id: "rep-1",
    files: [
      {
        kind: "edit",
        path: "src/main.rs",
        old_text: "fn foo() {}\n// foo",
        new_text: "fn bar() {}\n// bar",
        old_exists: true,
        new_exists: true,
        open_buffer: true,
        dirty_before: false,
        edit_count: 2,
      },
      {
        kind: "edit",
        path: "src/other.rs",
        old_text: "foo in other",
        new_text: "bar in other",
        old_exists: true,
        new_exists: true,
        open_buffer: false,
        dirty_before: false,
        edit_count: 1,
      },
    ],
    total_matches: 3,
    truncated: false,
  });
  mods["outpost-native"]["WorkspaceHost.workspaceReplaceApply"] = (
    proposalId: string,
    _knownRevisionsJson: string,
    filesJson: string | null,
  ) => {
    applyAttempt++;
    appliedSelection = filesJson ? JSON.parse(filesJson) : null;
    if (applyAttempt === 1) {
      throw new Error("file changed on disk after preview");
    }
    mainText = "fn bar() {}\n// bar";
    mainRevision = 2;
    return JSON.stringify({
      proposal_id: proposalId,
      applied_files: appliedSelection ?? [],
      buffers: [
        {
          path: "src/main.rs",
          text: mainText,
          revision: mainRevision,
          dirty: false,
          conflict: false,
          exists: true,
          deleted: false,
        },
      ],
    });
  };

  const app = await open("./App.tsx", { width: 1100, height: 720, clock: {}, modules: mods });
  await app.waitFor("id:entry-src");
  await app.press("id:activity-search");
  await app.waitFor("id:search-panel");

  // Trigger search and toggle case, word, regex, filters, and ignore flag.
  await app.type("id:ws-search-query", "foo");
  await app.clock!.fastForward(200);
  await app.waitFor("id:ws-search-file-src/main.rs");
  await app.waitFor("id:ws-search-match-src/main.rs:1:4");

  await app.press("id:ws-search-case");
  await app.press("id:ws-search-word");
  await app.press("id:ws-search-regex");
  await app.press("id:ws-search-filters-toggle");
  await app.waitFor("id:ws-search-include");
  await app.type("id:ws-search-include", "src/**/*.rs");
  await app.type("id:ws-search-exclude", "vendor/**");
  await app.press("id:ws-search-ignore");
  await app.submit("id:ws-search-query");
  await app.waitUntil(() =>
    queryCalls.some((c) =>
      !c.caseSensitive &&
      c.wholeWord &&
      c.regex &&
      !c.respectIgnore &&
      c.include.includes("src/**/*.rs") &&
      c.exclude.includes("vendor/**")),
  );

  // Clicking a match opens the file in the editor.
  await app.press("id:ws-search-match-src/main.rs:1:4");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("fn foo() {}\n// foo");

  // In-flight search cancellation invokes WorkspaceHost.workspaceSearchCancel, and canceled daemon responses update UI status.
  await app.clear("id:ws-search-query");
  await app.type("id:ws-search-query", "slow_query");
  await app.waitFor("id:ws-search-cancel");
  await app.press("id:ws-search-cancel");
  await app.waitUntil(() => canceledIds.length > 0 && !app.shows("id:ws-search-cancel"));
  expect(app.texts().some((text) => text.includes("Search canceled"))).toBe(true);

  await app.clear("id:ws-search-query");
  await app.type("id:ws-search-query", "canceled_query");
  await app.submit("id:ws-search-query");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Search canceled")));

  // Replace preview, layout toggle, file checkbox selection, conflict reporting, and apply.
  await app.clear("id:ws-search-query");
  await app.type("id:ws-search-query", "foo");
  await app.clock!.fastForward(200);
  await app.press("id:ws-replace-toggle");
  await app.waitFor("id:ws-replace-input");
  await app.type("id:ws-replace-input", "bar");
  await app.press("id:ws-replace-preview-btn");
  await app.waitFor("id:ws-replace-preview-pane");
  await app.waitFor("id:ws-replace-diff");

  await app.press("id:ws-replace-layout");
  await app.waitUntil(() => app.texts().some((text) => text === "Unified"));

  // Uncheck src/other.rs so only src/main.rs is selected.
  await app.press("id:ws-replace-select-src/other.rs");
  await app.press("id:ws-replace-apply");
  await app.waitFor("id:ws-replace-error");
  expect(app.texts()).toContain("file changed on disk after preview");
  expect(appliedSelection).toEqual(["src/main.rs"]);

  // Retry succeeds and updates the open editor buffer cleanly.
  await app.press("id:ws-replace-apply");
  await app.waitUntil(() => !app.shows("id:ws-replace-preview-pane"));
  await app.waitUntil(() => app.value("id:file-view") === "fn bar() {}\n// bar");
});

test("reviews Git history, switches diff sides, and stages one hunk", async () => {
  const stubs = modules();
  const calls: string[] = [];
  let logPath: string | null = "unset";
  const head = "alpha\nbeta\ngamma\n";
  const work = "alpha\nBETA\ngamma\n";
  const index = "alpha\nbeta\ngamma\n";
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: [{ path: "src/main.rs", staged: " ", unstaged: "M", original_path: null }],
        }),
        "WorkspaceHost.gitDiff": (path: string) => JSON.stringify({
          path, old_text: head, new_text: work, old_exists: true, new_exists: true, binary: false, truncated: false,
        }),
        "WorkspaceHost.gitDiffBetween": (path: string, base: string, target: string) => {
          calls.push(`between:${base}:${target}`);
          const oldText = base.includes("index") ? index : head;
          const newText = target.includes("index") ? index : work;
          return JSON.stringify({
            path, old_text: oldText, new_text: newText, old_exists: true, new_exists: true, binary: false, truncated: false,
          });
        },
        "WorkspaceHost.gitApplyHunk": (path: string, patch: string, action: string) => {
          calls.push(`${action}:${path}:${patch.includes("-beta") && patch.includes("+BETA")}`);
        },
        "WorkspaceHost.gitLog": (path: string | null) => {
          logPath = path;
          return JSON.stringify({
            entries: [{
              sha: "abcdef1234567890",
              short_sha: "abcdef1",
              summary: "Rename review",
              author: "Dev",
              date_unix: 1_700_000_000,
              refs: ["HEAD -> main"],
            }],
            has_more: false,
          });
        },
        "WorkspaceHost.gitCommitShow": () => JSON.stringify({
          commit: {
            sha: "abcdef1234567890",
            short_sha: "abcdef1",
            summary: "Rename review",
            author: "Dev",
            date_unix: 1_700_000_000,
            refs: ["HEAD -> main"],
          },
          message: "Rename review\n\nBody",
          files: [{ path: "src/main.rs", status: "M", original_path: null }],
        }),
      },
    },
  });

  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-open-changes:file:src/main.rs");
  await app.press("id:sc-open-changes:file:src/main.rs");
  await app.waitFor("id:diff-pane");
  expect(app.texts()).toContain("HEAD vs Working tree");
  await chooseIn(app, "id:diff-mode", "Changes not staged");
  await app.waitUntil(() => app.texts().includes("Working tree vs Index"));
  await chooseIn(app, "id:diff-mode", "All changes since the last commit");
  await app.waitUntil(() => app.texts().includes("HEAD vs Working tree"));
  await app.press("id:diff-next-hunk");
  await app.waitFor("id:diff-hunk-stage-0");
  await app.press("id:diff-hunk-stage-0");
  await app.waitUntil(() => calls.some((call) => call.startsWith("stage:src/main.rs:true")));

  await chooseIn(app, "id:diff-more", "Show file history");
  await app.waitFor("id:git-history");
  expect(app.texts()).toContain("History of src/main.rs");
  await app.waitUntil(() => logPath === "src/main.rs");
  await app.press("id:git-history-commit-abcdef1");
  await app.waitFor("id:git-history-file-src/main.rs");
  expect(app.texts()).toContain("Rename review");
  await app.press("id:git-history-file-src/main.rs");
  await app.waitFor("id:diff-pane");
  expect(app.texts().some((text) => text.startsWith("Commit abcdef"))).toBe(true);
  expect(app.shows("id:diff-hunk-stage-0")).toBe(false);
});

test("edits a split diff, saves it, and restores the diff tab", async () => {
  const stubs = modules();
  let stateJson = "{}";
  let disk = "alpha\nbeta\n";
  let pending = disk;
  let revision = 0;
  const buffer = () => ({
    path: "src/main.rs",
    text: disk,
    revision,
    dirty: pending !== disk,
    conflict: false,
    exists: true,
  });
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": () => JSON.stringify(buffer()),
        "WorkspaceHost.bufferEdit": (_path: string, rev: number, text: string) => {
          if (rev !== revision) throw new Error("wrong revision");
          pending = text;
          revision = rev + 1;
          return JSON.stringify({ ...buffer(), text, revision, dirty: text !== disk });
        },
        "WorkspaceHost.bufferSave": (_path: string, rev: number) => {
          if (rev !== revision) throw new Error("wrong revision");
          disk = pending;
          return JSON.stringify({ ...buffer(), text: disk, dirty: false });
        },
        "WorkspaceHost.bufferRefresh": () => JSON.stringify(buffer()),
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return json;
        },
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: [{ path: "src/main.rs", staged: " ", unstaged: "M", original_path: null }],
        }),
        "WorkspaceHost.gitDiff": (path: string) => JSON.stringify({
          path,
          old_text: "alpha\nalpha\n",
          new_text: disk,
          old_exists: true,
          new_exists: true,
          binary: false,
          truncated: false,
        }),
      },
    },
  });

  await app.press("id:tab-source-control");
  await app.waitFor("id:sc-open-changes:file:src/main.rs");
  await app.press("id:sc-open-changes:file:src/main.rs");
  await app.waitFor("id:diff-pane");
  await app.press("id:diff-edit-toggle");
  await app.waitFor("id:diff-editable-split");
  await app.waitFor("id:diff-right-editor");
  await app.type("id:diff-right-editor", "!");
  await app.waitFor("id:diff-save");
  await app.press("id:diff-save");
  await app.waitUntil(() => disk.includes("!"));
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"];
    return saved?.activeDiffId === "diff:src/main.rs"
      && saved?.diffTabs?.some((tab: { id: string; editable: boolean }) => tab.id === "diff:src/main.rs" && tab.editable === true);
  });

  await app.reopen();
  await app.waitFor("id:diff-pane");
  expect(app.texts()).toContain("src/main.rs");
  expect(app.shows("id:diff-editable-split")).toBe(true);
});

test("resolves a confirmed merge conflict and ignores marker text in a normal file", async () => {
  const stubs = modules();
  let conflicted = false;
  const marked = "keep\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\nmid\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> topic\ntail\n";
  const plain = "note\n<<<<<<< not a conflict\n";
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({
          root: "/home/dev/project",
          host: "dev@lab",
          entries: [
            { name: "conflict.txt", kind: "file" },
            { name: "note.txt", kind: "file" },
          ],
        }),
        "WorkspaceHost.list": () => JSON.stringify([
          { name: "conflict.txt", kind: "file" },
          { name: "note.txt", kind: "file" },
        ]),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({
          path,
          text: path === "conflict.txt" ? marked : plain,
          revision: 1,
          dirty: false,
          conflict: false,
          exists: true,
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => JSON.stringify({
          path, text, revision: revision + 1, dirty: true, conflict: false, exists: true,
        }),
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: conflicted
            ? [{ path: "conflict.txt", staged: "U", unstaged: "U", original_path: null }]
            : [{ path: "conflict.txt", staged: " ", unstaged: "M", original_path: null }],
        }),
        "WorkspaceHost.gitConflictStages": (path: string) => JSON.stringify({
          path,
          conflicted: true,
          base: "keep\nbase\ntail\n",
          current: "keep\nours\ntail\n",
          incoming: "keep\ntheirs\ntail\n",
          binary: false,
          truncated: false,
        }),
      },
    },
  });

  await app.waitFor("id:entry-note.txt");
  await app.press("id:entry-note.txt");
  await app.waitFor("id:file-view");
  expect(app.shows("id:merge-conflict-bar")).toBe(false);

  await app.press("id:entry-conflict.txt");
  await app.waitUntil(() => app.value("id:file-view") === marked);
  expect(app.shows("id:merge-conflict-bar")).toBe(false);

  conflicted = true;
  await app.press("id:tab-source-control");
  await app.press("id:sc-refresh");
  await app.waitFor("id:merge-conflict-bar");
  expect(app.texts()).toContain("Conflict 1 of 2");
  await app.press("id:merge-conflict-next");
  expect(app.texts()).toContain("Conflict 2 of 2");
  await app.press("id:merge-accept-incoming");
  await app.waitUntil(() => {
    const value = app.value("id:file-view") ?? "";
    return value.includes("right") && !value.includes("left");
  });
  expect(app.texts()).toContain("Conflict 1 of 1");
  await app.press("id:merge-accept-current");
  await app.waitUntil(() => app.value("id:file-view") === "keep\nours\nmid\nright\ntail\n");
  expect(app.texts()).toContain("No conflict markers remain");
});

test("shows file encoding, reloads it, and auto-saves with the save policy", async () => {
  const stubs = modules();
  const reloads: string[] = [];
  let lastEdit = "";
  let revision = 1;
  let text = "alpha  ";
  let encoding = "latin1";
  let eol = "crlf";
  let lossy = true;
  let dirty = false;
  const snap = (path: string) => JSON.stringify({
    path, text, revision, dirty, conflict: false, exists: true,
    encoding, bom: false, eol, read_only: false, lossy,
  });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    clock: {},
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/client.json",
          json: JSON.stringify({
            editor: { autoSave: true, trimTrailingWhitespace: true, insertFinalNewline: true },
          }),
        }),
        "WorkspaceHost.bufferOpen": (path: string) => snap(path),
        "WorkspaceHost.bufferRefresh": (path: string) => snap(path),
        "WorkspaceHost.bufferEdit": (path: string, rev: number, next: string) => {
          if (rev !== revision) throw new Error("wrong revision");
          lastEdit = next;
          text = next;
          revision = rev + 1;
          dirty = true;
          return snap(path);
        },
        "WorkspaceHost.bufferSave": (path: string, rev: number) => {
          if (rev !== revision) throw new Error("wrong revision");
          dirty = false;
          lossy = false;
          return snap(path);
        },
        "WorkspaceHost.bufferReloadAs": (path: string, rev: number, nextEncoding: string) => {
          if (rev !== revision) throw new Error("wrong revision");
          reloads.push(nextEncoding);
          encoding = nextEncoding;
          eol = "lf";
          lossy = false;
          dirty = false;
          revision = rev + 1;
          return snap(path);
        },
      },
    },
  });

  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.waitFor("id:file-lossy");
  expect(app.texts()).toContain("Latin-1");
  expect(app.texts()).toContain("CRLF");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Reload as UTF-8");
  await app.press("id:palette-editor-reload-utf8");
  await app.waitUntil(() => reloads.includes("utf-8") && app.texts().includes("UTF-8"));
  expect(app.shows("id:file-lossy")).toBe(false);

  await app.type("id:file-view", "x");
  await app.clock!.fastForward(1200);
  await app.waitUntil(() => lastEdit === "xalpha\n");
});

test("runs editor caret and line commands from the palette", async () => {
  let text = "fn main() {}\nsecond\n";
  const snap = (path: string) => JSON.stringify({
    path, text, revision: 1, dirty: false, conflict: false, exists: true,
  });
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path),
        "WorkspaceHost.bufferRefresh": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferRefresh"](path),
        "WorkspaceHost.bufferEdit": (path: string, _revision: number, next: string) => {
          text = next;
          return snap(path);
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Transform to uppercase");
  await app.press("id:palette-editor-uppercase");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").startsWith("FN main()"));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Toggle line comment");
  await app.press("id:palette-editor-toggle-comment");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("//"));
});

test("folds a block, toggles whitespace, and locks the view", async () => {
  let text = "fn main() {\n    let value = 1;\n}\n";
  const snap = (path: string) => JSON.stringify({
    path, text, revision: 1, dirty: false, conflict: false, exists: true,
  });
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path),
        "WorkspaceHost.bufferRefresh": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferRefresh"](path),
        "WorkspaceHost.bufferEdit": (path: string, _revision: number, next: string) => {
          text = next;
          return snap(path);
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  expect(await menuChecked(app, "id:tab-actions", "Show whitespace")).toBe(false);
  await chooseIn(app, "id:tab-actions", "Show whitespace");
  expect(await menuChecked(app, "id:tab-actions", "Show whitespace")).toBe(true);
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Fold all");
  await app.press("id:palette-editor-fold-all");
  await app.waitFor("id:status-folds");
  expect(app.texts().some((item) => item.includes("folded"))).toBe(true);
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Toggle read-only view");
  await app.press("id:palette-editor-toggle-readonly");
  await app.waitFor("id:status-view-readonly");
  const before = app.value("id:file-view");
  // Since nsh 0.11 a test can't type into a field that takes no edits.
  let refused = "";
  try {
    await app.type("id:file-view", "Z");
  } catch (failure) {
    refused = String(failure);
  }
  expect(refused).toContain("not editable");
  expect(app.value("id:file-view")).toBe(before);
});

test("shows an exited agent and reports a lost session after restart", async () => {
  const sessions = [{ id: "live", agent: "Test Agent", command: "test-agent", status: "exited", exit_code: 7 }];
  let opened = 0;
  let failList = false;
  const stubs = modules()["outpost-native"];
  const baseOpen = stubs["WorkspaceHost.open"];
  Object.assign(stubs, {
    "WorkspaceHost.daemonConfig": () => JSON.stringify({
      path: "/config",
      json: '{"agents":[{"name":"Test Agent","command":"test-agent"}]}',
    }),
    "WorkspaceHost.open": () => {
      opened += 1;
      if (opened > 1) sessions.splice(0, sessions.length);
      return baseOpen();
    },
    "WorkspaceHost.ptyList": () => {
      if (failList) {
        failList = false;
        throw new Error("Disconnected from outpostd: closed");
      }
      return JSON.stringify(sessions);
    },
  });
  const app = await open("./App.tsx", { platform: "linux", width: 1050, height: 700, modules: { "outpost-native": stubs } });
  await app.waitFor("id:tab-agents");
  await openTerminalAgents(app);
  await app.waitFor("id:agent-session-live");
  expect(app.texts().some((text) => text.includes("Exited 7"))).toBe(true);
  failList = true;
  await chooseIn(app, "id:agents-more", "Refresh agents");
  await app.waitUntil(() => opened >= 2);
  await app.waitFor("id:agent-restart-notice");
  expect(app.texts().some((text) => text.includes("Agent processes are new."))).toBe(true);
});

test("records an editor macro and bookmarks a line", async () => {
  let text = "fn main() {}\nsecond\n";
  const snap = (path: string) => JSON.stringify({
    path, text, revision: 1, dirty: false, conflict: false, exists: true,
  });
  const stubs = modules();
  let stateJson = "{}";
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.bufferOpen": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path),
        "WorkspaceHost.bufferRefresh": (path: string) => path === "src/main.rs" ? snap(path) : stubs["outpost-native"]["WorkspaceHost.bufferRefresh"](path),
        "WorkspaceHost.bufferEdit": (path: string, _revision: number, next: string) => {
          text = next;
          return snap(path);
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Toggle bookmark");
  await app.press("id:palette-editor-bookmark");
  await app.waitFor("id:editor-extras-status");
  expect(app.texts().some((text) => text.includes("Bookmark"))).toBe(true);
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Start macro recording");
  await app.press("id:palette-editor-macro-start");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Recording")));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Transform to uppercase");
  await app.press("id:palette-editor-uppercase");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("FN"));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Stop macro recording");
  await app.press("id:palette-editor-macro-stop");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Macro")) && !app.texts().some((text) => text.includes("Recording")));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Transform to lowercase");
  await app.press("id:palette-editor-lowercase");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("fn main"));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Play macro");
  await app.press("id:palette-editor-macro-play");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("FN"));
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"]?.editorExtras;
    return Array.isArray(saved?.bookmarks?.["src/main.rs"]) && saved.macro?.[0] === "transformToUppercase";
  });
  const before = app.value("id:file-view") ?? "";
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "delete to line end");
  await app.press("id:palette-emacs-deleteToLineEnd");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").length < before.length);
});

test("resizes the shared sidebar and the terminal dock", async () => {
  const stubs = modules();
  let stateJson = JSON.stringify({
    workspaces: {
      "dev@lab:/home/dev/project": {
        tabs: [],
        activeFile: null,
        folder: "",
        sidebarWidth: 320,
        terminalHeight: 180,
      },
    },
  });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.waitUntil(() => Math.abs((app.layout("id:sidebar-panel")?.width ?? 0) - 320) <= 4);
  await app.press("id:tab-source-control");
  await app.waitFor("text:Source Control");
  expect(Math.abs((app.layout("id:sidebar-panel")?.width ?? 0) - 320)).toBeLessThanOrEqual(4);
  const before = app.layout("id:sidebar-panel")!.width;
  await app.drag("Resize sidebar", { x: 40, y: 0 });
  await app.waitUntil(() => (app.layout("id:sidebar-panel")?.width ?? 0) >= before + 20);
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson).workspaces?.["dev@lab:/home/dev/project"];
    return typeof saved?.sidebarWidth === "number" && saved.sidebarWidth >= before + 20;
  });
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-tab-1");
  await app.waitUntil(() => Math.abs((app.layout("id:terminal-dock")?.height ?? 0) - 180) <= 8);
  const dockBefore = app.layout("id:terminal-dock")!.height;
  await app.drag("Resize terminal", { x: 0, y: -40 });
  await app.waitUntil(() => (app.layout("id:terminal-dock")?.height ?? 0) >= dockBefore + 20);
});

test("opens a large file as a window: go to line, find, edit, save and recover", async () => {
  const large = fakeLargeFile(40_000);
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => {
          const opened = JSON.parse(stubs["outpost-native"]["WorkspaceHost.open"]());
          opened.entries.push({ name: "big.log", kind: "file" });
          return JSON.stringify(opened);
        },
        "WorkspaceHost.openTarget": () => {
          const opened = JSON.parse(stubs["outpost-native"]["WorkspaceHost.open"]());
          opened.entries.push({ name: "big.log", kind: "file" });
          return JSON.stringify(opened);
        },
        "WorkspaceHost.list": (path: string) => {
          const listed = JSON.parse(stubs["outpost-native"]["WorkspaceHost.list"](path));
          if (path === "") listed.push({ name: "big.log", kind: "file" });
          return JSON.stringify(listed);
        },
        "WorkspaceHost.bufferOpen": (path: string) => {
          if (path === "big.log") throw new Error("file is larger than 1 MiB");
          return stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path);
        },
        "WorkspaceHost.large": large.handle,
      },
    },
  });
  await app.waitFor("id:entry-big.log");
  await app.press("id:entry-big.log");
  await app.waitFor("id:large-file-view");
  const first = () => app.value("id:large-file-view") ?? "";
  await app.waitUntil(() => first().startsWith("line 00000\n"));
  // One chunk is loaded, not the whole file.
  expect(first().length).toBeLessThan(270_000);
  expect(first().endsWith("\n")).toBe(true);
  expect(app.shows("id:large-file-recovery")).toBe(true);
  // Lines are counted in steps, in the background.
  await app.waitUntil(() => app.texts().some((text) => text.includes("40,001 lines")), { timeout: 5000 });

  // Unsaved edits of an earlier session come back.
  await app.press("id:large-file-recover");
  await app.waitUntil(() => first().startsWith("LINE 00000\n"));
  expect(app.shows("id:large-file-recovery")).toBe(false);

  // Go to a line past the loaded window.
  await app.type("id:large-file-line", "30000");
  await app.submit("id:large-file-line");
  await app.waitUntil(() => first().includes("line 29999\n") && !first().includes("line 00000\n"));
  const window = first();
  expect(window.length).toBeLessThanOrEqual(1024 * 1024);
  await app.waitUntil(() => app.texts().some((text) => text.includes("Line ") && text.includes("of 430 KB")));

  // Find goes past the window, then wraps to the start.
  await app.type("id:large-file-find", "line 39998");
  await app.submit("id:large-file-find");
  await app.waitUntil(() => first().includes("line 39998\n"));
  await app.press("id:large-file-find-next");
  await app.waitUntil(() => app.texts().includes("Wrapped to the start"));

  // An edit goes to the daemon as the smallest replacement, and Save writes it.
  const before = large.calls.filter((op) => op.kind === "edit").length;
  await app.type("id:large-file-view", "!");
  await app.waitUntil(() => large.calls.filter((op) => op.kind === "edit").length > before, { timeout: 3000 });
  const edit = large.calls.filter((op) => op.kind === "edit").at(-1)!;
  // Typing over the selected match replaces just it.
  expect(edit.text).toBe("!");
  expect(edit.offset).toBe(39998 * 11);
  expect(edit.end).toBe(39998 * 11 + 10);
  expect(app.texts().some((text) => text.includes("unsaved"))).toBe(true);
  await app.press("id:large-file-save");
  await app.waitUntil(() => large.saved().includes("!"));
  await app.waitUntil(() => !app.texts().some((text) => text.includes("unsaved")));

  await app.press("id:large-file-close");
  await app.waitUntil(() => !app.shows("id:large-file-view"));
  expect(large.calls.at(-1)!.kind).toBe("close");
});

test("the Markdown preview shows the workspace's images", async () => {
  const stubs = modules();
  const note = [
    "# Note",
    "",
    "![pasted](image.png)",
    "",
    "The ![logo](../data/logo%20one.svg) in a line.",
    "",
    "![gone](missing.png)",
    "",
    "![out](../../secret.png)",
  ].join("\n");
  const tree: Record<string, Array<{ name: string; kind: string }>> = {
    "": [{ name: "notes", kind: "directory" }],
    notes: [{ name: "ideas.md", kind: "file" }, { name: "image.png", kind: "file" }],
  };
  const read: string[] = [];
  const sizes: Record<string, number> = { "notes/image.png": 900, "data/logo one.svg": 300 };
  let text = note;
  const snapshot = (path: string) => JSON.stringify({ path, text: path.endsWith(".md") ? text : "", revision: 0, dirty: false, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: tree[""] }),
        "WorkspaceHost.list": (folder: string) => JSON.stringify(tree[folder] ?? tree[""]),
        "WorkspaceHost.bufferOpen": snapshot,
        "WorkspaceHost.bufferRefresh": snapshot,
        "WorkspaceHost.bufferEdit": (path: string, revision: number, next: string) => {
          text = next;
          return JSON.stringify({ path, text, revision: revision + 1, dirty: true, conflict: false, exists: true });
        },
        "WorkspaceHost.fsStat": (path: string) => {
          if (path.endsWith(".md")) return JSON.stringify({ path, kind: "file", size: 200, content: "text" });
          if (!(path in sizes)) throw new Error("No such file or directory (os error 2)");
          return JSON.stringify({ path, kind: "file", size: sizes[path], modified_ms: 1, content: "image", mime: path.endsWith(".svg") ? "image/svg+xml" : "image/png" });
        },
        "WorkspaceHost.fsImage": (path: string, mime: string) => {
          read.push(`${path} ${mime}`);
          return JSON.stringify({ uri: "data:image/png;base64,iVBORw0KGgo=", width: path.endsWith(".svg") ? 40 : 2000, height: path.endsWith(".svg") ? 20 : 1000, mime });
        },
      },
    },
  });
  await app.waitFor("id:entry-notes");
  await app.press("id:entry-notes");
  await app.waitFor("id:entry-notes/ideas.md");
  await app.press("id:entry-notes/ideas.md");
  await app.waitFor("id:markdown-open-preview");
  await app.press("id:markdown-open-preview");
  await app.waitUntil(() => app.count("id:markdown-image-shown") === 2);
  // Each comes from beside the Markdown file, through the daemon.
  expect([...read].sort()).toEqual(["data/logo one.svg image/svg+xml", "notes/image.png image/png"]);
  // One that is missing, or outside the workspace, leaves its text.
  await app.waitUntil(() => app.count("id:markdown-image-alt") === 2);
  expect(app.texts()).toContain("gone");
  expect(app.texts()).toContain("out");

  // Typing does not fetch them again.
  await app.type("id:file-view-notes/ideas.md", "\nTyped after\n");
  await app.waitUntil(() => app.texts().some((line) => line.includes("Typed after")));
  expect(app.count("id:markdown-image-shown")).toBe(2);
  expect(read.length).toBe(2);
});

test("sizes a Markdown image by what the text asks for, else its own size", () => {
  const natural = { width: 800, height: 400 };
  expect(markdownImageSize({}, natural)).toEqual({ width: 800, aspectRatio: 2 });
  expect(markdownImageSize({ width: 200 }, natural)).toEqual({ width: 200, aspectRatio: 2 });
  expect(markdownImageSize({ height: 100 }, natural)).toEqual({ width: 200, aspectRatio: 2 });
  expect(markdownImageSize({ width: 100, height: 100 }, natural)).toEqual({ width: 100, aspectRatio: 1 });
  expect(markdownImageSize({ width: "50%" }, natural)).toEqual({ width: "50%", aspectRatio: 2 });
});

test("a dark theme also colors what nsh draws itself", async () => {
  const stubs = modules();
  // A Markdown paragraph has no code color, so it takes nsh's text color.
  const plain = () => JSON.stringify({ path: "README.md", text: "plain words", revision: 0, dirty: false, conflict: false, exists: true });
  const opened = (theme: string, files: unknown[] = []) => open("./App.tsx", {
    width: 1050,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": plain,
        "WorkspaceHost.bufferRefresh": plain,
        // Values, not functions: the app reads both as it starts, without waiting.
        "WorkspaceHost.clientTheme": theme,
        "WorkspaceHost.themeFiles": JSON.stringify(files),
      },
    },
  });
  const editorText = async (app: Awaited<ReturnType<typeof open>>) => {
    await app.waitFor("id:entry-README.md");
    await app.press("id:entry-README.md");
    await app.waitFor("id:file-view");
    return app.spanStyle("id:file-view >> text:plain words").color;
  };
  const ocean = { file: "ocean.json", text: JSON.stringify({ outpost: 1, name: "Ocean", extends: "light", colors: { background: "#001122", foreground: "#e0f0ff" } }) };
  expect(await editorText(await opened("Light"))).toBe(`${colors.foreground}ff`);
  expect(await editorText(await opened("Dark"))).toBe(`${darkColors.foreground}ff`);
  expect(await editorText(await opened("Ocean", [ocean]))).toBe("#e0f0ffff");
});

test("shows a Mermaid block as source when it cannot be drawn", async () => {
  const stubs = modules();
  const markdown = ["# Flow", "", "```mermaid", "graph TD", "  A --> B", "```", ""].join("\n");
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "flow.md", kind: "file" }] }),
        "WorkspaceHost.list": () => JSON.stringify([{ name: "flow.md", kind: "file" }]),
        "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({ path, text: markdown, revision: 0, dirty: false, conflict: false, exists: true }),
        "WorkspaceHost.bufferRefresh": (path: string) => JSON.stringify({ path, text: markdown, revision: 0, dirty: false, conflict: false, exists: true }),
        "WorkspaceHost.renderMermaid": () => {
          throw new Error("Unsupported diagram type");
        },
      },
    },
  });
  await app.waitFor("id:entry-flow.md");
  await app.press("id:entry-flow.md");
  await app.waitFor("id:markdown-open-preview");
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:mermaid-error");
  expect(app.shows("id:mermaid-fallback")).toBe(true);
  expect(app.shows("id:mermaid-diagram")).toBe(false);
  expect(app.shows("id:mermaid-toggle-source")).toBe(false);
  expect(app.texts()).toContain("Showing source: Unsupported diagram type");
  expect(app.texts().some((text) => text.includes("A --> B"))).toBe(true);
  await app.press("id:mermaid-copy");
  await app.waitUntil(() => app.clipboard() === "graph TD\n  A --> B");
});

test("jumps from the Markdown contents list", async () => {
  const note = ["# Title", "", "## Section", "```", "# hidden", "```", "### Deep"].join("\n");
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.bufferOpen": (path: string) => {
          if (path === "README.md") {
            return JSON.stringify({ path, text: note, revision: 0, dirty: false, conflict: false, exists: true });
          }
          return stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path);
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:markdown-heading-1");
  expect(app.shows("id:markdown-heading-5")).toBe(false);
  await app.press("id:markdown-heading-7");
  await app.waitUntil(() => app.texts().includes("Ln 7, Col 1"));
  expect(app.texts()).toContain("Deep");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  await app.waitUntil(() => !app.shows("id:markdown-contents"));
  await app.press("id:editor-tab-README.md");
  await app.waitFor("id:markdown-contents");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Toggle Markdown contents");
  await app.press("id:palette-markdown-contents");
  await app.waitUntil(() => !app.shows("id:markdown-contents"));
});

test("keeps language tools off until the workspace is trusted", async () => {
  const stubs = modules();
  let trust = { choice: "restricted", environment: "venv", environment_path: "/home/dev/project/.venv/bin", applied: false };
  let lspCalls = 0;
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.workspaceTrust": () => JSON.stringify(trust),
        "WorkspaceHost.workspaceTrustSet": (choice: string) => {
          trust = { ...trust, choice, applied: choice === "trusted" };
          return JSON.stringify(trust);
        },
        "WorkspaceHost.lspWorkspaceDiagnostics": () => {
          lspCalls += 1;
          return JSON.stringify({ reports: [] });
        },
      },
    },
  });
  // A restricted workspace shows a badge in the status bar, not a banner.
  await app.waitFor("id:status-trust");
  expect(app.shows("id:workspace-trust")).toBe(false);
  await app.press("id:status-trust");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  const trustMenu = app.menu() ?? [];
  expect(trustMenu.some((item) => item.label.includes("Project tools are off") && item.label.includes("Detected venv"))).toBe(true);
  expect(trustMenu.find((item) => item.label === "Restrict workspace")?.checked).toBe(true);
  await app.closeMenu();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(lspCalls).toBe(0);
  await chooseIn(app, "id:status-trust", "Trust workspace");
  await app.waitUntil(() => !app.shows("id:status-trust"));
  await app.waitFor("id:workspace-env");
  expect(app.texts()).toContain("venv");
  await app.waitUntil(() => lspCalls > 0);
});

test("scales motion by the animation setting", () => {
  expect(duration(motion.popover, "snappy")).toBe(160);
  expect(duration(motion.popover, "natural")).toBe(256);
  expect(duration(motion.popover, "off")).toBe(0);
  expect(parseAnimationStyle("natural")).toBe("natural");
  expect(parseAnimationStyle("fast")).toBe("snappy");
  expect(resolveEffectiveSettings(JSON.stringify({ appearance: { animation: "off" } }), "{}").animation).toBe("off");
  expect(resolveEffectiveSettings("{}", "{}").animation).toBe("snappy");
});

test("opens the command palette with Animation off and still runs a command", async () => {
  const app = await open("App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: JSON.stringify({ appearance: { animation: "off" } }) }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:top-command-trigger");
  await app.waitFor("id:command-palette");
  expect(app.shows("id:command-palette-backdrop")).toBe(true);
  await app.type("id:palette-query", "Search in workspace");
  await app.waitFor("id:palette-workspace-search");
  await app.press("id:palette-workspace-search");
  await app.waitUntil(() => !app.shows("id:command-palette"));
});

test("opens a file through the opener registry, with Open With and an openers setting", async () => {
  let clientJson = "{}";
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Open With > Markdown preview");
  await app.waitFor("id:markdown-preview");
  // Only the preview opened, in a tab of its own.
  expect(app.shows("id:file-view")).toBe(false);
  expect(app.shows("id:editor-tab-block:preview:README.md")).toBe(true);

  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Open With > Text editor (default)");
  await app.waitFor("id:file-view");
  await app.waitUntil(() => !app.shows("id:markdown-preview"));
});

test("an openers setting opens Markdown in the preview", async () => {
  const app = await open("App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: JSON.stringify({ openers: { "*.md": "dev.outpost.markdown" } }) }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:markdown-preview");
});

test("opens images, binary files, tables and broken links in viewers", async () => {
  const stats: Record<string, Record<string, unknown>> = {
    "data/dunes.txt": { kind: "file", size: 2048, content: "image", mime: "image/png" },
    "data/firmware.bin": { kind: "file", size: 40, content: "binary" },
    "data/cities.csv": { kind: "file", size: 7_500_000, content: "text", encoding: "utf-8" },
    "data/dangling": { kind: "broken_link", size: 0, content: "empty", symlink_target: "missing.txt" },
    "src/main.rs": { kind: "file", size: 12, content: "text", encoding: "utf-8" },
  };
  const tableCalls: number[] = [];
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "data", kind: "directory" }, ...root] }),
        "WorkspaceHost.openTarget": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: [{ name: "data", kind: "directory" }, ...root] }),
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "data" ? [
          { name: "cities.csv", kind: "file" },
          { name: "dangling", kind: "file" },
          { name: "dunes.txt", kind: "file" },
          { name: "firmware.bin", kind: "file" },
        ] : path === "src" ? [{ name: "main.rs", kind: "file" }] : [{ name: "data", kind: "directory" }, ...root]),
        "WorkspaceHost.fsStat": (path: string) => {
          const stat = stats[path];
          if (!stat) throw new Error("No such file or directory (os error 2)");
          return JSON.stringify({ path, ...stat });
        },
        "WorkspaceHost.fsImage": () => JSON.stringify({ uri: "data:image/png;base64,iVBORw0KGgo=", width: 160, height: 100, mime: "image/png" }),
        "WorkspaceHost.fsHex": (_path: string, offset: number) => JSON.stringify({
          offset, size: 40, eof: true,
          lines: [
            { offset: 0, hex: "48 65 6c 6c 6f 00 01 02  03 04 05 06 07 08 09 0a", ascii: "Hello..........." },
            { offset: 16, hex: "00 00", ascii: ".." },
          ],
        }),
        "WorkspaceHost.fsTable": (_path: string, offset: number, rows: number) => {
          tableCalls.push(offset);
          const body = Array.from({ length: rows - (offset === 0 ? 1 : 0) }, (_, i) => [`City ${offset + i}`, "Country", String(1000 + i)]);
          return JSON.stringify({ offset, next: offset + 10_000, size: 7_500_000, eof: false, rows: offset === 0 ? [["city", "country", "population"], ...body] : body });
        },
      },
    },
  });
  await app.waitFor("id:entry-data");
  await app.press("id:entry-data");
  await app.waitFor("id:entry-data/cities.csv");

  await app.press("id:entry-data/cities.csv");
  await app.waitFor("id:table-viewer");
  await app.waitFor("id:table-row-1");
  expect(app.texts()).toContain("population");
  expect(app.texts()).toContain("City 0");
  expect(app.texts().some((text) => text.startsWith("rows 1–200"))).toBe(true);
  await app.press("id:table-viewer-bar-forward");
  await app.waitFor("id:table-row-201");
  expect(tableCalls).toEqual([0, 10_000]);
  await app.press("id:table-viewer-bar-back");
  await app.waitFor("id:table-row-1");

  await app.press("id:entry-data/dunes.txt");
  await app.waitFor("id:image-viewer-image");
  expect(app.texts().some((text) => text.startsWith("160 × 100"))).toBe(true);

  await app.press("id:entry-data/firmware.bin");
  await app.waitFor("id:hex-viewer");
  await app.waitFor("id:hex-line-0");
  expect(app.texts()).toContain("Hello...........");

  await app.press("id:entry-data/dangling");
  await app.waitFor("id:broken-link-view");
  expect(app.texts().some((text) => text.includes("missing.txt"))).toBe(true);

  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/main.rs");
  await app.press("id:entry-src/main.rs");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("fn main() {}");
});

test("keeps UI zoom separate from content zoom", async () => {
  const stubs = modules();
  let clientJson = JSON.stringify({ appearance: { uiZoom: 120, contentZoom: 150 } });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
        "WorkspaceHost.clientConfigUpdate": (json: string) => {
          clientJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson });
        },
      },
    },
  });
  await app.waitFor("id:status-zoom");
  expect(app.texts()).toContain("150%");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Increase content zoom");
  await app.press("id:palette-zoom-content-in");
  await app.waitUntil(() => app.texts().includes("160%"));
  const saved = JSON.parse(clientJson) as { appearance?: { contentZoom?: number; uiZoom?: number } };
  expect(saved.appearance?.contentZoom).toBe(160);
  expect(saved.appearance?.uiZoom).toBe(120);
});

test("sends the open file and question to the terminal fallback", async () => {
  const stubs = modules();
  const spawned: string[] = [];
  const sent: string[] = [];
  const sessions: Array<{ id: string; agent: string; command: string; status: string }> = [];
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({ agents: [{ name: "Test Agent", command: "test-agent" }] }),
        }),
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: ["test-agent"], mock: false, local: false }),
        "WorkspaceHost.ptyList": () => JSON.stringify(sessions),
        "WorkspaceHost.ptySpawn": (agent: string) => {
          spawned.push(agent);
          const session = { id: "ask-1", agent, command: "test-agent", status: "running" };
          sessions.push(session);
          return JSON.stringify(session);
        },
        "WorkspaceHost.ptyExchange": (_id: string, _offset: number, input: string) => {
          if (input) sent.push(input);
          return JSON.stringify({ text: "", offset: input.length, dropped: 0, eof: false, cwd: "/home/dev/project" });
        },
      },
    },
  });
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Ask agent");
  await app.press("id:palette-ask-agent");
  await app.waitFor("id:ask-overlay");
  expect(app.texts()).toContain("README.md:1");
  expect(app.texts()).toContain("# Outpost");
  await app.type("id:ask-question", "why is this here");
  await app.waitFor("id:ask-terminal-Test Agent");
  await app.press("id:ask-terminal-Test Agent");
  await app.waitUntil(() => spawned.includes("Test Agent"));
  expect(sent.some((text) => text.includes("File: README.md") && text.includes("# Outpost") && text.includes("why is this here"))).toBe(true);
  await openTerminalAgents(app);
  await app.waitFor("id:agent-session-ask-1");
});

test("Ask shows the structured answer, inserts it, and opens its session", async () => {
  const stubs = modules();
  let prompt = "";
  let edited = "";
  const session = {
    id: "ask-structured", agent: "Test Agent", command: "test-agent", backend: "acp",
    cwd: "/home/dev/project", title: "Question", status: "idle", created_ms: 1, updated_ms: 2, seq: 3,
  };
  const events = [
    { seq: 1, session_id: session.id, body: { type: "user_message", text: "question" } },
    { seq: 2, session_id: session.id, body: { type: "assistant_text", text: "Structured answer" } },
    { seq: 3, session_id: session.id, body: { type: "status", status: "idle" } },
  ];
  let started = false;
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({ agents: [{ name: "Test Agent", command: "test-agent" }] }),
        }),
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: ["test-agent"], mock: false, local: true }),
        "WorkspaceHost.agentList": () => JSON.stringify(started ? [session] : []),
        "WorkspaceHost.agentStart": (_agent: string, _model: string | null, _cwd: string | null, text: string) => {
          prompt = text;
          started = true;
          return JSON.stringify(session);
        },
        "WorkspaceHost.agentAttach": (_id: string, after: number) => JSON.stringify({
          session, events: events.filter((event) => event.seq > after),
        }),
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          edited = text;
          return JSON.stringify({ path, text, revision: revision + 1, dirty: true, conflict: false, exists: true });
        },
      },
    },
  });
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Ask agent");
  await app.press("id:palette-ask-agent");
  await app.waitFor("id:ask-agent-Test Agent");
  await app.type("id:ask-question", "Explain this");
  await app.press("id:ask-agent-Test Agent");
  await app.waitFor("id:ask-answer");
  expect(prompt).toContain("File: README.md");
  expect(prompt).toContain("# Outpost");
  expect(prompt).toContain("Explain this");
  expect(app.texts()).toContain("Structured answer");
  await app.press("id:ask-insert-answer");
  await app.clock?.fastForward(300);
  await app.waitUntil(() => edited.includes("Structured answer"));
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Ask agent");
  await app.press("id:palette-ask-agent");
  await app.press("id:ask-open-session");
  await app.waitFor("id:agent-session-view");
  await app.waitFor("text:Structured answer");
});

test("inserts the terminal agent answer at the caret", async () => {
  const stubs = modules();
  const sessions: Array<{ id: string; agent: string; command: string; status: string }> = [];
  let edited = "";
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({ agents: [{ name: "Test Agent", command: "test-agent" }] }),
        }),
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: ["test-agent"], mock: false, local: false }),
        "WorkspaceHost.ptyList": () => JSON.stringify(sessions),
        "WorkspaceHost.ptySpawn": (agent: string) => {
          const session = { id: "ask-1", agent, command: "test-agent", status: "running" };
          sessions.push(session);
          return JSON.stringify(session);
        },
        "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
          const text = offset === 0 ? "ANSWER" : "";
          return JSON.stringify({
            text,
            offset: offset === 0 ? text.length : offset + input.length,
            dropped: 0,
            eof: false,
            cwd: "/home/dev/project",
          });
        },
        "WorkspaceHost.bufferEdit": (path: string, revision: number, text: string) => {
          edited = text;
          return JSON.stringify({
            path, text, revision: revision + 1, dirty: true, conflict: false, exists: true,
          });
        },
      },
    },
  });
  await app.press("id:entry-README.md");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Ask agent");
  await app.press("id:palette-ask-agent");
  await app.waitFor("id:ask-overlay");
  await app.type("id:ask-question", "rewrite this");
  await app.waitFor("id:ask-terminal-Test Agent");
  await app.press("id:ask-terminal-Test Agent");
  await app.waitFor("id:insert-agent-answer");
  await app.waitFor("text:ANSWER");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Insert answer");
  await app.waitFor("id:palette-insert-answer");
  await app.press("id:close-palette");
  await app.press("id:insert-agent-answer");
  await app.waitUntil(() => (app.value("id:file-view") ?? "").includes("ANSWER"));
  expect(app.value("id:file-view")).toContain("ANSWER");
  await app.clock?.fastForward(300);
  await app.waitUntil(() => edited.includes("ANSWER"));
});

test("shows the commit graph, collapses it, loads more, and opens a commit", async () => {
  const stubs = modules();
  const limits: number[] = [];
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const row = {
    sha,
    short_sha: "0123456",
    summary: "Merge branch",
    author: "Dev",
    date_unix: 1_700_000_000,
    refs: ["HEAD -> main"],
    parents: [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ],
    lane: 0,
    lanes: [
      { column: 0, color: 0, kind: "start" },
      { column: 1, color: 1, kind: "fork_out" },
    ],
  };
  const side = {
    sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    short_sha: "bbbbbbb",
    summary: "Side topic",
    author: "Dev",
    date_unix: 1_699_000_000,
    refs: [] as string[],
    parents: ["cccccccccccccccccccccccccccccccccccccccc"],
    lane: 1,
    lanes: [
      { column: 0, color: 0, kind: "pass" },
      { column: 1, color: 1, kind: "end" },
    ],
  };
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    // On a touch platform the resize handle's hit area covers the header.
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: [],
        }),
        "WorkspaceHost.gitGraph": (limit: number) => {
          limits.push(limit);
          return JSON.stringify({ rows: [row, side], has_more: true });
        },
        "WorkspaceHost.gitLog": () => JSON.stringify({
          entries: [{
            sha,
            short_sha: "0123456",
            summary: "Merge branch",
            author: "Dev",
            date_unix: 1_700_000_000,
            refs: ["HEAD -> main"],
          }],
          has_more: false,
        }),
        "WorkspaceHost.gitCommitShow": () => JSON.stringify({
          commit: {
            sha,
            short_sha: "0123456",
            summary: "Merge branch",
            author: "Dev",
            date_unix: 1_700_000_000,
            refs: ["HEAD -> main"],
          },
          message: "Merge branch\n\nCombined the topic",
          files: [{ path: "src/main.rs", status: "M", original_path: null }],
        }),
      },
    },
  });

  await app.press("id:tab-source-control");
  await app.waitFor("id:git-graph-header");
  await app.waitFor("id:git-graph-row-0123456");
  await app.waitFor("id:git-graph-row-bbbbbbb");
  expect(app.texts()).toContain("Graph");
  expect(app.texts()).toContain("Merge branch");
  expect(app.texts()).toContain("HEAD -> main");
  expect(app.texts()).toContain("Side topic");
  expect(app.shows("id:git-graph-resize")).toBe(true);
  expect(limits.some((limit) => limit >= 200)).toBe(false);

  await app.press("id:git-graph-more");
  await app.waitUntil(() => limits.some((limit) => limit >= 200));

  const graphBefore = app.layout("id:git-graph-list")?.height ?? 0;
  await app.drag("Resize git graph", { x: 0, y: -40 });
  await app.waitUntil(() => (app.layout("id:git-graph-list")?.height ?? 0) >= graphBefore + 15);

  await app.press("id:git-graph-row-0123456");
  await app.waitFor("id:git-history");
  await app.waitFor("id:git-history-message");
  expect(app.texts().some((text) => text.includes("Combined the topic"))).toBe(true);
  await app.waitFor("id:git-history-file-src/main.rs");
  await app.press("id:git-history-file-src/main.rs");
  await app.waitFor("id:diff-pane");
  expect(app.texts().some((text) => text.startsWith("Commit 0123456"))).toBe(true);

  await app.press("id:git-graph-header");
  await app.waitUntil(() => !app.shows("id:git-graph-row-0123456"));
  expect(app.shows("id:git-graph-row-bbbbbbb")).toBe(false);
  expect(app.shows("id:git-graph-resize")).toBe(false);
  expect(app.shows("id:git-graph-header")).toBe(true);
});

function worktreeRow(fields: {
  path: string;
  branch: string | null;
  head?: string;
  is_main?: boolean;
  is_current?: boolean;
  dirty?: number;
  ahead?: number;
  behind?: number;
  locked?: boolean;
}) {
  return {
    path: fields.path,
    head: fields.head ?? "0123456789abcdef0123456789abcdef01234567",
    branch: fields.branch,
    is_main: fields.is_main === true,
    is_current: fields.is_current === true,
    locked: fields.locked === true,
    prunable: false,
    dirty: fields.dirty ?? 0,
    ahead: fields.ahead ?? 0,
    behind: fields.behind ?? 0,
  };
}

function rootFromTarget(target: string): string {
  const match = /^([^/\s]+):(.+)$/.exec(target);
  if (match && !/^[A-Za-z]$/.test(match[1])) return match[2];
  return target;
}

test("lists worktrees with branch, dirty badge, and ahead/behind", async () => {
  const stubs = modules();
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.gitWorktreeList": () => JSON.stringify({
          worktrees: [
            worktreeRow({
              path: "/home/dev/project",
              branch: "main",
              is_main: true,
              is_current: true,
              dirty: 2,
              ahead: 1,
            }),
            worktreeRow({
              path: "/home/dev/project-topic",
              branch: "topic",
              dirty: 4,
              behind: 3,
            }),
            worktreeRow({
              path: "/home/dev/project-detached",
              branch: null,
              head: "deadbeefcafebabe",
            }),
          ],
        }),
      },
    },
  });

  await app.waitFor("id:project-switcher");
  await app.press("id:project-switcher");
  await app.waitFor("id:worktree-section");
  await app.waitFor("id:worktree-select-project");
  await app.waitFor("id:worktree-branch-project");
  expect(app.texts()).toContain("main");
  expect(app.texts()).toContain("topic");
  await app.waitFor("id:worktree-dirty-project");
  expect(app.texts()).toContain("2");
  await app.waitFor("id:worktree-dirty-project-topic");
  expect(app.texts()).toContain("4");
  await app.waitFor("id:worktree-ahead-project");
  expect(app.texts()).toContain("1");
  await app.waitFor("id:worktree-behind-project-topic");
  expect(app.texts()).toContain("3");
  expect(app.shows("id:worktree-current-project")).toBe(true);
  expect(app.shows("id:worktree-remove-project")).toBe(false);
  expect(app.shows("id:worktree-remove-project-topic")).toBe(true);
  await app.waitFor("id:worktree-branch-project-detached");
  expect(app.texts()).toContain("deadbee");
});

test("the dashboard drops the previous workspace's git info after a switch", async () => {
  const stubs = modules();
  let currentTarget = "/home/dev/project";
  let stateJson = "{}";
  const isRepo = () => currentTarget === "/home/dev/project";
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: currentTarget, host: null, entries: [] }),
        "WorkspaceHost.openTarget": (next: string) => {
          currentTarget = next;
          return JSON.stringify({ root: currentTarget, host: null, entries: [] });
        },
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.gitStatus": () => JSON.stringify(
          isRepo() ? { repo: true, branch: "main", entries: [] } : { repo: false, branch: null, entries: [] },
        ),
        "WorkspaceHost.gitWorktreeList": () => {
          if (!isRepo()) throw new Error("Not a Git repository");
          return JSON.stringify({
            worktrees: [worktreeRow({ path: "/home/dev/project", branch: "topic", is_main: true, is_current: true, dirty: 3 })],
          });
        },
      },
    },
  });

  // Opening the project menu loads the first workspace's worktrees.
  await app.waitFor("id:project-switcher");
  await app.press("id:project-switcher");
  await app.waitFor("id:worktree-branch-project");
  await app.waitUntil(() => app.texts().includes("topic"));

  await app.waitFor("id:workspace-add");
  await app.press("id:workspace-add");
  await app.type("id:workspace-name", "Plain");
  await app.type("id:workspace-target", "/home/dev/plain");
  await app.press("id:workspace-save");
  await app.waitFor("id:workspace-select-Plain");
  await app.press("id:workspace-select-Plain");
  await app.waitUntil(() => currentTarget === "/home/dev/plain");
  await app.waitUntil(() => !app.shows("id:status-branch"));
  expect(app.texts()).not.toContain("topic");
});

test("creates a worktree, records its rail entry, and switches to it", async () => {
  const stubs = modules();
  let stateJson = "{}";
  const added: Array<{ path: string; branch: string; createBranch: boolean; base: string | null }> = [];
  const opened: string[] = [];
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.openTarget": (target: string) => {
          opened.push(target);
          return JSON.stringify({ root: rootFromTarget(target), host: "dev@lab", entries: root });
        },
        "WorkspaceHost.gitWorktreeList": () => JSON.stringify({
          worktrees: [worktreeRow({ path: "/home/dev/project", branch: "main", is_main: true, is_current: true })],
        }),
        "WorkspaceHost.gitWorktreeAdd": (path: string, branch: string, createBranch: boolean, base: string | null) => {
          added.push({ path, branch, createBranch, base });
          return JSON.stringify({
            worktrees: [
              worktreeRow({ path: "/home/dev/project", branch: "main", is_main: true, is_current: true }),
              worktreeRow({ path, branch, is_current: false }),
            ],
          });
        },
      },
    },
  });

  await app.waitFor("id:project-switcher");
  await app.press("id:top-command-trigger");
  await app.waitFor("id:command-palette");
  await app.type("id:palette-query", "Git: New worktree");
  await app.press("id:palette-git-new-worktree");
  await app.waitFor("id:worktree-branch");
  await app.type("id:worktree-branch", "feature/login");
  await app.waitUntil(() => app.value("id:worktree-path") === "/home/dev/project-feature-login");
  await app.press("id:worktree-save");
  await app.waitUntil(() => added.length === 1 && opened.includes("dev@lab:/home/dev/project-feature-login"));
  expect(added[0]).toEqual({
    path: "/home/dev/project-feature-login",
    branch: "feature/login",
    createBranch: true,
    base: null,
  });
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-select-project:feature/login");
  expect(app.texts()).toContain("project:feature/login");
});

test("asks before removing a worktree and drops its rail entry", async () => {
  const stubs = modules();
  let stateJson = JSON.stringify({
    workspaceRail: [
      { name: "project", target: "dev@lab:/home/dev/project" },
      { name: "project:topic", target: "dev@lab:/home/dev/project-topic" },
    ],
  });
  const removed: string[] = [];
  let dialogReply = "Cancel";
  const listed = [
    worktreeRow({ path: "/home/dev/project", branch: "main", is_main: true, is_current: true }),
    worktreeRow({ path: "/home/dev/project-topic", branch: "topic", dirty: 0 }),
  ];
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.gitWorktreeList": () => JSON.stringify({ worktrees: listed }),
        "WorkspaceHost.gitWorktreeRemove": (path: string) => {
          removed.push(path);
          return JSON.stringify({
            worktrees: listed.filter((item) => item.path !== path),
          });
        },
      },
    },
  });
  app.onDialog(() => dialogReply);

  await app.waitFor("id:project-switcher");
  await app.press("id:project-switcher");
  await app.waitFor("id:workspace-select-project:topic");
  await app.waitFor("id:worktree-remove-project-topic");
  await app.press("id:worktree-remove-project-topic");
  expect(removed).toEqual([]);
  expect(app.shows("id:workspace-select-project:topic")).toBe(true);
  dialogReply = "Remove";
  await app.press("id:worktree-remove-project-topic");
  await app.waitUntil(() => removed.length === 1 && !app.shows("id:workspace-select-project:topic"));
  expect(removed).toEqual(["/home/dev/project-topic"]);
  expect(app.shows("id:worktree-select-project-topic")).toBe(false);
});

test("shows the daemon message when removing a worktree fails", async () => {
  const stubs = modules();
  const message = "cannot remove worktree at /home/dev/project-topic while it has 2 changed or untracked paths";
  let dialogReply = "Remove";
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.gitWorktreeList": () => JSON.stringify({
          worktrees: [
            worktreeRow({ path: "/home/dev/project", branch: "main", is_main: true, is_current: true }),
            worktreeRow({ path: "/home/dev/project-topic", branch: "topic", dirty: 2 }),
          ],
        }),
        "WorkspaceHost.gitWorktreeRemove": () => {
          throw new Error(message);
        },
      },
    },
  });
  app.onDialog(() => dialogReply);

  await app.waitFor("id:project-switcher");
  await app.press("id:project-switcher");
  await app.waitFor("id:worktree-remove-project-topic");
  await app.press("id:worktree-remove-project-topic");
  await app.waitFor("id:workspace-error");
  expect(app.texts()).toContain(message);
  expect(app.shows("id:worktree-select-project-topic")).toBe(true);
});

test("switches to the next and previous workspace from the command palette and keys", async () => {
  const stubs = modules();
  let stateJson = JSON.stringify({
    workspaceRail: [
      { name: "Alpha", target: "dev@lab:/home/dev/project" },
      { name: "Beta", target: "dev@lab:/home/dev/other" },
      { name: "Gamma", target: "dev@lab:/home/dev/gamma" },
    ],
  });
  let currentRoot = "/home/dev/project";
  const opened: string[] = [];
  const app = await open("./App.tsx", {
    width: 1280,
    height: 720,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: currentRoot, host: "dev@lab", entries: root }),
        "WorkspaceHost.openTarget": (target: string) => {
          opened.push(target);
          currentRoot = rootFromTarget(target);
          return JSON.stringify({ root: currentRoot, host: "dev@lab", entries: root });
        },
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.list": () => JSON.stringify(root),
      },
    },
  });

  await app.waitFor("id:project-switcher");
  expect(app.texts()).toContain("Alpha");

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Workspace: Next");
  await app.press("id:palette-workspace-next");
  await app.waitUntil(() => currentRoot === "/home/dev/other" && app.texts().includes("Beta"));

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Workspace: Previous");
  await app.press("id:palette-workspace-previous");
  await app.waitUntil(() => currentRoot === "/home/dev/project" && app.texts().includes("Alpha"));

  await app.keyboard.press("ctrl+alt+pagedown");
  await app.waitUntil(() => currentRoot === "/home/dev/other");
  await app.keyboard.press("ctrl+alt+pageup");
  await app.waitUntil(() => currentRoot === "/home/dev/project");
  expect(opened).toEqual([
    "dev@lab:/home/dev/other",
    "dev@lab:/home/dev/project",
    "dev@lab:/home/dev/other",
    "dev@lab:/home/dev/project",
  ]);
});

test("handles daemon client commands for open, actions, and virtual buffers", async () => {
  const stubs = modules();
  const source = Array.from({ length: 20 }, (_, index) => `line ${index + 1} ----`).join("\n");
  const snap = (path: string, text: string) => JSON.stringify({
    path, text, revision: 0, dirty: false, conflict: false, exists: true,
    encoding: "utf-8", bom: false, eol: "lf", read_only: false, lossy: false,
  });
  let clientJson = JSON.stringify({ appearance: { uiZoom: 120, contentZoom: 150 } });
  let stateJson = "{}";
  const done: Array<{ id: number; result: string | null }> = [];
  let queue: Array<{ id: number; command: Record<string, unknown> }> = [];
  const app = await open("./App.tsx", {
    width: 1100,
    height: 720,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson }),
        "WorkspaceHost.clientConfigUpdate": (json: string) => {
          clientJson = json;
          return JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: clientJson });
        },
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return json;
        },
        "WorkspaceHost.bufferOpen": (path: string) => path === "src/main.rs"
          ? snap(path, source)
          : stubs["outpost-native"]["WorkspaceHost.bufferOpen"](path),
        "WorkspaceHost.bufferRefresh": (path: string) => path === "src/main.rs"
          ? snap(path, source)
          : stubs["outpost-native"]["WorkspaceHost.bufferRefresh"](path),
        "WorkspaceHost.clientCommandPoll": (after: number) => JSON.stringify({
          type: "client_commands",
          commands: queue.filter((item) => item.id > after),
        }),
        "WorkspaceHost.clientCommandDone": (id: number, result?: string | null) => {
          done.push({ id, result: result ?? null });
        },
      },
    },
  });

  await app.waitFor("text:150%");
  queue = [{ id: 1, command: { type: "open", path: "/home/dev/project/src/main.rs", line: 12, column: 3, wait: false } }];
  await app.waitUntil(() => done.some((item) => item.id === 1 && item.result === "opened") && app.texts().includes("Ln 12, Col 3"));
  expect(app.value("id:file-view")).toContain("line 12");

  queue = [
    ...queue,
    { id: 2, command: { type: "open", path: "/home/dev/project/README.md", line: null, column: null, wait: true } },
  ];
  await app.waitUntil(() => app.shows("id:editor-tab-README.md") && app.texts().includes("Close this tab to continue (outpost open --wait)"));
  expect(done.some((item) => item.id === 2)).toBe(false);
  await app.press("id:close-file-README.md");
  await app.waitUntil(() => done.some((item) => item.id === 2 && item.result === "closed"));

  queue = [
    ...queue,
    { id: 3, command: { type: "run_action", action: "zoom-reset" } },
    { id: 4, command: { type: "run_action", action: "not-a-command" } },
  ];
  await app.waitUntil(() => done.some((item) => item.id === 3 && item.result === "ran") && done.some((item) => item.id === 4 && item.result === "unknown action"));
  await app.waitUntil(() => !app.shows("id:status-zoom"));

  queue = [
    ...queue,
    { id: 5, command: { type: "show_buffer", title: "Note", text: "hello from outpost" } },
  ];
  await app.waitUntil(() => done.some((item) => item.id === 5 && item.result === "shown") && app.value("id:file-view") === "hello from outpost");
  expect(app.texts()).toContain("outpost: Note");
  expect(app.shows("id:file-readonly")).toBe(true);
  expect(app.shows("id:editor-tab-outpost: Note")).toBe(true);
  await app.waitUntil(() => {
    const saved = JSON.parse(stateJson) as { workspaces?: Record<string, { tabs?: string[] }> };
    const tabs = saved.workspaces?.["dev@lab:/home/dev/project"]?.tabs ?? [];
    return tabs.length > 0 && tabs.every((tab) => !tab.startsWith("outpost: "));
  });

  queue = [
    ...queue,
    { id: 6, command: { type: "open", path: "/etc/passwd", line: null, column: null, wait: false } },
  ];
  await app.waitUntil(() => done.some((item) => item.id === 6 && item.result === "outside workspace"));
  expect(app.texts()).not.toContain("/etc/passwd");

  // A web link from a terminal (`outpost open https://…`, `$BROWSER`) waits for a choice.
  queue = [...queue, { id: 7, command: { type: "open_url", url: "https://example.com/oauth?code=1" } }];
  await app.waitFor("id:url-offer");
  expect(app.texts()).toContain("https://example.com/oauth?code=1");
  expect(app.openedUrls()).toEqual([]);
  await app.press("id:url-offer-open");
  await app.waitUntil(() => done.some((item) => item.id === 7 && item.result === "opened"));
  expect(app.openedUrls()).toEqual(["https://example.com/oauth?code=1"]);
  expect(app.shows("id:url-offer")).toBe(false);
  queue = [...queue, { id: 8, command: { type: "open_url", url: "https://example.com/docs" } }];
  await app.waitFor("id:url-offer");
  await app.press("id:url-offer-dismiss");
  await app.waitUntil(() => done.some((item) => item.id === 8 && item.result === "dismissed"));
  expect(app.openedUrls()).toEqual(["https://example.com/oauth?code=1"]);
});

test("runs a trusted workspace command in a new terminal and disables it when restricted", async () => {
  const stubs = modules();
  const commandsJson = JSON.stringify([
    { id: "lint", title: "Lint", command: "npm test" },
    { id: "", title: "Skipped", command: "echo no" },
  ]);
  let spawnCount = 0;
  const ptyInputs: string[] = [];
  const done: Array<{ id: number; result: string | null }> = [];
  let queue: Array<{ id: number; command: { type: string; action: string } }> = [];
  let trustChoice: "trusted" | "restricted" = "trusted";

  function host(choice: "trusted" | "restricted") {
    trustChoice = choice;
    return {
      ...stubs["outpost-native"],
      "WorkspaceHost.workspaceTrust": () => JSON.stringify({
        choice, environment: "none", environment_path: null, applied: false,
      }),
      "WorkspaceHost.read": (path: string) => {
        if (path === ".outpost/commands.json") return commandsJson;
        return stubs["outpost-native"]["WorkspaceHost.read"](path);
      },
      "WorkspaceHost.ptySpawn": () => {
        spawnCount += 1;
        return JSON.stringify({ id: String(spawnCount), command: "/bin/bash", agent: null });
      },
      "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
        if (input) ptyInputs.push(input);
        return JSON.stringify({ text: "", offset, dropped: 0, eof: false, cwd: "/home/dev/project" });
      },
      "WorkspaceHost.clientCommandPoll": (after: number) => JSON.stringify({
        type: "client_commands",
        commands: queue.filter((item) => item.id > after),
      }),
      "WorkspaceHost.clientCommandDone": (id: number, result?: string | null) => {
        done.push({ id, result: result ?? null });
      },
    };
  }

  const trusted = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: { "outpost-native": host("trusted") },
  });
  await trusted.press("id:top-command-trigger");
  await trusted.waitFor("id:palette-run-lint");
  expect(trusted.texts()).toContain("Run: Lint");
  expect(trusted.texts()).toContain("Workspace command");
  expect(trusted.enabled("id:palette-run-lint")).toBe(true);
  expect(trusted.texts()).not.toContain("Run: Skipped");
  await trusted.press("id:palette-run-lint");
  await trusted.waitUntil(() => ptyInputs.some((input) => input.includes("npm test\r")));
  expect(spawnCount).toBe(1);

  queue = [{ id: 1, command: { type: "run_action", action: "run:lint" } }];
  await trusted.waitUntil(() => done.some((item) => item.id === 1 && item.result === "ran") && ptyInputs.filter((input) => input.includes("npm test\r")).length >= 2);
  expect(spawnCount).toBe(2);
  expect(trustChoice).toBe("trusted");

  const restricted = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: { "outpost-native": host("restricted") },
  });
  await restricted.press("id:top-command-trigger");
  await restricted.waitFor("text:Trust the workspace to run commands");
  expect(restricted.texts()).toContain("Run: Lint");
  expect(restricted.enabled("id:palette-run-lint")).toBe(false);
  await expect(restricted.press("id:palette-run-lint")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  expect(spawnCount).toBe(2);
});

test("opens a code tour and moves to the next step", async () => {
  const stubs = modules();
  const tour = JSON.stringify({
    title: "Intro",
    steps: [
      { file: "src/main.rs", line: 1, title: "Main", description: "Open main" },
      { file: "README.md", line: 1, title: "Readme", description: "Open the readme" },
      { title: "Notes", description: "No file for this step" },
    ],
  });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.list": (path: string) => {
          if (path === ".tours") return JSON.stringify([{ name: "intro.json", kind: "file" }]);
          if (path === ".outpost/tours") return JSON.stringify([]);
          return stubs["outpost-native"]["WorkspaceHost.list"](path);
        },
        "WorkspaceHost.read": (path: string) => {
          if (path === ".tours/intro.json") return tour;
          return stubs["outpost-native"]["WorkspaceHost.read"](path);
        },
      },
    },
  });

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-tours-open");
  await app.press("id:palette-tours-open");
  await app.waitFor("id:tour-start-0");
  expect(app.texts()).toContain("Intro");
  await app.press("id:tour-start-0");
  await app.waitFor("text:Step 1 of 3");
  expect(app.texts()).toContain("Main");
  expect(app.texts()).toContain("Open main");
  await app.waitFor("id:editor-tab-src/main.rs");
  await app.waitUntil(() => app.texts().includes("Ln 1, Col 1"));

  await app.press("id:tour-next");
  await app.waitFor("text:Step 2 of 3");
  expect(app.texts()).toContain("Readme");
  await app.waitFor("id:editor-tab-README.md");
  await app.waitUntil(() => app.texts().includes("Ln 1, Col 1"));

  await app.press("id:tour-next");
  await app.waitFor("text:Step 3 of 3");
  expect(app.texts()).toContain("No file for this step");
  expect(app.shows("id:tab-tours")).toBe(true);
});

test("shows the start dashboard when no file is open", async () => {
  const stubs = modules();
  const commandsJson = JSON.stringify([{ id: "lint", title: "Lint", command: "npm test" }]);
  const tour = JSON.stringify({
    title: "Intro",
    steps: [{ file: "README.md", title: "Readme", description: "Open the readme" }],
  });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 700,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.list": (path: string) => {
          if (path === ".tours") return JSON.stringify([{ name: "intro.json", kind: "file" }]);
          if (path === ".outpost/tours") return JSON.stringify([]);
          return stubs["outpost-native"]["WorkspaceHost.list"](path);
        },
        "WorkspaceHost.read": (path: string) => {
          if (path === ".outpost/commands.json") return commandsJson;
          if (path === ".tours/intro.json") return tour;
          return stubs["outpost-native"]["WorkspaceHost.read"](path);
        },
      },
    },
  });

  await app.waitFor("id:dashboard");
  expect(app.shows("id:file-view")).toBe(false);
  await app.waitFor("id:dashboard-run-lint");
  await app.waitFor("id:dashboard-start-tour-0");
  expect(app.texts()).toContain("Lint");
  expect(app.texts()).toContain("Intro");
  expect(app.texts()).toContain("Quick Open");
  expect(app.texts()).toContain("Ctrl+P");
  expect(app.texts()).toContain("Command Palette");
  expect(app.texts()).toContain("Ctrl+Shift+P");
  expect(app.texts()).toContain("Ctrl+Shift+F");
  expect(app.texts()).toContain("Ctrl+,");
  expect(app.texts()).toContain("dev@lab");

  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  expect(app.value("id:file-view")).toBe("# Outpost");
  expect(app.shows("id:dashboard")).toBe(false);

  await app.press("id:close-file-README.md");
  await app.waitFor("id:dashboard-recent-0");
  await app.press("id:dashboard-recent-0");
  await app.waitUntil(() => app.value("id:file-view") === "# Outpost");
  expect(app.shows("id:dashboard")).toBe(false);

  await app.press("id:top-command-trigger");
  await app.waitFor("id:palette-dashboard-open");
  await app.press("id:palette-dashboard-open");
  await app.waitFor("id:dashboard-close");
  await app.press("id:dashboard-close");
  await app.waitUntil(() => !app.shows("id:dashboard"));
  expect(app.value("id:file-view")).toBe("# Outpost");
});

test("streams terminal output, client commands and agent changes over the event stream", async () => {
  const stubs = modules();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  let output = "streamed prompt\r\n";
  const inputs: string[] = [];
  const closedStreams: string[] = [];
  const polled: string[] = [];
  const done: Array<{ id: number; result: string | null }> = [];
  let ptysGeneration = 0;
  let pushed: Array<{ id: number; command: { type: string; title: string; text: string } }> = [];
  const sessions: Array<{ id: string; agent: string | null; command: string; status: string }> = [];
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({ agents: [{ name: "Test Agent", command: "test-agent" }] }),
        }),
        "WorkspaceHost.ptyList": () => JSON.stringify(sessions),
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": () => {
          polled.push("ptyExchange");
          return JSON.stringify({ text: "", offset: 0, dropped: 0, eof: false, cwd: "/home/dev/project" });
        },
        "WorkspaceHost.clientCommandPoll": () => {
          polled.push("clientCommandPoll");
          return JSON.stringify({ type: "client_commands", commands: [] });
        },
        "WorkspaceHost.clientCommandDone": (id: number, result?: string | null) => {
          done.push({ id, result: result ?? null });
        },
        "WorkspaceHost.ptyStreamNext": async (_id: string, offset: number, _timeoutMs: number) => {
          await pause();
          return JSON.stringify({
            text: output.slice(Math.min(offset, output.length)),
            offset: output.length,
            dropped: 0,
            eof: false,
            cwd: "/home/dev/project",
          });
        },
        "WorkspaceHost.ptyStreamSend": (_id: string, input: string, _rows: number, _cols: number) => {
          inputs.push(input);
        },
        "WorkspaceHost.ptyStreamClose": (id: string) => {
          closedStreams.push(id);
        },
        "WorkspaceHost.workspaceEventsNext": async (_lsp: number, _ptys: number, after: number, _timeoutMs: number) => {
          await pause();
          return JSON.stringify({ lsp: 0, ptys: ptysGeneration, commands: pushed.filter((item) => item.id > after) });
        },
      },
    },
  });

  await app.press("id:new-terminal");
  await app.waitFor("text:streamed prompt");
  output += "more output\r\n";
  await app.waitFor("text:more output");
  await chooseIn(app, "id:terminal-more", "Send selected line");
  await app.waitUntil(() => inputs.some((input) => input.includes("more output\r")));

  pushed = [{ id: 1, command: { type: "show_buffer", title: "Pushed", text: "hello from the stream" } }];
  await app.waitUntil(() => done.some((item) => item.id === 1 && item.result === "shown"));
  await app.waitUntil(() => app.value("id:file-view") === "hello from the stream");
  await app.wait(100);
  expect(done.filter((item) => item.id === 1).length).toBe(1);

  await openTerminalAgents(app);
  await app.waitFor("id:agents-empty");
  sessions.push({ id: "external", agent: "Test Agent", command: "test-agent", status: "running" });
  ptysGeneration += 1;
  await app.waitFor("id:agent-session-external");

  await app.press("id:close-terminal-1");
  await app.waitUntil(() => closedStreams.includes("1"));
  expect(polled).toEqual([]);
});

test("Windows: New session takes focus from settings and source-control diffs", async () => {
  const app = await open("./App.tsx", {
    width: 1100,
    height: 760,
    platform: "windows",
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({ agents: [{ name: "Mock", command: "outpostd", args: ["--agent-mock", "acp"] }] }),
        }),
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: ["outpostd"], mock: true, local: false }),
        "WorkspaceHost.agentList": () => "[]",
        "WorkspaceHost.agentAttach": () => "{}",
        "WorkspaceHost.gitStatus": () => JSON.stringify({
          repo: true,
          branch: "main",
          entries: [{ path: "README.md", staged: " ", unstaged: "M", original_path: null }],
        }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:tab-agents");
  await chooseIn(app, "id:agent-more", "Configure agents");
  await app.waitFor("id:settings-view");
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-prompt");
  expect(app.shows("id:settings-view")).toBe(false);
  await app.press("id:agent-form-back");

  await app.press("id:tab-source-control");
  await app.press("id:sc-open-changes:file:README.md");
  await app.waitFor("id:diff-pane");
  await app.press("id:tab-agents");
  await app.press("id:agent-empty-new");
  await app.waitFor("id:agent-prompt");
  expect(app.shows("id:diff-pane")).toBe(false);
});

test("lists agent sessions from every workspace and opens one in its own workspace", async () => {
  const stubs = modules();
  let currentTarget = "/home/dev/project";
  let stateJson = "{}";
  const info = (id: string, cwd: string, title: string, extra: Record<string, unknown> = {}) => ({
    id, agent: "Mock ACP", command: "outpostd", backend: "acp", cwd, title,
    status: "idle", created_ms: 1, updated_ms: 2, seq: 1, ...extra,
  });
  const byRoot: Record<string, ReturnType<typeof info>[]> = {
    "/home/dev/project": [info("s1", "/home/dev/project", "Tidy the README")],
    "/home/dev/other": [
      info("o1", "/home/dev/other", "Fix the build", { status: "running" }),
      info("o2", "/home/dev/other", "Try a smaller fix", { forked_from: "o1", created_ms: 3, updated_ms: 4 }),
    ],
    "/home/dev/empty": [],
  };
  const attached: string[] = [];
  const app = await open("./App.tsx", {
    width: 1100,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.open": () => JSON.stringify({ root: currentTarget, host: null, entries: [] }),
        "WorkspaceHost.openTarget": (next: string) => {
          currentTarget = next;
          return JSON.stringify({ root: currentTarget, host: null, entries: [] });
        },
        "WorkspaceHost.clientState": () => stateJson,
        "WorkspaceHost.clientStateUpdate": (json: string) => {
          stateJson = json;
          return stateJson;
        },
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: [], mock: true, local: true }),
        "WorkspaceHost.agentList": () => JSON.stringify(byRoot[currentTarget] ?? []),
        "WorkspaceHost.agentListAll": () => JSON.stringify(Object.entries(byRoot)
          .filter(([, sessions]) => sessions.length > 0)
          .map(([root, sessions]) => ({ root, sessions }))),
        "WorkspaceHost.agentAttach": (id: string) => {
          // Like the daemon, a session attaches only from its own workspace.
          const session = (byRoot[currentTarget] ?? []).find((item) => item.id === id);
          if (!session) throw new Error(`unknown agent session ${id}`);
          attached.push(`${currentTarget}:${id}`);
          return JSON.stringify({
            session,
            events: [{ seq: 1, session_id: id, body: { type: "user_message", text: session.title } }],
          });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-row-s1");
  // "This workspace" lists only the open workspace, with no groups.
    expect(app.shows("id:agent-row-o1")).toBe(false);
  expect(app.shows("id:agent-workspace-header-project")).toBe(false);

  await chooseIn(app, "id:agent-more", "All workspaces");
  await app.waitFor("id:agent-workspace-header-other");
  await app.waitFor("id:agent-row-o2");
  // The open workspace comes first and is marked; a workspace with no
  // sessions has no group. Forks stay under their session.
  expect(app.shows("id:agent-workspace-header-project >> id:agent-workspace-current")).toBe(true);
  expect(app.shows("id:agent-workspace-header-other >> id:agent-workspace-current")).toBe(false);
  expect(app.shows("id:agent-workspace-header-empty")).toBe(false);
  expect(app.shows("id:agent-workspace-other >> id:agent-tree-row-o2 >> id:agent-tree-guide-0")).toBe(true);
  // Another workspace's sessions switch the window there instead of closing.
  expect(app.shows("id:agent-delete-o1")).toBe(false);
  expect(app.shows("id:agent-open-elsewhere-o1")).toBe(true);
  expect(app.shows("id:agent-delete-s1")).toBe(true);
  await app.waitUntil(() => stateJson.includes("\"agentScope\":\"all\""));

  await app.press("id:agent-row-o1");
  await app.waitUntil(() => currentTarget === "/home/dev/other");
  await app.waitFor("id:agent-session-view");
  await app.waitFor("text:Fix the build");
  expect(attached).toContain("/home/dev/other:o1");
  expect(attached.some((entry) => entry.startsWith("/home/dev/project:o"))).toBe(false);

  // Back in the list, the new workspace is the current group and the old one
  // is listed below it. The choice of scope is kept.
  await chooseIn(app, "id:agent-session-more", "Close");
  await app.waitFor("id:agent-workspace-header-project");
  expect(app.shows("id:agent-workspace-header-other >> id:agent-workspace-current")).toBe(true);
  expect(app.shows("id:agent-delete-o1")).toBe(true);
  expect(app.shows("id:agent-open-elsewhere-s1")).toBe(true);
  // The workspace it switched to is on the rail.
  expect(stateJson.includes("/home/dev/other")).toBe(true);

  await chooseIn(app, "id:agent-more", "This workspace");
  await app.waitUntil(() => !app.shows("id:agent-row-s1"));
  expect(app.shows("id:agent-row-o1")).toBe(true);
  await app.waitUntil(() => !stateJson.includes("agentScope"));
});

test("starts a structured agent session and answers a permission", async () => {
  const stubs = modules();
  const sessions: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const permissions: Array<string | null> = [];
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: [], mock: true, local: true }),
        "WorkspaceHost.agentList": () => JSON.stringify(sessions),
        "WorkspaceHost.agentStart": (agent: string, _model: string | null, _cwd: string | null, prompt: string) => {
          const session = {
            id: "s1",
            agent,
            command: "outpostd",
            backend: "acp",
            cwd: "/home/dev/project",
            title: prompt,
            status: "running",
            created_ms: 1,
            updated_ms: 2,
            seq: 1,
          };
          sessions.splice(0, sessions.length, session);
          events.push(
            { seq: 1, session_id: "s1", body: { type: "user_message", text: prompt } },
            { seq: 2, session_id: "s1", body: { type: "assistant_text", text: "Hello" } },
            { seq: 3, session_id: "s1", body: { type: "assistant_text", text: " there" } },
            {
              seq: 4,
              session_id: "s1",
              body: {
                type: "permission_request",
                request_id: "p1",
                title: "Run echo",
                options: [
                  { id: "allow-once", name: "Allow", kind: "allow_once" },
                  { id: "reject-once", name: "Reject", kind: "reject_once" },
                ],
              },
            },
            { seq: 5, session_id: "s1", body: { type: "status", status: "waiting_approval" } },
          );
          return JSON.stringify(session);
        },
        "WorkspaceHost.agentAttach": (id: string, after: number) => JSON.stringify({
          session: sessions.find((session) => session.id === id) ?? sessions[0],
          events: events.filter((event) => Number(event.seq) > after),
        }),
        "WorkspaceHost.agentPermission": (id: string, requestId: string, optionId: string | null) => {
          permissions.push(optionId);
          events.push({ seq: 6, session_id: id, body: { type: "permission_resolved", request_id: requestId, option_id: optionId } });
          const session = { ...sessions[0], status: "running", seq: 6 };
          sessions.splice(0, sessions.length, session);
          return JSON.stringify(session);
        },
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agents: 1, agent_events: [] });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-live-empty");
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-prompt");
  await app.waitFor("text:Mock");
  await app.type("id:agent-prompt", "Say hi");
  await app.press("id:agent-start");
  await app.waitFor("id:agent-session-view");
  await app.waitFor("text:Say hi");
  await app.waitFor("text:Hello there");
  await app.waitFor("id:agent-permission-option-allow-once");
  await app.waitFor("id:agent-waiting-badge");
  expect(app.shows("id:agent-stop")).toBe(true);
  await app.press("id:agent-permission-option-allow-once");
  await app.waitUntil(() => permissions.includes("allow-once"));
  await app.waitFor("id:agent-permission-resolved");
  await chooseIn(app, "id:agent-session-more", "Close");
  await app.waitFor("id:agent-row-s1");
  expect(["Waiting for approval", "Running"]).toContain(app.accessibility("id:agent-live-status-s1")?.label);
});

test("updates mounted agent cards from live tool events", async () => {
  const session = {
    id: "cursor-session", agent: "Cursor", command: "agent", backend: "acp",
    cwd: "/home/dev/project", title: "Read the project files", status: "running",
    created_ms: 1, updated_ms: 2, seq: 2,
  };
  // The first read call from the Cursor recording, with a test ID and workspace path.
  const read = { type: "tool_call", id: "cursor-read", kind: "read" } as const;
  const location = `${session.cwd}/README.md`;
  const output = "# tidepool\n\nRead tide tables from a CSV file and print the next high tide.";
  const namedRead = { ...read, title: "Read README.md", locations: [location] };
  const queued: AgentEvent[] = [];
  const push = (seq: number, body: AgentEvent["body"]) => queued.push({ seq, session_id: session.id, body });
  const app = await open("./App.tsx", {
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.agentList": () => JSON.stringify([session]),
        "WorkspaceHost.agentAttach": () => JSON.stringify({ session, events: [] }),
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agent_events: queued.splice(0, 1) });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.press("id:agent-row-cursor-session");
  await app.waitFor("id:agent-session-view");

  const card = "id:agent-tool-cursor-read";
  push(3, { ...read, title: "Read File", status: "pending" });
  await app.waitFor(`${card} >> text:Read File`);
  await app.waitFor(`${card} >> text:Pending`);

  push(4, { ...namedRead, status: "pending" });
  await app.waitUntil(() => app.texts().includes(location));
  await app.waitFor(`${card} >> text:Read README.md`);
  expect(app.shows(`${card} >> text:Read File`)).toBe(false);

  push(5, { ...namedRead, status: "in_progress" });
  await app.waitFor(`${card} >> text:Running`);
  await app.press("id:agent-tool-toggle-cursor-read");
  await app.waitUntil(() => !app.texts().includes(location));
  await app.press("id:agent-tool-toggle-cursor-read");

  push(12, { ...namedRead, status: "completed", output });
  await app.waitUntil(() => app.accessibility("id:agent-tool-status-cursor-read")?.label === "Done");
  await app.waitFor(`${card} >> text:/next high tide/`);
  expect(app.shows(`${card} >> text:Read README.md`)).toBe(true);

  // An edit can replace a preview with updated lines or a structured patch.
  const edit = { type: "tool_call", id: "cursor-edit", title: "Edit README.md", kind: "edit", status: "in_progress" } as const;
  const diff = "id:agent-diff-cursor-edit";
  push(34, { ...edit, diff: "+first preview" });
  await app.waitFor(`${diff} >> text:+first preview`);
  push(35, { ...edit, diff: "+revised preview" });
  await app.waitFor(`${diff} >> text:+revised preview`);
  push(36, { ...edit, diff: "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new" });
  await app.waitUntil(() => app.shows(diff) && !app.shows(`${diff} >> text:+revised preview`));
});

test("the agent panel tracks changes and artifacts, forks a conversation and asks a side question", async () => {
  const root = "/home/dev/project";
  type Session = Record<string, unknown> & { id: string };
  const base = {
    agent: "Mock", command: "outpostd", backend: "acp", cwd: root, created_ms: 1, updated_ms: 2,
  };
  const main: Session = { ...base, id: "s1", title: "Tidy the docs", status: "idle", seq: 7 };
  const work: AgentEvent["body"][] = [
    { type: "user_message", text: "Tidy the docs" },
    { type: "tool_call", id: "edit-readme", title: "Edit README.md", kind: "edit", status: "completed", locations: [`${root}/README.md`], diff: "--- a/README.md\n+++ b/README.md\n# Demo\nOld intro.\n\n---\n# Demo\nNew intro.\nSecond line.\n" },
    { type: "tool_call", id: "write-notes", title: "Write docs/notes.md", kind: "edit", status: "completed", locations: ["docs/notes.md"], diff: "--- a/docs/notes.md\n+++ b/docs/notes.md\n\n---\n# Notes\n" },
    { type: "tool_call", id: "remove-old", title: "Delete old.txt", kind: "delete", status: "completed", locations: ["old.txt"] },
    { type: "assistant_text", text: "I wrote [the notes](docs/notes.md).\n\n```sh\ncargo run -- --demo\n```\n\nMore at https://example.com/demo." },
    { type: "done", stop_reason: "end_turn" },
    { type: "user_message", text: "Now add a changelog" },
  ];
  const sessions: Session[] = [main];
  const events: Record<string, AgentEvent[]> = {
    s1: work.map((body, index) => ({ seq: index + 1, session_id: "s1", body })),
  };
  const forks: Array<[string, number]> = [];
  const asked: Array<[string, string]> = [];
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.agentList": () => JSON.stringify(sessions),
        "WorkspaceHost.agentAttach": (id: string, after: number) => JSON.stringify({
          session: sessions.find((session) => session.id === id),
          events: (events[id] ?? []).filter((event) => event.seq > after),
        }),
        "WorkspaceHost.agentFork": (id: string, beforeSeq: number) => {
          forks.push([id, beforeSeq]);
          const copied = (events[id] ?? []).filter((event) => !beforeSeq || event.seq < beforeSeq);
          const fork: Session = { ...base, id: "s2", title: "Tidy the docs", status: "done", seq: copied.length + 1, forked_from: id, copied_seq: copied.length };
          events.s2 = [
            ...copied.map((event, index) => ({ ...event, seq: index + 1, session_id: "s2" })),
            { seq: copied.length + 1, session_id: "s2", body: { type: "status", status: "done" } },
          ];
          sessions.push(fork);
          return JSON.stringify(fork);
        },
        "WorkspaceHost.agentSideQuestion": (id: string, text: string) => {
          asked.push([id, text]);
          const copied = events[id] ?? [];
          const side: Session = { ...base, id: "s3", title: text, status: "idle", seq: copied.length + 2, side_of: id, copied_seq: copied.length };
          events.s3 = [
            ...copied.map((event) => ({ ...event, session_id: "s3" })),
            { seq: copied.length + 1, session_id: "s3", body: { type: "user_message", text } },
            { seq: copied.length + 2, session_id: "s3", body: { type: "assistant_text", text: `Side answer: ${text}` } },
          ];
          sessions.push(side);
          return JSON.stringify(side);
        },
        "WorkspaceHost.agentPrompt": (id: string, text: string) => {
          const list = events[id] ?? [];
          const seq = (list[list.length - 1]?.seq ?? 0) + 1;
          list.push(
            { seq, session_id: id, body: { type: "user_message", text } },
            { seq: seq + 1, session_id: id, body: { type: "assistant_text", text: `Side follow-up: ${text}` } },
          );
          events[id] = list;
          const session = sessions.find((item) => item.id === id)!;
          session.seq = seq + 1;
          return JSON.stringify(session);
        },
        "WorkspaceHost.agentClose": (id: string) => {
          sessions.splice(0, sessions.length, ...sessions.filter((session) => session.id !== id && session.side_of !== id));
        },
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agent_events: [] });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.press("id:agent-row-s1");
  await app.waitFor("id:agent-session-view");
  await app.waitFor("id:agent-tab-changes >> text:3");
  await app.waitFor("id:agent-tab-artifacts >> text:3");

  // Changes: each file once, with its status, and its diff on demand.
  await app.press("id:agent-tab-changes");
  await app.waitFor("text:3 files changed");
  await app.waitFor("id:agent-change-README.md >> text:Modified");
  await app.waitFor("id:agent-change-docs/notes.md >> text:Added");
  await app.waitFor("id:agent-change-old.txt >> text:Deleted");
  expect(app.shows("id:agent-change-diff-write-notes")).toBe(false);
  await app.press("id:agent-change-toggle-docs/notes.md");
  await app.waitFor("id:agent-change-diff-write-notes");

  // Artifacts: the new file, the code block and the link.
  await app.press("id:agent-tab-artifacts");
  await app.waitFor("id:agent-artifact-file-docs/notes.md");
  await app.waitFor("text:cargo run -- --demo");
  await app.waitFor("text:https://example.com/demo");
  await app.press("id:agent-artifact-copy");
  await app.waitUntil(() => app.clipboard() === "cargo run -- --demo");
  await app.waitFor("id:agent-artifact-copied");

  // A side question answers in its own panel and never becomes a session row.
  await app.press("id:agent-tab-chat");
  await app.press("id:agent-side-toggle");
  await app.type("id:agent-follow-up", "Which files changed?");
  await app.press("id:agent-send");
  await app.waitUntil(() => asked.length === 1);
  expect(asked[0]).toEqual(["s1", "Which files changed?"]);
  await app.waitFor("id:agent-side-panel >> text:Side answer: Which files changed?");
  expect(app.shows("id:agent-side-panel >> text:Tidy the docs")).toBe(false);
  // A follow-up goes to the same side question.
  await app.type("id:agent-side-follow-up", "And why?");
  await app.press("id:agent-side-send");
  await app.waitFor("id:agent-side-panel >> text:Side follow-up: And why?");
  expect(asked.length).toBe(1);
  await app.press("id:agent-side-close");
  await app.waitUntil(() => !app.shows("id:agent-side-panel"));
  // The side question stays in Artifacts and opens again from there.
  await app.waitFor("id:agent-tab-artifacts >> text:4");
  await app.press("id:agent-tab-artifacts");
  await app.waitFor("id:agent-artifact-side-s3 >> text:2 questions");
  await app.press("id:agent-artifact-side-s3");
  await app.waitFor("id:agent-side-panel >> text:Side follow-up: And why?");
  await app.press("id:agent-side-close");

  // A fork from the second message copies what came before it and offers the
  // message again to edit.
  await app.press("id:agent-fork-from-7");
  await app.waitUntil(() => forks.length === 1);
  expect(forks[0]).toEqual(["s1", 7]);
  await app.waitFor("id:agent-breadcrumb >> text:This fork");
  await app.waitFor("id:agent-crumb-s1");
  await app.waitFor("id:agent-fork-point");
  await app.waitUntil(() => app.value("id:agent-follow-up") === "Now add a changelog");

  // The fork links back to its parent, and the parent lists the fork.
  await chooseIn(app, "id:agent-session-more", "Open the session this was forked from");
  await app.waitUntil(() => !app.shows("id:agent-breadcrumb"));
  await app.press("id:agent-tab-artifacts");
  await app.press("id:agent-artifact-fork-s2");
  await app.waitFor("id:agent-breadcrumb");
  await app.press("id:agent-crumb-s1");
  await app.waitUntil(() => !app.shows("id:agent-breadcrumb"));
  // Each session has its own tab: back closes the parent's, and closing the
  // fork's leaves the list with nothing selected.
  await chooseIn(app, "id:agent-session-more", "Close");
  await app.press("id:close-file-block:agent:s2");
  await app.waitFor("id:agent-row-fork-s2");
  expect(app.shows("id:agent-row-s3")).toBe(false);
  // The list draws the fork tree like a file tree, and a session folds its forks.
  await app.waitFor("id:agent-tree-row-s2 >> id:agent-tree-guide-0");
  await app.press("id:agent-fold-s1");
  await app.waitUntil(() => !app.shows("id:agent-row-s2"));
  await app.waitFor("id:agent-folded-count-s1");
  await app.press("id:agent-fold-s1");
  await app.waitFor("id:agent-row-s2");
}, 90_000);

test("the model menu opens from a click and from Down+Enter", async () => {
  const stubs = modules();
  let startedModel: string | null = "unset";
  const app = await open("./App.tsx", {
    platform: "linux",
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.daemonConfig": () => JSON.stringify({
          path: "/home/dev/.config/outpost/config.json",
          json: JSON.stringify({
            agents: [{
              name: "Cursor",
              command: "agent",
              backend: "acp",
              models: ["grok-4.7-medium-fast", "grok-4.7-xhigh"],
            }],
          }),
        }),
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: ["agent"], mock: false, local: true }),
        "WorkspaceHost.agentList": () => "[]",
        "WorkspaceHost.agentStart": (_agent: string, model: string | null) => {
          startedModel = model;
          return JSON.stringify({
            id: "s-model",
            agent: "Cursor",
            command: "agent",
            backend: "acp",
            cwd: "/home/dev/project",
            title: "Hello",
            status: "running",
            created_ms: 1,
            updated_ms: 2,
            seq: 1,
          });
        },
        "WorkspaceHost.agentAttach": () => JSON.stringify({
          session: {
            id: "s-model",
            agent: "Cursor",
            command: "agent",
            backend: "acp",
            cwd: "/home/dev/project",
            title: "Hello",
            status: "running",
            created_ms: 1,
            updated_ms: 2,
            seq: 1,
          },
          events: [{ seq: 1, session_id: "s-model", body: { type: "user_message", text: "Hello" } }],
        }),
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agents: 1, agent_events: [] });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-pick-model");
  expect(app.texts()).toContain("Default model");
  await app.press("id:agent-pick-model");
  await app.waitFor("text:grok-4.7-medium-fast");
  await app.waitFor("text:grok-4.7-xhigh");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("text:grok-4.7-xhigh"));
  await app.keyboard.press("down");
  await app.waitFor("text:grok-4.7-medium-fast");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("grok-4.7-medium-fast") && !app.shows("text:grok-4.7-xhigh"));
  await app.press("id:agent-pick-model");
  await app.waitFor("text:grok-4.7-xhigh");
  await app.press("text:grok-4.7-xhigh");
  await app.waitUntil(() => app.texts().includes("grok-4.7-xhigh") && !app.shows("text:grok-4.7-medium-fast"));
  await app.type("id:agent-prompt", "Hello");
  await app.press("id:agent-start");
  await app.waitUntil(() => startedModel === "grok-4.7-xhigh");
});

test("a failed start shows the prompt once and offers to trust the workspace", async () => {
  const stubs = modules();
  const trustChoices: string[] = [];
  const message = "session/new failed: Invalid request: Workspace Trust Required: /tmp/demo is not trusted (-32600)";
  const prompt = "Fix the tide pool\nplease";
  const session = {
    id: "s-fail",
    agent: "Cursor",
    command: "agent",
    backend: "acp",
    cwd: "/home/dev/project",
    title: "New session",
    status: "starting",
    created_ms: 1,
    updated_ms: 2,
    seq: 4,
    error: message,
  };
  const events = [
    { seq: 1, session_id: "s-fail", body: { type: "user_message", text: prompt } },
    { seq: 2, session_id: "s-fail", body: { type: "error", message } },
    { seq: 3, session_id: "s-fail", body: { type: "error", message } },
    { seq: 4, session_id: "s-fail", body: { type: "status", status: "error" } },
  ];
  const listed: Array<Record<string, unknown>> = [];
  const app = await open("./App.tsx", {
    width: 1100,
    height: 760,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: [], mock: true, local: true }),
        "WorkspaceHost.agentList": () => JSON.stringify(listed),
        "WorkspaceHost.agentStart": () => {
          listed.splice(0, listed.length, { ...session, status: "error", title: "Fix the tide pool" });
          return JSON.stringify(session);
        },
        "WorkspaceHost.agentAttach": (_id: string, after: number) => JSON.stringify({
          session: { ...session, status: "error" },
          events: events.filter((event) => event.seq > after),
        }),
        "WorkspaceHost.workspaceTrustSet": (choice: string) => {
          trustChoices.push(choice);
          return JSON.stringify({ choice, environment: "none", environment_path: null, applied: false });
        },
        "WorkspaceHost.workspaceEventsNext": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return JSON.stringify({ lsp: 0, ptys: 0, commands: [], agents: 1, agent_events: [] });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-live-empty");
  await app.press("id:agent-new-session");
  await app.waitFor("id:agent-prompt");
  await app.type("id:agent-prompt", "Fix the tide pool");
  await app.press("id:agent-start");
  await app.waitFor("id:agent-session-view");
  await app.waitFor("id:agent-user");
  await app.waitFor("text:/please/");
  await app.waitFor("text:Trust this workspace to run Cursor here");
  expect(app.texts().filter((text) => text.includes("Trust this workspace"))).toHaveLength(1);
  expect(app.texts().some((text) => text.includes("32600"))).toBe(false);
  expect(app.texts().some((text) => text === "Fix the tide pool")).toBe(true);
  expect(app.texts().some((text) => text === "New session")).toBe(false);
  expect(app.shows("id:agent-stop")).toBe(false);
  expect(app.shows("id:agent-session-error")).toBe(false);
  await app.press("id:agent-trust-workspace");
  await app.waitUntil(() => trustChoices.includes("trusted"));
});

/** A stand-in for the daemon's large-file document: ASCII text, so bytes are characters. */
function fakeLargeFile(lines: number) {
  let doc = "";
  for (let line = 0; line < lines; line++) doc += `line ${String(line).padStart(5, "0")}\n`;
  let saved = doc;
  let dirty = false;
  let recoverable = 1;
  let indexed = 0;
  const calls: { kind: string; offset?: number; end?: number; text?: string }[] = [];
  const info = (extra: Record<string, unknown> = {}) => ({
    path: "big.log",
    size: doc.length,
    dirty,
    recoverable,
    indexed,
    ...(indexed >= doc.length ? { lines: doc.split("\n").length } : {}),
    ...extra,
  });
  const reply = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: "large", doc: 1, info: info(extra) });
  const handle = (_doc: number, opJson: string) => {
    const op = JSON.parse(opJson);
    calls.push(op);
    switch (op.kind) {
      case "open":
      case "close":
        return reply();
      case "read": {
        if (op.backward) {
          let start = Math.max(0, op.offset - op.limit);
          const newline = doc.indexOf("\n", start);
          if (start > 0 && newline >= 0 && newline + 1 < op.offset) start = newline + 1;
          return reply({ text: { offset: start, end: op.offset, text: doc.slice(start, op.offset) } });
        }
        let end = Math.min(doc.length, op.offset + op.limit);
        if (end < doc.length) end = doc.lastIndexOf("\n", end - 1) + 1;
        return reply({ text: { offset: op.offset, end, text: doc.slice(op.offset, end) } });
      }
      case "edit":
        doc = doc.slice(0, op.offset) + op.text + doc.slice(op.end);
        dirty = true;
        indexed = Math.min(indexed, op.offset);
        return reply();
      case "index":
        indexed = Math.min(doc.length, indexed + 100_000);
        return reply();
      case "line_of":
        return reply({ line: doc.slice(0, op.offset).split("\n").length - 1 });
      case "line_start": {
        let at = 0;
        for (let line = 0; line < op.line; line++) {
          at = doc.indexOf("\n", at) + 1;
          if (at === 0) return reply();
        }
        return reply({ offset: at });
      }
      case "search": {
        const found = doc.indexOf(op.query, op.from);
        return reply(found >= 0 ? { offset: found } : {});
      }
      case "save":
        saved = doc;
        dirty = false;
        return reply();
      case "recover":
        doc = "LINE" + doc.slice(4);
        recoverable = 0;
        dirty = true;
        indexed = 0;
        return reply();
      case "discard":
        recoverable = 0;
        return reply();
    }
    throw new Error(`unknown op ${op.kind}`);
  };
  return { handle, calls, saved: () => saved };
}

test("opens a second explorer in the dock, navigates up and reveals the active file", async () => {
  const app = await open("App.tsx", { platform: "linux", width: 1100, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  await app.rightClick("id:entry-src");
  await app.chooseMenuItem("Open in New Explorer");
  await app.waitFor("id:files-1");
  await app.waitFor("id:files-1-entry-src/main.rs");
  expect(app.shows("id:editor-tab-block:files:1")).toBe(true);
  expect(app.shows("id:files-1-entry-README.md")).toBe(false);

  await app.press("id:files-1-entry-src/main.rs");
  await app.waitFor("id:editor-tab-src/main.rs");

  await app.press("id:editor-tab-block:files:1");
  await app.press("id:files-1-up");
  await app.waitFor("id:files-1-entry-README.md");
  expect(app.shows("id:files-1-entry-src/main.rs")).toBe(false);

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Open a new explorer");
  await app.press("id:palette-new-explorer");
  await app.waitFor("id:files-2");
  await app.press("id:files-2-crumb-.");
  await app.waitFor("id:files-2-entry-src");
  await app.press("id:editor-tab-src/main.rs");
  await app.press("id:editor-tab-block:files:2");
  await app.press("id:files-2-reveal");
  await app.waitFor("id:files-2-entry-src/main.rs");
  await app.press("id:close-file-block:files:2");
  await app.waitUntil(() => !app.shows("id:files-2"));
});

test("reads what agents touched on a timer, not in a loop", async () => {
  const stubs = modules();
  let reads = 0;
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.agentTouches": () => {
          reads++;
          return JSON.stringify({ now_ms: 1_000 + reads, touches: [], sessions: [{ id: "s1", title: "Tidy the README", status: reads > 1 ? "running" : "idle" }] });
        },
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.wait(1500);
  // Once on connecting, and once more when a session turned busy.
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThan(5);
});

test("opens each agent session in its own dock block, two side by side", async () => {
  const stubs = modules();
  const info = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id, agent: "Mock ACP", command: "outpostd", backend: "acp", cwd: "/home/dev/project", title,
    status: "idle", created_ms: 1, updated_ms: 2, seq: 1, ...extra,
  });
  const sessions = [info("s1", "Tidy the README"), info("s2", "Fix the build", { created_ms: 3, updated_ms: 4 })];
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.agentHostInfo": () => JSON.stringify({ found: [], mock: true, local: true }),
        "WorkspaceHost.agentList": () => JSON.stringify(sessions),
        "WorkspaceHost.agentAttach": (id: string) => {
          const session = sessions.find((item) => item.id === id)!;
          return JSON.stringify({ session, events: [{ seq: 1, session_id: id, body: { type: "user_message", text: session.title } }] });
        },
      },
    },
  });
  await app.press("id:tab-agents");
  await app.waitFor("id:agent-row-s1");
  await app.press("id:agent-row-s1");
  await app.waitFor("id:block-agent-s1");
  expect(app.shows("id:editor-tab-block:agent:s1")).toBe(true);

  await app.rightClick("id:agent-row-s2");
  await app.chooseMenuItem("Open to the Side");
  await app.waitFor("id:block-agent-s2");
  // Both sessions are on screen at once, each in its own group.
  expect(app.shows("id:block-agent-s1")).toBe(true);
  expect(app.shows("id:editor-tab-block:agent:s1")).toBe(true);
  expect(app.shows("id:editor-tab-block:agent:s2")).toBe(true);

  // Each tab closes on its own.
  await app.press("id:close-file-block:agent:s2");
  await app.waitUntil(() => !app.shows("id:block-agent-s2"));
  expect(app.shows("id:block-agent-s1")).toBe(true);
});

test("moves a terminal into the dock and back, and lists its OSC 7501 activity", async () => {
  const stubs = modules();
  const closed: string[] = [];
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.ptyExchange": (_id: string, offset: number) => JSON.stringify({
          text: offset ? "" : "\x1b]0;deploy\x07\x1b]7501;blocked;Approve the migration?\x07",
          offset: 64,
          dropped: 0,
          eof: false,
          cwd: "/home/dev/project",
        }),
        "WorkspaceHost.ptyClose": (id: string) => { closed.push(id); },
      },
    },
  });
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-tab-label-1");
  await app.waitUntil(() => app.texts().includes("deploy"));
  // The status bar counts what waits on you; the list puts it under Blocked.
  await app.waitUntil(() => app.accessibility("id:status-activity")?.label === "1 waiting");
  await app.press("id:status-activity");
  await app.waitFor("id:editor-tab-block:activity");
  await app.waitFor("id:activity-group-blocked");
  await app.waitFor("id:activity-item-1");
  expect(app.texts()).toContain("Approve the migration?");
  await app.press("id:activity-close");
  await app.waitUntil(() => !app.shows("id:activity-list"));

  await app.rightClick("id:terminal-tab-1");
  await app.chooseMenuItem("Move to Editor Area");
  await app.waitFor("id:block-terminal-1");
  expect(app.shows("id:terminal-tab-1")).toBe(false);
  expect(app.shows("id:editor-tab-block:terminal:1")).toBe(true);
  // Moving it ends nothing.
  expect(closed).toEqual([]);

  await app.press("id:terminal-block-to-panel-1");
  await app.waitUntil(() => !app.shows("id:block-terminal-1"));
  await app.waitFor("id:terminal-tab-1");
  expect(closed).toEqual([]);
});

test("a package's opener shows a .note file in its block, and a button calls a method", async () => {
  const notesPackage = {
    id: "user.notes",
    name: "Notes",
    version: "1.0.0",
    source: "user",
    path: "/home/dev/.config/outpost/packages/user.notes",
    enabled: true,
    kinds: [{
      kind: "board",
      title: "Board",
      show: "view",
      run: ["./board"],
      opens: { extensions: ["note"], globs: [], priority: 80 },
      methods: [{ name: "add", description: "Adds a note" }],
    }],
  };
  const notes = ["first"];
  const started: Array<{ kind: string; args: Record<string, unknown> }> = [];
  const calls: Array<{ id: string; method: string; args: Record<string, unknown> }> = [];
  const paths = new Map<string, string | undefined>();
  const render = (path?: string) => ({
    title: path ? `Board for ${path}` : "Board",
    items: [
      { type: "text", text: `${notes.length} notes`, style: "heading" },
      { type: "list", items: notes },
      { type: "input", name: "note", label: "New note" },
      { type: "button", label: "Add", method: "add", primary: true },
    ],
  });
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [{ name: "main.rs", kind: "file" }, { name: "todo.note", kind: "file" }] : root),
        "WorkspaceHost.fsStat": (path: string) => JSON.stringify({ path, kind: "file", size: 20, content: "text", encoding: "utf-8" }),
        "WorkspaceHost.listPackages": () => JSON.stringify({ type: "packages", packages: [notesPackage] }),
        "WorkspaceHost.blockRequest": (json: string) => {
          const request = JSON.parse(json) as { type: string; id: string; kind: string; method: string; args: Record<string, unknown> };
          if (request.type === "block_list") return JSON.stringify({ type: "blocks", blocks: [] });
          if (request.type === "block_new") {
            started.push({ kind: request.kind, args: request.args });
            const id = `${request.kind}:${started.length}`;
            paths.set(id, (request.args.params as { path?: string } | undefined)?.path);
            return JSON.stringify({ type: "block_result", value: { id } });
          }
          if (request.type !== "block_call") return JSON.stringify({ type: "error", message: "unexpected" });
          calls.push({ id: request.id, method: request.method, args: request.args });
          if (request.method === "add") {
            notes.push(String((request.args.inputs as Record<string, string>).note));
            return JSON.stringify({ type: "block_result", value: null });
          }
          return JSON.stringify({ type: "block_result", value: { tree: render(paths.get(request.id)) } });
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/todo.note");
  await app.press("id:entry-src/todo.note");
  const block = "id:pkg-block-user-notes-board-1";
  await app.waitFor(block);
  await app.waitUntil(() => app.texts().includes("Board for src/todo.note"));
  expect(started[0]).toEqual({ kind: "user.notes/board", args: { params: { path: "src/todo.note" } } });
  expect(calls[0]).toEqual({ id: "user.notes/board:1", method: "view", args: {} });
  expect(app.texts()).toContain("1 notes");

  await app.type("id:pkg-block-user-notes-board-1-input-note", "buy milk");
  await app.press("id:pkg-block-user-notes-board-1-button-add");
  // The block redraws when it pushes a view; here the call is what counts.
  await app.waitUntil(() => calls.some((call) => call.method === "add"));
  expect(calls.find((call) => call.method === "add")).toEqual({ id: "user.notes/board:1", method: "add", args: { inputs: { note: "buy milk" } } });
  expect(notes).toEqual(["first", "buy milk"]);

  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Open Board");
  await app.press("id:palette-package-block-user.notes/board");
  await app.waitFor("id:pkg-block-user-notes-board-2");
  expect(started[1]).toEqual({ kind: "user.notes/board", args: {} });
});

for (const platform of ["linux", "windows"] as const) {
  test(`a package's shortcut in Settings reads as the keys to press on ${platform}`, async () => {
    const app = await open("App.tsx", {
      platform,
      width: 1200,
      height: 760,
      modules: {
        "outpost-native": {
          ...modules()["outpost-native"],
          "WorkspaceHost.listPackages": () => JSON.stringify({ type: "packages", packages: [{
            id: "user.notes",
            name: "Notes",
            version: "1.0.0",
            source: "user",
            path: "/home/dev/.config/outpost/packages/user.notes",
            enabled: true,
            kinds: [{
              kind: "board",
              title: "Board",
              show: "view",
              run: ["./board"],
              methods: [{ name: "summary", palette: "Show the notes", key: "mod+alt+n" }, { name: "clear" }],
            }],
          }] }),
        },
      },
    });
    await app.waitFor("id:entry-src");
    await app.press("id:open-settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-category-packages");
    await app.waitFor("id:pkg-keys-user.notes");
    expect(app.texts()).toContain("Keys: Ctrl+Alt+N runs Show the notes");
  });
}

test("opens another workspace beside this one, previews its file and copies files both ways", async () => {
  const copies: Array<[string, string, string, string]> = [];
  const devbox = "devbox:/srv/app";
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.clientState": () => JSON.stringify({ workspaceRail: [{ name: "Devbox", target: devbox }] }),
        "WorkspaceHost.peerOpen": (target: string) => JSON.stringify({ target, root: "/srv/app", host: "devbox", entries: [] }),
        "WorkspaceHost.peerClose": () => {},
        "WorkspaceHost.peerList": (target: string, path: string) => JSON.stringify(target === devbox && path === "."
          ? [{ name: "logs", kind: "directory" }, { name: "notes.txt", kind: "file" }]
          : [{ name: "today.log", kind: "file" }]),
        "WorkspaceHost.peerStat": (_target: string, path: string) => JSON.stringify({ path, kind: "file", size: 11, content: "text" }),
        // "remote note" in base64.
        "WorkspaceHost.peerReadRange": () => JSON.stringify({ offset: 0, data: "cmVtb3RlIG5vdGU=", size: 11, eof: true }),
        "WorkspaceHost.peerCopy": (from: string, fromPath: string, to: string, toPath: string) => {
          copies.push([from, fromPath, to, toPath]);
          return JSON.stringify({ files: 1, bytes: 11 });
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:top-command-trigger");
  await app.type("id:palette-query", "Open another workspace beside");
  await app.press("id:palette-open-host");
  await app.chooseMenuItem("Devbox");
  await app.waitFor("id:files-host-1");
  await app.waitFor("id:files-host-1-entry-notes.txt");
  expect(app.shows("id:files-host-1-host")).toBe(true);
  expect(app.texts()).toContain(devbox);

  await app.press("id:files-host-1-entry-notes.txt");
  await app.waitUntil(() => app.texts().some((text) => text.includes("notes.txt · Devbox")));
  expect(app.texts().some((text) => text.includes("remote note"))).toBe(true);

  await app.press("id:editor-tab-block:files:host-1");
  await app.rightClick("id:files-host-1-entry-notes.txt");
  await app.chooseMenuItem("Copy to project");
  await app.waitUntil(() => copies.length === 1);
  expect(copies[0]).toEqual([devbox, "notes.txt", "", "notes.txt"]);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Copied 1 file(s)")));

  await app.rightClick("id:entry-README.md");
  await app.chooseMenuItem("Copy to Devbox");
  await app.waitUntil(() => copies.length === 2);
  expect(copies[1]).toEqual(["", "README.md", devbox, "README.md"]);

  await app.press("id:close-file-block:files:host-1");
  await app.waitUntil(() => !app.shows("id:files-host-1"));
});

test("a log with color codes opens in colored output", async () => {
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [{ name: "build.log", kind: "file" }, { name: "cut.png", kind: "file" }] : root),
        "WorkspaceHost.fsStat": (path: string) => JSON.stringify(path.endsWith(".log")
          ? { path, kind: "file", size: 40, content: "text", encoding: "utf-8", escapes: true }
          : { path, kind: "file", size: 60, content: "image", mime: "image/png" }),
        "WorkspaceHost.fsReadRange": (_path: string, offset: number) => JSON.stringify({ offset, data: "G1sxOzMxbWVycm9yG1swbTogbWlzbWF0Y2hlZCB0eXBlcwogMTAlDTEwMCUK", size: 40, eof: true }),
        "WorkspaceHost.fsImage": () => JSON.stringify({ uri: "data:image/png;base64,iVBORw0KGgo=", width: 16, height: 12, mime: "image/png" }),
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/build.log");
  await app.press("id:entry-src/build.log");
  await app.waitFor("id:ansi-viewer");
  await app.waitFor("id:ansi-line-1");
  // The colored spans read as one line, without the escape codes.
  expect(app.texts()).toContain("error: mismatched types");
  expect(app.texts()).toContain("100%");
  expect(app.texts().some((text) => text.includes("\x1b") || text.includes("[1;31m"))).toBe(false);
  expect(app.texts().some((text) => text.startsWith("2 lines"))).toBe(true);
});

test("a zip opens as a folder: a member shows as text and extracts next to the archive", async () => {
  const extracted: Array<[string, string, string]> = [];
  const app = await open("App.tsx", {
    platform: "linux",
    width: 1200,
    height: 760,
    modules: {
      "outpost-native": {
        ...modules()["outpost-native"],
        "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [{ name: "bundle.zip", kind: "file" }] : root),
        "WorkspaceHost.fsStat": (path: string) => JSON.stringify({ path, kind: "file", size: 900, content: "archive", mime: "application/zip" }),
        "WorkspaceHost.fsArchiveList": () => JSON.stringify({ entries: [
          { path: "docs", kind: "directory", size: 0 },
          { path: "docs/readme.txt", kind: "file", size: 16 },
          { path: "logo.png", kind: "file", size: 400 },
        ], truncated: false }),
        // "Inside the zip." in base64.
        "WorkspaceHost.fsArchiveRead": (_path: string, _member: string, offset: number) => JSON.stringify({ offset, data: "SW5zaWRlIHRoZSB6aXAu", size: 16, eof: true }),
        "WorkspaceHost.fsArchiveExtract": (path: string, member: string, dest: string) => { extracted.push([path, member, dest]); },
      },
    },
  });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-src/bundle.zip");
  await app.press("id:entry-src/bundle.zip");
  await app.waitFor("id:archive-viewer");
  await app.waitFor("id:files-archive-entry-docs");
  expect(app.texts().some((text) => text.startsWith("2 files"))).toBe(true);
  await app.press("id:files-archive-entry-docs");
  await app.waitFor("id:files-archive-entry-docs/readme.txt");
  await app.press("id:files-archive-entry-docs/readme.txt");
  await app.waitUntil(() => app.texts().some((text) => text.includes("readme.txt · bundle.zip")));
  expect(app.texts().some((text) => text.includes("Inside the zip."))).toBe(true);
  await app.press("id:editor-tab-view:src/bundle.zip");
  await app.rightClick("id:files-archive-entry-logo.png");
  await app.chooseMenuItem("Extract next to the archive");
  await app.waitUntil(() => extracted.length === 1);
  expect(extracted[0]).toEqual(["src/bundle.zip", "logo.png", "src/logo.png"]);
});

test("a port a terminal's program listens on shows in the status bar and opens through a tunnel", async () => {
  const stubs = modules();
  let listening: Array<Record<string, unknown>> = [];
  const forwarded: number[] = [];
  const stopped: number[] = [];
  let tunnels: Array<[number, number]> = [];
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "/bin/bash", agent: null }),
        "WorkspaceHost.listeningPorts": () => JSON.stringify(listening),
        "WorkspaceHost.forwardPort": (port: number) => {
          forwarded.push(port);
          tunnels = [[port, 15173]];
          return JSON.stringify({ port, local_port: 15173, url: "http://localhost:15173/", tunnel: true });
        },
        "WorkspaceHost.portTunnels": () => JSON.stringify(tunnels),
        "WorkspaceHost.stopForward": (port: number) => { stopped.push(port); tunnels = []; },
      },
    },
  });
  await app.waitFor("id:entry-src");
  expect(app.shows("id:status-ports")).toBe(false);
  listening = [{ port: 5173, address: "127.0.0.1", pid: 42, command: "node", pty: "1" }];
  await app.waitFor("id:status-ports", { timeout: 8000 });
  expect(app.accessibility("id:status-ports")?.label).toBe("Port 5173");
  await app.press("id:status-ports");
  await app.waitFor("id:port-5173");
  await app.press("id:port-5173-open");
  await app.waitUntil(() => app.openedUrls().includes("http://localhost:15173/"));
  expect(forwarded).toEqual([5173]);
  await app.waitFor("id:port-5173-stop");
  expect(app.texts().some((text) => text.includes("tunnel to localhost:15173"))).toBe(true);
  await app.press("id:port-5173-stop");
  await app.waitUntil(() => !app.shows("id:port-5173-stop"));
  expect(stopped).toEqual([5173]);
});

test("an agent's permission request shows in every window, and the first answer wins", async () => {
  const stubs = modules();
  let pending: Array<Record<string, unknown>> = [];
  const answers: Array<[string, string, string | null]> = [];
  let elsewhere = false;
  const prompt = {
    session: "a1",
    agent: "Claude Code",
    session_title: "Tidy the README",
    request_id: "7",
    title: "Run cargo test",
    options: [{ id: "allow-once", name: "Allow once", kind: "allow_once" }, { id: "reject-once", name: "Reject", kind: "reject_once" }],
  };
  const app = await open("./App.tsx", {
    width: 1200,
    height: 760,
    platform: "linux",
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WorkspaceHost.promptList": () => JSON.stringify(pending),
        "WorkspaceHost.agentPermission": (id: string, request: string, option: string | null) => {
          if (elsewhere) throw new Error("no pending permission request 7");
          answers.push([id, request, option]);
          pending = [];
          return JSON.stringify({ id, status: "running" });
        },
      },
    },
  });
  await app.waitFor("id:entry-src");
  expect(app.shows("id:prompt-bar")).toBe(false);
  pending = [prompt];
  await app.waitFor("id:prompt-bar", { timeout: 5000 });
  expect(app.texts()).toContain("Claude Code asks");
  expect(app.texts()).toContain("Run cargo test");
  await app.press("id:prompt-option-allow-once");
  await app.waitUntil(() => !app.shows("id:prompt-bar"));
  expect(answers).toEqual([["a1", "7", "allow-once"]]);

  // Another window answered first: this one says so and drops the bar.
  elsewhere = true;
  pending = [prompt];
  await app.waitFor("id:prompt-bar", { timeout: 5000 });
  pending = [];
  await app.press("id:prompt-option-reject-once");
  await app.waitUntil(() => app.texts().some((text) => text.includes("already answered")));
  expect(app.shows("id:prompt-bar")).toBe(false);
});
