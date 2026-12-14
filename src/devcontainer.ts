export const DEVCONTAINER_LOG_TITLE = "Dev Container Log";

export type DevcontainerWorkspaceKind = "none" | "local" | "ssh" | "container";

export type DevcontainerCommandAction = "reopen" | "rebuild" | "stop" | "local" | "log";

export type DevcontainerLifecycle = "up" | "rebuild" | "down";

export type DevcontainerCommandSpec = {
  id: string;
  label: string;
  action: DevcontainerCommandAction;
};

export type DevcontainerDetection = {
  found: boolean;
  name: string;
  configPath: string;
};

export type DevcontainerStatus = {
  state: string;
  id: string;
  image: string;
  ports: string;
};

export type DevcontainerPoll = {
  lines: string[];
  done: boolean;
  error: string | null;
  containerId: string;
  workspaceFolder: string;
};

export type DevcontainerLog = {
  lines: string[];
  done: boolean;
  error: string | null;
  containerId: string;
  workspaceFolder: string;
};

export type DevcontainerLink = {
  hostRoot: string;
  name: string;
};

const COMMANDS: Record<DevcontainerCommandAction, DevcontainerCommandSpec> = {
  reopen: {
    id: "devcontainer-reopen",
    label: "Dev Container: Reopen in Container",
    action: "reopen",
  },
  rebuild: {
    id: "devcontainer-rebuild",
    label: "Dev Container: Rebuild",
    action: "rebuild",
  },
  stop: {
    id: "devcontainer-stop",
    label: "Dev Container: Stop",
    action: "stop",
  },
  local: {
    id: "devcontainer-reopen-locally",
    label: "Dev Container: Reopen Locally",
    action: "local",
  },
  log: {
    id: "devcontainer-show-log",
    label: "Dev Container: Show Log",
    action: "log",
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(raw: string, message: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(message);
  }
  if (!isRecord(parsed)) throw new Error(message);
  return parsed;
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== "string") throw new Error(message);
  return value;
}

/** Local, SSH, or container, based on the workspace host label. */
export function devcontainerWorkspaceKind(
  host: string | null | undefined,
  open: boolean,
): DevcontainerWorkspaceKind {
  if (!open) return "none";
  if (!host) return "local";
  if (host.startsWith("container ")) return "container";
  return "ssh";
}

/** Container id from a `container <id>` host label. */
export function containerIdFromHost(host: string | null | undefined): string {
  if (!host?.startsWith("container ")) return "";
  return host.slice("container ".length).trim();
}

/** Palette commands that apply to this workspace. */
export function devcontainerCommandSpecs(
  kind: DevcontainerWorkspaceKind,
  configFound: boolean,
): DevcontainerCommandSpec[] {
  if (kind === "local" && configFound) {
    return [COMMANDS.reopen, COMMANDS.rebuild, COMMANDS.stop, COMMANDS.log];
  }
  if (kind === "container") {
    return [COMMANDS.rebuild, COMMANDS.stop, COMMANDS.local, COMMANDS.log];
  }
  return [];
}

/** Lifecycle verb for a palette command that starts a job. */
export function devcontainerLifecycle(action: DevcontainerCommandAction): DevcontainerLifecycle | null {
  if (action === "reopen") return "up";
  if (action === "rebuild") return "rebuild";
  if (action === "stop") return "down";
  return null;
}

/** Reopen in Container, and Rebuild while already inside a container, open the container workspace. */
export function devcontainerOpensContainer(
  action: DevcontainerLifecycle,
  kind: DevcontainerWorkspaceKind,
): boolean {
  return action === "up" || (action === "rebuild" && kind === "container");
}

/** Host directory a lifecycle command should pass to Docker. */
export function devcontainerOperationRoot(
  kind: DevcontainerWorkspaceKind,
  workspaceRoot: string,
  savedHostRoot: string | null,
): string {
  if (kind === "local") {
    const root = workspaceRoot.trim();
    if (!root) throw new Error("Open a local workspace before managing its dev container");
    return root;
  }
  if (kind === "container") {
    const root = savedHostRoot?.trim() ?? "";
    if (!root) throw new Error("No local folder is saved for this container workspace");
    return root;
  }
  throw new Error("Dev containers can only be managed for a local workspace");
}

/** `container:<id>:<workspaceFolder>` target opened by the project switcher. */
export function containerWorkspaceTarget(containerId: string, workspaceFolder: string): string {
  const id = containerId.trim();
  const folder = workspaceFolder.trim();
  if (!id || id.includes(":") || /\s/.test(id)) throw new Error("Dev container id is missing");
  if (!folder) throw new Error("Dev container workspace folder is missing");
  return `container:${id}:${folder}`;
}

