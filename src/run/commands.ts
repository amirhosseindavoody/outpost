export type WorkspaceCommand = {
  id: string;
  title: string;
  command: string;
  cwd?: string;
  /** Environment variables, set for this command only. */
  env?: Record<string, string>;
};

const COMMAND_ID = /^[A-Za-z0-9._-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function shellQuote(value: string): string {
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
  if (isRecord(value.env)) {
    const env = Object.entries(value.env)
      .filter(([name, text]) => ENV_NAME.test(name) && ["string", "number", "boolean"].includes(typeof text) && !/[\0\r\n]/.test(String(text)))
      .map(([name, text]) => [name, String(text)]);
    if (env.length) command.env = Object.fromEntries(env);
  }
  return command;
}

/** Palette and `outpost run` id for a workspace command. */
export function workspaceCommandActionId(id: string): string {
  return `run:${id}`;
}

/** Shell line sent to a new terminal, including Enter. */
export function workspaceCommandInput(command: WorkspaceCommand): string {
  // `env` and `sh -c` say the same thing in every shell, fish included.
  const env = Object.entries(command.env ?? {}).map(([name, value]) => `${name}=${shellQuote(value)}`);
  const run = env.length ? `env ${env.join(" ")} sh -c ${shellQuote(command.command)}` : command.command;
  const body = command.cwd ? `cd ${shellQuote(command.cwd)} && ${run}` : run;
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

/** The line that runs a Python or shell file, or null for any other file. */
export function runFileInput(path: string, text: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const script = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?|\/(?:[\w.-]+\/)*)(python[\d.]*|bash|sh|zsh|fish|dash|ksh)\b/.exec(text)?.[1];
  const other = /^#!/.test(text) && !script;
  const known = /\.pyw?$/.test(name) ? "python3"
    : /\.(?:sh|bash)$/.test(name) ? "bash"
    : /\.(zsh|fish|ksh)$/.exec(name)?.[1];
  const program = other ? undefined : script ?? known;
  if (!program) return null;
  // A name that starts with "-" would read as an option.
  return `${program} ${shellQuote(path.startsWith("-") ? `./${path}` : path)}\r`;
}

/** An id for a new command, from its title, that no other command has. */
export function newCommandId(title: string, commands: readonly WorkspaceCommand[]): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "run";
  let id = base;
  for (let number = 2; commands.some((command) => command.id === id); number++) id = `${base}-${number}`;
  return id;
}

/** `KEY=value` lines as variables; other lines are named in `wrong`. */
export function parseEnvLines(text: string): { env: Record<string, string>; wrong: string[] } {
  const env: Record<string, string> = {};
  const wrong: string[] = [];
  for (const line of text.split("\n").map((part) => part.trim()).filter(Boolean)) {
    const equals = line.indexOf("=");
    const name = line.slice(0, equals).trim();
    if (equals < 1 || !ENV_NAME.test(name)) wrong.push(line);
    else env[name] = line.slice(equals + 1).trim();
  }
  return { env, wrong };
}

/** `commands.json` with one command added, or changed when one has its id. Entries this version can't read stay. */
export function withCommand(text: string, command: WorkspaceCommand): string {
  const parsed: unknown = text.trim() ? JSON.parse(text) : [];
  if (!Array.isArray(parsed)) throw new Error(".outpost/commands.json must hold a list");
  const at = parsed.findIndex((entry) => isRecord(entry) && entry.id === command.id);
  const list = at < 0 ? [...parsed, command] : parsed.map((entry, index) => index === at ? command : entry);
  return JSON.stringify(list, null, 2) + "\n";
}
