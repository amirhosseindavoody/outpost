// The native module's stand-ins for tests that open the whole app.

/** What the stub workspace's root folder holds. */
export const root = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];

/** Stand-ins for the native module, enough for the app to open a small workspace. */
export function modules() {
  const snapshot = (path: string, text: string) => JSON.stringify({ path, text, revision: 0, dirty: false, conflict: false, exists: true });
  const getBuffer = (path: string) => {
    if (path === "src/main.rs") return snapshot(path, "fn main() {}");
    if (path === "README.md") return snapshot(path, "# Outpost");
    throw new Error("binary files cannot be viewed");
  };
  return {
    "outpost-native": {
      // As a workspace that wants the whole text, so that a test needs only bufferEdit. Edits.test.tsx tests the edits.
      "BufferEdits.send": () => "",
      "BufferEdits.matches": () => true,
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
      "WindowHost.clientConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: "{}" }),
      "WorkspaceHost.daemonConfig": () => JSON.stringify({ path: "/home/dev/.config/outpost/config.json", json: "{}" }),
      "WorkspaceHost.workspaceConfig": () => JSON.stringify({ path: "/home/dev/project/.outpost/settings.json", json: "{}" }),
      "WindowHost.firstLaunch": false,
      "Releases.justUpdated": false,
      "Releases.latest": () => { throw new Error("no network"); },
      "WindowHost.agents": () => null,
      "WindowHost.knownHosts": () => [],
      "WindowHost.wslDistributions": () => [],
      "WindowHost.clientState": () => "{}",
      "WindowHost.clientStateUpdate": (json: string) => json,
      // One repository, around the workspace, that nobody has written in.
      "WorkspaceHost.ask": (request: string) => JSON.stringify(JSON.parse(request).type === "lsp_select"
        ? { selection: { state: "none", choices: [], problems: [] } }
        : { formatter: null, text: "" }),
      "WorkspaceHost.git": (request: string) => {
        const { op } = JSON.parse(request);
        return JSON.stringify({
          reply: {
            op, commits: [], lines: [], current: "main", branches: [], truncated: false, patch: "", omitted: [],
            repositories: [{ folder: "", branch: "main", changed: 0 }],
          },
        });
      },
      "WorkspaceHost.gitRepositories": () => {},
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
      // No agent is configured. `fakeAgents` has some.
      "WorkspaceHost.agentRequest": () => JSON.stringify({ agents: [], files: [] }),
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
