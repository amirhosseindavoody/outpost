export interface ClientCommandOpen {
  type: "open";
  path: string;
  line: number | null;
  column: number | null;
  wait: boolean;
}

export interface ClientCommandRunAction {
  type: "run_action";
  action: string;
}

export interface ClientCommandShowBuffer {
  type: "show_buffer";
  title: string;
  text: string;
}

export type ClientCommand = ClientCommandOpen | ClientCommandRunAction | ClientCommandShowBuffer;

export interface QueuedClientCommand {
  id: number;
  command: ClientCommand;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalLine(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  throw new Error("Invalid client commands");
}

function parseCommand(value: unknown): ClientCommand {
  if (!isRecord(value) || typeof value.type !== "string") throw new Error("Invalid client commands");
  if (value.type === "open") {
    if (typeof value.path !== "string" || value.path.length === 0) throw new Error("Invalid client commands");
    if (value.wait != null && typeof value.wait !== "boolean") throw new Error("Invalid client commands");
    return {
      type: "open",
      path: value.path,
      line: optionalLine(value.line),
      column: optionalLine(value.column),
      wait: value.wait === true,
    };
  }
  if (value.type === "run_action") {
    if (typeof value.action !== "string" || value.action.length === 0) throw new Error("Invalid client commands");
    return { type: "run_action", action: value.action };
  }
  if (value.type === "show_buffer") {
    if (typeof value.title !== "string" || typeof value.text !== "string") throw new Error("Invalid client commands");
    return { type: "show_buffer", title: value.title, text: value.text };
  }
  throw new Error("Invalid client commands");
}

export function parseClientCommands(raw: string): QueuedClientCommand[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid client commands");
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.commands)) throw new Error("Invalid client commands");
  if (parsed.type != null && parsed.type !== "client_commands") throw new Error("Invalid client commands");
  return parsed.commands.map((item) => {
    if (!isRecord(item) || typeof item.id !== "number" || !Number.isInteger(item.id) || item.id < 0) {
      throw new Error("Invalid client commands");
    }
    return { id: item.id, command: parseCommand(item.command) };
  });
}
