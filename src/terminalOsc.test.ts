import { expect, test } from "nsh/test";
import { OSC52_MAX_BYTES, parseOsc7577, parseOsc7Path, sanitizeOscTitle, scanTerminalOsc } from "./terminalOsc";

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const group = (a << 16) | (b << 8) | c;
    out += table[(group >> 18) & 63] + table[(group >> 12) & 63];
    out += i + 1 < bytes.length ? table[(group >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? table[group & 63] : "=";
  }
  return out;
}

test("reads OSC titles, clipboard copies, and file URLs", () => {
  const payload = encodeBase64("hello");
  const scanned = scanTerminalOsc("", `\x1b]0;build job\x07ready\x1b]52;c;${payload}\x1b\\`);
  expect(scanned.visible).toBe("ready");
  expect(scanned.actions).toEqual([
    { type: "title", title: "build job" },
    { type: "clipboard", text: "hello" },
  ]);
  expect(parseOsc7Path("file://host/home/dev/my%20proj")).toBe("/home/dev/my proj");
  expect(parseOsc7Path("file://host/C:/work/my%20proj")).toBe("C:/work/my proj");
  const cwd = scanTerminalOsc("", "\x1b]7;file://localhost/home/dev/project/src\x07");
  expect(cwd.actions).toEqual([{ type: "cwd", path: "/home/dev/project/src" }]);
});

test("keeps mode sequences and joins a split OSC", () => {
  const first = scanTerminalOsc("", "\x1b[?1049h\x1b]2;partial");
  expect(first.visible).toBe("\x1b[?1049h");
  expect(first.actions).toEqual([]);
  expect(first.pending.startsWith("\x1b]2;")).toBe(true);
  const second = scanTerminalOsc(first.pending, " title\x07");
  expect(second.visible).toBe("");
  expect(second.actions).toEqual([{ type: "title", title: "partial title" }]);
});

test("drops OSC 52 queries and copies over the size cap", () => {
  const query = scanTerminalOsc("", "\x1b]52;c;?\x07");
  expect(query.actions).toEqual([]);
  expect(query.visible).toBe("");
  const huge = "A".repeat(Math.ceil((OSC52_MAX_BYTES + 1) / 3) * 4);
  const dropped = scanTerminalOsc("", `\x1b]52;;${huge}\x07`);
  expect(dropped.actions).toEqual([]);
});

test("OSC 7501 reports a program's activity", () => {
  const scanned = scanTerminalOsc("", "a\x1b]7501;working\x07b\x1b]7501;blocked;Allow rm -rf build?\x1b\\c\x1b]7501;state=done;message=All tests pass\x07\x1b]7501;sleepy\x07");
  expect(scanned.visible).toBe("abc");
  expect(scanned.actions).toEqual([
    { type: "activity", activity: "working" },
    { type: "activity", activity: "blocked", message: "Allow rm -rf build?" },
    { type: "activity", activity: "done", message: "All tests pass" },
  ]);
});

test("OSC 7577 registers and clears a program's resume command", () => {
  const scanned = scanTerminalOsc("", "a\x1b]7577;claude --resume 42\x07b\x1b]7577;cwd=/home/dev/project/app;npm run dev\x1b\\c\x1b]7577;\x07");
  expect(scanned.visible).toBe("abc");
  expect(scanned.actions).toEqual([
    { type: "resume", command: "claude --resume 42" },
    { type: "resume", command: "npm run dev", cwd: "/home/dev/project/app" },
    { type: "resume", command: "" },
  ]);
  expect(parseOsc7577("cmd=vim notes.md")).toEqual({ type: "resume", command: "vim notes.md" });
  expect(parseOsc7577("cwd=relative;ls")).toBe(undefined);
  expect(parseOsc7577("echo a\u0007b")).toBe(undefined);
  expect(parseOsc7577("x".repeat(2000))).toBe(undefined);
});

test("a console Windows named after its program shows the program's name", () => {
  expect(sanitizeOscTitle("Administrator: C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe("pwsh");
  expect(sanitizeOscTitle("C:\\Windows\\system32\\cmd.exe")).toBe("cmd");
  expect(sanitizeOscTitle("C:\\Windows\\system32\\cmd.exe - ping example.com")).toBe("C:\\Windows\\system32\\cmd.exe - ping example.com");
});
