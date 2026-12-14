export type WorkspaceCommand = {
  id: string;
  title: string;
  command: string;
  cwd?: string;
};

const COMMAND_ID = /^[A-Za-z0-9._-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseWorkspaceCommand(value: unknown): WorkspaceCommand | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !COMMAND_ID.test(value.id)) return null;
  if (typeof value.title !== "string" || !value.title.trim()) return null;
  if (typeof value.command !== "string" || !value.command.trim()) return null;
  if (value.command.includes("\0")) return null;
  const command: WorkspaceCommand = {
    id: value.id,
    title: value.title.trim(),
    command: value.command,
  };
  if (value.cwd != null) {
    if (typeof value.cwd !== "string" || /[\0\r\n]/.test(value.cwd)) return null;
    const cwd = value.cwd.trim();
    if (cwd) command.cwd = cwd;
  }
  return command;
}

/** Palette and `outpost run` id for a workspace command. */
export function workspaceCommandActionId(id: string): string {
  return `run:${id}`;
}

/** Shell line sent to a new terminal, including Enter. */
export function workspaceCommandInput(command: WorkspaceCommand): string {
  const body = command.cwd
    ? `cd ${shellQuote(command.cwd)} && ${command.command}`
    : command.command;
  return /[\r\n]$/.test(body) ? body.replace(/\n$/, "\r") : `${body}\r`;
}

/** Valid commands from `<workspace>/.outpost/commands.json`. Invalid entries are skipped. */
export function parseWorkspaceCommands(text: string): WorkspaceCommand[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const commands: WorkspaceCommand[] = [];
  for (const entry of parsed) {
    const command = parseWorkspaceCommand(entry);
    if (!command || seen.has(command.id)) continue;
    seen.add(command.id);
    commands.push(command);
  }
  return commands;
}
