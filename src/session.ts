export type Sidebar = "explorer" | "git" | "agents";

export type PersistedWorkspaceState = {
  tabs: string[];
  activeFile: string | null;
  folder: string;
  sidebar?: Sidebar;
};

export type DaemonStatusPayload = {
  running: boolean;
  host: string | null;
  pid: number | null;
  version: string | null;
  protocolVersion: number | null;
  uptimeSecs: number | null;
  activeSessions: number | null;
  configPath: string | null;
};

export type ConnectionState = "connecting" | "connected" | "reconnecting" | "stopped" | "upgrade";

export function reconnectDelayMs(attempt: number): number {
  return Math.min(15000, 500 * Math.pow(2, Math.max(0, attempt)));
}

export function isDisconnectError(failure: unknown): boolean {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.startsWith("Disconnected from outpostd:")
    || message.includes("outpostd closed the connection");
}

export function workspaceStateKey(root: string, host: string | null): string {
  return `${host ?? "local"}:${root}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractWorkspaceState(json: string, key: string): PersistedWorkspaceState | null {
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    if (!isRecord(parsed) || !isRecord(parsed.workspaces)) return null;
    const raw = parsed.workspaces[key];
    if (!isRecord(raw)) return null;
    const tabs = Array.isArray(raw.tabs)
      ? raw.tabs.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
    const activeFile = typeof raw.activeFile === "string" && raw.activeFile.length > 0
      ? raw.activeFile
      : null;
    const folder = typeof raw.folder === "string" ? raw.folder : "";
    const sidebar = raw.sidebar === "git" || raw.sidebar === "explorer" || raw.sidebar === "agents"
      ? raw.sidebar : undefined;
    return { tabs, activeFile, folder, sidebar };
  } catch {
    return null;
  }
}

export function updateWorkspaceStateDoc(
  baseJson: string,
  key: string,
  state: PersistedWorkspaceState,
): string {
  let doc: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(baseJson || "{}");
    if (isRecord(parsed)) doc = { ...parsed };
  } catch {
    doc = {};
  }
  const workspaces = isRecord(doc.workspaces) ? { ...doc.workspaces } : {};
  workspaces[key] = state;
  doc.workspaces = workspaces;
  return JSON.stringify(doc);
}

export function formatServerStatus(status: DaemonStatusPayload): string {
  const target = status.host ? `SSH (${status.host})` : "Local";
  if (!status.running) {
    return `${target} daemon is stopped`;
  }
  const parts = [
    `${target} daemon running`,
    status.pid !== null ? `PID ${status.pid}` : null,
    status.version ? `v${status.version}` : null,
    status.protocolVersion !== null ? `protocol v${status.protocolVersion}` : null,
    status.uptimeSecs !== null ? `uptime ${status.uptimeSecs}s` : null,
    status.activeSessions !== null ? `${status.activeSessions} session${status.activeSessions === 1 ? "" : "s"}` : null,
    status.configPath ? `config ${status.configPath}` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.join(" · ");
}
