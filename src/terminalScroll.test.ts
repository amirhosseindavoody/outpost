import { expect, test } from "nsh/test";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";
import {
  findInScrollback,
  lastScrollbackLine,
  matchLabel,
  resumeLine,
  retainScrollback,
  sanitizeTerminalScrollback,
  stepMatch,
} from "./terminalScroll";

test("searches plain scrollback and keeps the newest lines", () => {
  const text = "\x1b[31malpha\x1b[0m\r\nbeta alpha\r\n";
  const matches = findInScrollback(text, "alpha", false);
  expect(matches.map((item) => item.excerpt)).toEqual(["alpha", "beta alpha"]);
  expect(matchLabel("alpha", matches, 1)).toBe("2 of 2: beta alpha");
  expect(stepMatch(1, matches.length, 1)).toBe(0);
  expect(lastScrollbackLine(text)).toBe("beta alpha");
  expect(retainScrollback(`${"x".repeat(70_000)}\nend`)).toMatch(/end$/);
});

test("round-trips bounded terminal scrollback in workspace state", () => {
  const saved = sanitizeTerminalScrollback([
    { id: "1", title: "build", cwd: "/repo/src", policy: "hold", text: "alpha\n" },
    { id: "1", title: "dup", text: "nope" },
    { id: "", text: "drop" },
  ]);
  expect(saved).toEqual([
    { id: "1", title: "build", cwd: "/repo/src", policy: "hold", text: "alpha\n" },
  ]);
  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
    terminalScrollback: saved,
  });
  expect(extractWorkspaceState(doc, "local:/repo")?.terminalScrollback).toEqual(saved);
});

test("keeps a valid resume command and quotes its directory", () => {
  const saved = sanitizeTerminalScrollback([
    { id: "a", title: "", cwd: "/w", policy: "follow", text: "", resume: { command: "claude --resume 42", cwd: "/w/it's here" } },
    { id: "b", title: "", cwd: "/w", policy: "follow", text: "", resume: { command: "rm\nx", cwd: "/w" } },
    { id: "c", title: "", cwd: "/w", policy: "follow", text: "", resume: { command: "ls", cwd: "relative" } },
  ]);
  expect(saved[0].resume).toEqual({ command: "claude --resume 42", cwd: "/w/it's here" });
  expect(saved[1].resume).toBe(undefined);
  expect(saved[2].resume).toBe(undefined);
  expect(resumeLine(saved[0].resume!)).toBe("cd -- '/w/it'\\''s here' && claude --resume 42\r");
  expect(resumeLine({ command: "top", cwd: "" })).toBe("top\r");
  expect(resumeLine({ command: "top", cwd: "C:/it's here" })).toBe("cd 'C:/it''s here'; top\r");
});
