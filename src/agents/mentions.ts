// `@file` and `/command` in a message box: what is being typed at the caret,
// and what choosing a suggestion makes of it.
import type { AgentAttachment, AgentCommand } from "./protocol";

export type Token = { sign: "@" | "/"; query: string; start: number };

/**
 * The mention or command that the caret is in. A command is the first word of
 * the message; a mention starts a word anywhere.
 */
export function tokenAt(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  const command = /^\/(\S*)$/.exec(before);
  if (command) return { sign: "/", query: command[1] ?? "", start: 0 };
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!mention) return null;
  const query = mention[1] ?? "";
  return { sign: "@", query, start: before.length - query.length - 1 };
}

/** `path` as a message names it. */
export function mentionOf(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/** The text with `insert` in place of the token, and where the caret goes. */
export function complete(text: string, token: Token, caret: number, insert: string): { text: string; caret: number } {
  const rest = text.slice(caret);
  const gap = /^\s/.test(rest) ? "" : " ";
  return { text: text.slice(0, token.start) + insert + gap + rest, caret: token.start + insert.length + 1 };
}

/** The attachments that a message doesn't name itself, which show beside it. */
export function shownAttachments(text: string, attachments: readonly AgentAttachment[] | undefined): AgentAttachment[] {
  return (attachments ?? []).filter((one) => !(one.kind === "file" && one.path && text.includes(mentionOf(one.path))));
}

/** The commands `query` starts first, then those that have it. */
export function matchingCommands(commands: readonly AgentCommand[], query: string): AgentCommand[] {
  const needle = query.toLowerCase();
  const starts = commands.filter((command) => command.name.toLowerCase().startsWith(needle));
  return [...starts, ...commands.filter((command) => !starts.includes(command) && command.name.toLowerCase().includes(needle))];
}

/** A passage as a Markdown quote, before what is already written. */
export function quoted(passage: string, draft: string): string {
  const quote = passage.trim().split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
  return draft.trim() ? `${draft.trimEnd()}\n\n${quote}\n\n` : `${quote}\n\n`;
}
