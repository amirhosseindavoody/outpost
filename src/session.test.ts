import { expect, test } from "nsh/test";
import {
  extractAgentScope,
  updateAgentScopeDoc,
  RECENT_FILE_LIMIT,
  extractWorkspaceState,
  pushRecentFile,
  recentFilesFromTabs,
  sanitizeRecentFiles,
  updateWorkspaceStateDoc,
} from "./session";

test("keeps a newest-first recent file list capped at 10", () => {
  const initial = ["b.ts"];
  expect(pushRecentFile(initial, "b.ts")).toBe(initial);
  expect(pushRecentFile(initial, "")).toBe(initial);
  expect(pushRecentFile(initial, "untitled:1")).toBe(initial);
  expect(pushRecentFile(initial, "outpost: Note")).toBe(initial);
  expect(pushRecentFile(["c.ts", "b.ts", "a.ts"], "a.ts")).toEqual(["a.ts", "c.ts", "b.ts"]);

  let recent: string[] = [];
  for (let index = 0; index < RECENT_FILE_LIMIT + 2; index++) {
    recent = pushRecentFile(recent, `f${index}.ts`);
  }
  expect(recent).toHaveLength(RECENT_FILE_LIMIT);
  expect(recent[0]).toBe("f11.ts");
  expect(recent.includes("f0.ts")).toBe(false);
  expect(recent.includes("f1.ts")).toBe(false);
  expect(pushRecentFile(recent, "f11.ts")).toBe(recent);
});

test("sanitizes recent files and seeds them from open tabs", () => {
  expect(sanitizeRecentFiles(JSON.parse('["a.ts"," a.ts ","untitled:2","outpost: Note","",1,"b.ts"]'))).toEqual(["a.ts", "b.ts"]);
  expect(sanitizeRecentFiles("nope")).toEqual([]);
  expect(recentFilesFromTabs(["a.ts", "untitled:1", "b.ts", "outpost: Note"], "b.ts")).toEqual(["b.ts", "a.ts"]);
  expect(recentFilesFromTabs(["a.ts"], null)).toEqual(["a.ts"]);
  expect(recentFilesFromTabs(["a.ts", "untitled:1"], "untitled:1")).toEqual(["a.ts"]);

  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: ["a.ts"],
    activeFile: "a.ts",
    folder: "",
    recentFiles: ["b.ts", "a.ts", "b.ts", "  ", "untitled:1", "outpost: Note"],
  });
  expect(extractWorkspaceState(doc, "local:/repo")?.recentFiles).toEqual(["b.ts", "a.ts"]);
  const cleared = updateWorkspaceStateDoc(doc, "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
  });
  expect(extractWorkspaceState(cleared, "local:/repo")?.recentFiles).toBeUndefined();
});

test("the agent list scope is kept for every workspace and defaults to the open one", () => {
  expect(extractAgentScope("{}")).toBe("workspace");
  expect(extractAgentScope("not json")).toBe("workspace");
  expect(extractAgentScope(JSON.stringify({ agentScope: "everything" }))).toBe("workspace");
  const saved = updateAgentScopeDoc(JSON.stringify({ workspaceRail: [{ name: "a", target: "/a" }] }), "all");
  expect(extractAgentScope(saved)).toBe("all");
  expect(JSON.parse(saved).workspaceRail).toEqual([{ name: "a", target: "/a" }]);
  const cleared = updateAgentScopeDoc(saved, "workspace");
  expect(extractAgentScope(cleared)).toBe("workspace");
  expect("agentScope" in JSON.parse(cleared)).toBe(false);
});