/** Local folder target for Reopen Locally. */
export function localWorkspaceTarget(hostRoot: string): string {
  const root = hostRoot.trim();
  if (!root || root.startsWith("container:")) {
    throw new Error("No local folder is saved for this container workspace");
  }
  return root;
}

export function devcontainerStatusLabel(input: {
  kind: DevcontainerWorkspaceKind;
  configFound: boolean;
  containerName: string;
}): { label: string; action: "reopen" | "none" } | null {
  if (input.kind === "container") {
    const name = input.containerName.trim() || "container";
    return { label: `Container: ${name}`, action: "none" };
  }
  if (input.kind === "local" && input.configFound) {
    return { label: "Dev Container", action: "reopen" };
  }
  return null;
}

export function emptyDevcontainerLog(): DevcontainerLog {
  return { lines: [], done: false, error: null, containerId: "", workspaceFolder: "" };
}

/** Line offset to pass on the next poll. */
export function devcontainerLogOffset(log: DevcontainerLog): number {
  return log.lines.length;
}

/** Append polled lines and keep the latest job result. */
export function mergeDevcontainerLog(current: DevcontainerLog, poll: DevcontainerPoll): DevcontainerLog {
  return {
    lines: poll.lines.length === 0 ? current.lines : [...current.lines, ...poll.lines],
    done: poll.done,
    error: poll.error,
    containerId: poll.containerId || current.containerId,
    workspaceFolder: poll.workspaceFolder || current.workspaceFolder,
  };
}

/** Read-only log text, with the failure message included once. */
export function devcontainerLogDocument(log: Pick<DevcontainerLog, "lines" | "error">): string {
  const text = log.lines.join("\n");
  const message = log.error?.trim() ?? "";
  if (!message || log.lines.includes(message)) return text;
  return text ? `${text}\n${message}` : message;
}

export function parseDevcontainerDetection(raw: string): DevcontainerDetection {
  const message = "Invalid dev container detection";
  const value = parseObject(raw, message);
  if (typeof value.found !== "boolean") throw new Error(message);
  return {
    found: value.found,
    name: requiredString(value.name, message),
    configPath: requiredString(value.configPath, message),
  };
}

export function parseDevcontainerStatus(raw: string): DevcontainerStatus {
  const message = "Invalid dev container status";
  const value = parseObject(raw, message);
  return {
    state: requiredString(value.state, message),
    id: requiredString(value.id, message),
    image: requiredString(value.image, message),
    ports: requiredString(value.ports, message),
  };
}

export function parseDevcontainerJob(raw: string): { jobId: string } {
  const message = "Invalid dev container job";
  const value = parseObject(raw, message);
  const jobId = requiredString(value.jobId, message).trim();
  if (!jobId) throw new Error(message);
  return { jobId };
}

export function parseDevcontainerPoll(raw: string): DevcontainerPoll {
  const message = "Invalid dev container log";
  const value = parseObject(raw, message);
  if (!Array.isArray(value.lines) || value.lines.some((line) => typeof line !== "string")) {
    throw new Error(message);
  }
  if (typeof value.done !== "boolean") throw new Error(message);
  if (value.error != null && typeof value.error !== "string") throw new Error(message);
  const containerId = value.containerId == null ? "" : requiredString(value.containerId, message);
  const workspaceFolder = value.workspaceFolder == null ? "" : requiredString(value.workspaceFolder, message);
  const error = typeof value.error === "string" && value.error.trim() ? value.error : null;
  return {
    lines: value.lines as string[],
    done: value.done,
    error,
    containerId,
    workspaceFolder,
  };
}

export function readDevcontainerLink(json: string, containerId: string): DevcontainerLink | null {
  const id = containerId.trim();
  if (!id) return null;
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    if (!isRecord(parsed) || !isRecord(parsed.devcontainerLinks)) return null;
    const link = parsed.devcontainerLinks[id];
    if (!isRecord(link) || typeof link.hostRoot !== "string") return null;
    const hostRoot = link.hostRoot.trim();
    if (!hostRoot || hostRoot.startsWith("container:")) return null;
    const name = typeof link.name === "string" ? link.name.trim() : "";
    return { hostRoot, name };
  } catch {
    return null;
  }
}

/** Remember the host folder and display name for a container id. Other client state is kept. */
export function writeDevcontainerLink(
  json: string,
  containerId: string,
  hostRoot: string,
  name: string,
): string {
  const id = containerId.trim();
  const root = hostRoot.trim();
  let doc: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    if (isRecord(parsed)) doc = { ...parsed };
  } catch {
    doc = {};
  }
  const links = isRecord(doc.devcontainerLinks) ? { ...doc.devcontainerLinks } : {};
  if (!id || !root || root.startsWith("container:")) {
    if (id) delete links[id];
  } else {
    links[id] = { hostRoot: root, name: name.trim() };
  }
  doc.devcontainerLinks = links;
  return JSON.stringify(doc);
}
