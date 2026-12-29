/** Bounded terminal scrollback search and the saved view of a shell. */
import { isAbsolutePath } from "./absolutePath";

export const SCROLLBACK_MAX_CHARS = 64 * 1024;
export const SCROLLBACK_MAX_LINES = 4000;
export const SCROLLBACK_MAX_SESSIONS = 8;

export type ScrollPolicy = "follow" | "hold";

export type TerminalMatch = {
  line: number;
  column: number;
  excerpt: string;
};

export type SavedTerminalScrollback = {
  id: string;
  title: string;
  cwd: string;
  policy: ScrollPolicy;
  text: string;
  /** The command a program registered with OSC 7577, and where it ran. */
  resume?: ResumeCommand;
};

export type ResumeCommand = { command: string; cwd: string };

/** The shell line that runs a resume command in its directory. */
export function resumeLine(resume: ResumeCommand): string {
  // PowerShell doubles a quote and, before version 7, has no `&&`.
  if (/^[A-Za-z]:/.test(resume.cwd)) return `cd '${resume.cwd.replace(/'/g, "''")}'; ${resume.command}\r`;
  const quoted = "'" + resume.cwd.replace(/'/g, "'\\''") + "'";
  return resume.cwd ? `cd -- ${quoted} && ${resume.command}\r` : `${resume.command}\r`;
}

function sanitizeResume(value: unknown): ResumeCommand | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const command = typeof record.command === "string" ? record.command.trim() : "";
  const cwd = typeof record.cwd === "string" ? record.cwd : "";
  if (!command || command.length > 1024 || /[\u0000-\u001f\u007f]/.test(command)) return;
  if (cwd && (!isAbsolutePath(cwd) || cwd.length > 1024 || /[\u0000-\u001f\u007f]/.test(cwd))) return;
  return { command, cwd };
}

export function plainTerminalText(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/\r/g, "");
}

export function retainScrollback(text: string): string {
  let next = plainTerminalText(text);
  const lines = next.split("\n");
  if (lines.length > SCROLLBACK_MAX_LINES) next = lines.slice(lines.length - SCROLLBACK_MAX_LINES).join("\n");
  if (next.length > SCROLLBACK_MAX_CHARS) next = next.slice(next.length - SCROLLBACK_MAX_CHARS);
  return next;
}

export function findInScrollback(text: string, query: string, caseSensitive: boolean): TerminalMatch[] {
  if (!query) return [];
  const lines = retainScrollback(text).split("\n");
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: TerminalMatch[] = [];
  for (let line = 0; line < lines.length; line++) {
    const hay = caseSensitive ? lines[line] : lines[line].toLowerCase();
    let from = 0;
    while (from <= hay.length) {
      const column = hay.indexOf(needle, from);
      if (column < 0) break;
      matches.push({ line, column, excerpt: lines[line].slice(0, 200) });
      if (matches.length >= 500) return matches;
      from = column + Math.max(needle.length, 1);
    }
  }
  return matches;
}

export function stepMatch(index: number, count: number, delta: number): number {
  if (count <= 0) return -1;
  const start = index < 0 ? 0 : index;
  return (start + delta + count) % count;
}

export function matchLabel(query: string, matches: TerminalMatch[], index: number): string {
  if (!query) return "Type to search scrollback";
  if (!matches.length) return "No matches";
  const item = matches[index] ?? matches[0];
  return `${(index < 0 ? 0 : index) + 1} of ${matches.length}: ${item.excerpt}`;
}

export function lastScrollbackLine(text: string): string {
  const lines = retainScrollback(text).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim()) return lines[i];
  }
  return "";
}

export function sanitizeTerminalScrollback(value: unknown): SavedTerminalScrollback[] {
  if (!Array.isArray(value)) return [];
  const saved: SavedTerminalScrollback[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    if (!id || id.length > 64 || seen.has(id) || saved.length >= SCROLLBACK_MAX_SESSIONS) continue;
    seen.add(id);
    saved.push({
      id,
      title: typeof record.title === "string" ? record.title.slice(0, 120) : "",
      cwd: typeof record.cwd === "string" ? record.cwd.slice(0, 1024) : "",
      policy: record.policy === "hold" ? "hold" : "follow",
      text: typeof record.text === "string" ? retainScrollback(record.text) : "",
      ...(sanitizeResume(record.resume) ? { resume: sanitizeResume(record.resume) } : {}),
    });
  }
  return saved;
}
