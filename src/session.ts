import { MAX_GROUPS } from "./terminal/groups";
import type { PersistedEditorLayout, PersistedEditorNode } from "./dockLayout";
import { sanitizeEditorViews, type EditorViewState } from "./editorView";
import { sanitizeDiffTabs, type PersistedDiffTab } from "./gitReview";
import { normalizeExplorerView, sanitizeExplorerView, type ExplorerViewOptions } from "./explorerOps";
import {
  GRAPH_DEFAULT,
  GRAPH_MAX,
  GRAPH_MIN,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  readStoredSize,
} from "./panelSize";
import { sanitizeTerminalScrollback, type SavedTerminalScrollback } from "./terminalScroll";
import { sanitizeEditorExtras, type PersistedEditorExtras } from "./editorExtras";
import { sanitizeActiveTour, type ActiveTour } from "./tours/files";

export type Sidebar = "explorer" | "git" | "agents" | "search" | "tours" | "workspaces";

export type NamedWorkspace = { name: string; target: string };

export type TerminalAxis = "row" | "column";

export type TerminalLayout = {
  panes: string[][];
  active: (string | null)[];
  axis?: TerminalAxis;
};

export type EditorSearchOptions = {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
};

export const RECENT_FILE_LIMIT = 10;

/** Paths worth showing on the start dashboard. Skips virtual buffers and untitled drafts. */
export function isTrackableRecentPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.startsWith("outpost: ")) return false;
  return !/^untitled:[A-Za-z0-9_-]{1,64}$/.test(trimmed);
}

/** Newest-first list, capped at `RECENT_FILE_LIMIT`. Returns `recent` when nothing changes. */
export function pushRecentFile(recent: readonly string[], path: string): string[] {
  if (!isTrackableRecentPath(path)) return recent as string[];
  const trimmed = path.trim();
  const next = [trimmed, ...recent.filter((item) => item !== trimmed)].slice(0, RECENT_FILE_LIMIT);
  if (next.length === recent.length && next.every((item, index) => item === recent[index])) return recent as string[];
  return next;
}

/** Drops invalid entries and keeps the first occurrence of each path. */
export function sanitizeRecentFiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const files: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !isTrackableRecentPath(item)) continue;
    const path = item.trim();
    if (files.includes(path)) continue;
    files.push(path);
    if (files.length >= RECENT_FILE_LIMIT) break;
  }
  return files;
}

/** Seeds an MRU list from open tabs, with the active file first. */
export function recentFilesFromTabs(tabs: readonly string[], activeFile: string | null): string[] {
  const paths = sanitizeRecentFiles(tabs);
  if (!activeFile || !isTrackableRecentPath(activeFile)) return paths;
  return pushRecentFile(paths, activeFile);
}

export type PersistedWorkspaceState = {
  tabs: string[];
  activeFile: string | null;
  folder: string;
  /** Explorer folders open in the tree, outermost first. */
  expandedFolders?: string[];
  sidebar?: Sidebar;
  recentFiles?: string[];
  terminals?: TerminalLayout;
  editorLayout?: PersistedEditorLayout;
  pinnedTabs?: string[];
  editorSearch?: EditorSearchOptions;
  diffTabs?: PersistedDiffTab[];
  activeDiffId?: string | null;
  editorViews?: Record<string, EditorViewState>;
  terminalScrollback?: SavedTerminalScrollback[];
  explorer?: ExplorerViewOptions;
  sidebarWidth?: number;
  terminalHeight?: number;
  graphHeight?: number;
  graphCollapsed?: boolean;
  editorExtras?: PersistedEditorExtras;
  tour?: ActiveTour;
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

export function workspaceTargetString(root: string, host: string | null): string {
  if (host?.startsWith("container ")) {
    return `container:${host.slice("container ".length)}:${root}`;
  }
  return host ? `${host}:${root}` : root;
}

export function normalizeTargetString(target: string): string {
  const trimmed = target.trim();
  if (trimmed.length <= 1 || trimmed.endsWith(":/")) return trimmed;
  return trimmed.replace(/\/+$/, "") || "/";
}

export function formatWorkspaceTarget(target: string): string {
  if (target.startsWith("container:")) {
    const rest = target.slice("container:".length);
    const split = rest.indexOf(":");
    if (split > 0) return `container ${rest.slice(0, split)} · ${rest.slice(split + 1)}`;
  }
  const wsl = /^wsl:([^:/~]+):(.+)$/.exec(target);
  if (wsl) return `${wsl[1]} (WSL) · ${wsl[2]}`;
  const match = /^([^/\s]+):(.+)$/.exec(target);
  if (match && !/^[A-Za-z]$/.test(match[1])) {
    return `${match[1]} · ${match[2]}`;
  }
  return target;
}

/** The host of a target in a word or two, or "" for a folder of this computer. */
export function workspaceHostLabel(target: string): string {
  const label = formatWorkspaceTarget(target);
  return label === target ? "" : label.slice(0, label.indexOf(" · ")).replace(/^[^@\s]+@/, "");
}

export function extractWorkspaceRail(
  json: string,
  opened?: { root: string; host: string | null },
): NamedWorkspace[] {
  const rail: NamedWorkspace[] = [];
  const seen = new Set<string>();
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    if (isRecord(parsed) && Array.isArray(parsed.workspaceRail)) {
      for (const item of parsed.workspaceRail) {
        if (!isRecord(item)) continue;
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const target = typeof item.target === "string" ? item.target.trim() : "";
        const key = normalizeTargetString(target);
        if (!name || !target || seen.has(key)) continue;
        seen.add(key);
        rail.push({ name, target });
      }
    }
  } catch {
    // Ignore invalid JSON and start from empty rail.
  }
  if (opened) {
    const canonical = workspaceTargetString(opened.root, opened.host);
    const key = normalizeTargetString(canonical);
    if (!seen.has(key)) {
      rail.push({
        name: opened.root.split("/").filter(Boolean).pop() || canonical,
        target: canonical,
      });
    }
  }
  return rail;
}

export function updateWorkspaceRailDoc(baseJson: string, rail: NamedWorkspace[]): string {
  let doc: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(baseJson || "{}");
    if (isRecord(parsed)) doc = { ...parsed };
  } catch {
    doc = {};
  }
  doc.workspaceRail = rail;
  return JSON.stringify(doc);
}

/** Which agent sessions the list shows: the open workspace's, or those of every workspace on every machine. */
export type AgentListScope = "workspace" | "all";

/** The saved agent list scope. It applies to every workspace, so it is not in a workspace's state. */
export function extractAgentScope(json: string): AgentListScope {
  try {
    const parsed: unknown = JSON.parse(json || "{}");
    return isRecord(parsed) && parsed.agentScope === "workspace" ? "workspace" : "all";
  } catch {
    return "all";
  }
}

export function updateAgentScopeDoc(baseJson: string, scope: AgentListScope): string {
  let doc: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(baseJson || "{}");
    if (isRecord(parsed)) doc = { ...parsed };
  } catch {
    doc = {};
  }
  if (scope === "workspace") doc.agentScope = "workspace";
  else delete doc.agentScope;
  return JSON.stringify(doc);
}

function extractEditorSearchOptions(value: unknown): EditorSearchOptions | undefined {
  if (!isRecord(value)) return undefined;
  return {
    caseSensitive: value.caseSensitive === true,
    wholeWord: value.wholeWord === true,
    regex: value.regex === true,
  };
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
    const expandedFolders = Array.isArray(raw.expandedFolders)
      ? Array.from(new Set(raw.expandedFolders.filter((item): item is string =>
        typeof item === "string" && item.length > 0 && !item.startsWith("/") && !item.split("/").includes("..")))).slice(0, 500)
      : [];
    const sidebar = raw.sidebar === "git" || raw.sidebar === "explorer" || raw.sidebar === "agents" || raw.sidebar === "search" || raw.sidebar === "tours" || raw.sidebar === "workspaces"
      ? raw.sidebar : undefined;
    const pinnedTabs = Array.isArray(raw.pinnedTabs)
      ? Array.from(new Set(raw.pinnedTabs.filter((item): item is string => typeof item === "string" && item.length > 0)))
      : undefined;
    const editorSearch = extractEditorSearchOptions(raw.editorSearch);
    const diffTabs = sanitizeDiffTabs(raw.diffTabs);
    const editorViews = sanitizeEditorViews(raw.editorViews);
    const terminalScrollback = sanitizeTerminalScrollback(raw.terminalScrollback);
    const explorer = raw.explorer === undefined
      ? undefined
      : normalizeExplorerView(sanitizeExplorerView(raw.explorer));
    const sidebarWidth = readStoredSize(raw.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT);
    const terminalHeight = readStoredSize(raw.terminalHeight, TERMINAL_MIN, TERMINAL_MAX, TERMINAL_DEFAULT);
    const graphHeight = readStoredSize(raw.graphHeight, GRAPH_MIN, GRAPH_MAX, GRAPH_DEFAULT);
    const graphCollapsed = raw.graphCollapsed === true ? true : undefined;
    const editorExtras = sanitizeEditorExtras(raw.editorExtras);
    const tour = sanitizeActiveTour(raw.tour);
    const recentFiles = sanitizeRecentFiles(raw.recentFiles);
    const activeDiffId = typeof raw.activeDiffId === "string" && diffTabs?.some((tab) => tab.id === raw.activeDiffId)
      ? raw.activeDiffId
      : null;
    return {
      tabs,
      activeFile,
      folder,
      sidebar,
      terminals: terminalLayout(raw.terminals),
      editorLayout: editorLayout(raw.editorLayout),
      pinnedTabs,
      editorSearch,
      diffTabs,
      activeDiffId,
      editorViews,
      terminalScrollback: terminalScrollback.length ? terminalScrollback : undefined,
      ...(explorer ? { explorer } : {}),
      ...(sidebarWidth !== undefined ? { sidebarWidth } : {}),
      ...(terminalHeight !== undefined ? { terminalHeight } : {}),
      ...(graphHeight !== undefined ? { graphHeight } : {}),
      ...(graphCollapsed ? { graphCollapsed } : {}),
      ...(editorExtras ? { editorExtras } : {}),
      ...(tour ? { tour } : {}),
      ...(recentFiles.length ? { recentFiles } : {}),
      ...(expandedFolders.length ? { expandedFolders } : {}),
    };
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
  const previous = isRecord(workspaces[key]) ? workspaces[key] : {};
  const next: Record<string, unknown> = {
    ...previous,
    tabs: state.tabs,
    activeFile: state.activeFile,
    folder: state.folder,
    sidebar: state.sidebar,
  };
  if (state.terminals) next.terminals = state.terminals;
  if (state.editorLayout) next.editorLayout = state.editorLayout;
  else delete next.editorLayout;
  if (state.pinnedTabs && state.pinnedTabs.length) next.pinnedTabs = state.pinnedTabs;
  else delete next.pinnedTabs;
  if (state.editorSearch) next.editorSearch = state.editorSearch;
  else delete next.editorSearch;
  if (state.diffTabs && state.diffTabs.length) next.diffTabs = state.diffTabs;
  else delete next.diffTabs;
  if (state.activeDiffId) next.activeDiffId = state.activeDiffId;
  else delete next.activeDiffId;
  if (state.editorViews) next.editorViews = state.editorViews;
  else delete next.editorViews;
  if (state.terminalScrollback?.length) next.terminalScrollback = state.terminalScrollback;
  else delete next.terminalScrollback;
  if (state.explorer) next.explorer = state.explorer;
  else delete next.explorer;
  if (state.sidebarWidth !== undefined) next.sidebarWidth = state.sidebarWidth;
  else delete next.sidebarWidth;
  if (state.terminalHeight !== undefined) next.terminalHeight = state.terminalHeight;
  else delete next.terminalHeight;
  if (state.graphHeight !== undefined) next.graphHeight = state.graphHeight;
  else delete next.graphHeight;
  if (state.graphCollapsed) next.graphCollapsed = true;
  else delete next.graphCollapsed;
  if (state.editorExtras) next.editorExtras = state.editorExtras;
  else delete next.editorExtras;
  const tour = sanitizeActiveTour(state.tour);
  if (tour) next.tour = tour;
  else delete next.tour;
  const recentFiles = sanitizeRecentFiles(state.recentFiles);
  if (recentFiles.length) next.recentFiles = recentFiles;
  else delete next.recentFiles;
  if (state.expandedFolders?.length) next.expandedFolders = state.expandedFolders;
  else delete next.expandedFolders;
  workspaces[key] = next;
  doc.workspaces = workspaces;
  return JSON.stringify(doc);
}

function sanitizeEditorNode(value: unknown, seen: Set<string>): PersistedEditorNode | null {
  if (!isRecord(value)) return null;
  if (value.type === "tabs") {
    if (!Array.isArray(value.panels)) return null;
    const panels: string[] = [];
    for (const item of value.panels) {
      if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        panels.push(item);
      }
    }
    if (!panels.length) return null;
    const rawIdx = typeof value.activeIndex === "number" && Number.isInteger(value.activeIndex) ? value.activeIndex : 0;
    const activeIndex = Math.max(0, Math.min(rawIdx, panels.length - 1));
    return activeIndex > 0 ? { type: "tabs", panels, activeIndex } : { type: "tabs", panels };
  }
  if (value.type === "split" && Array.isArray(value.children)) {
    const axis = value.axis === "vertical" ? "vertical" : value.axis === "horizontal" ? "horizontal" : null;
    if (!axis) return null;
    const children: PersistedEditorNode[] = [];
    const rawSizes = Array.isArray(value.sizes) ? value.sizes : null;
    const sizes: Array<number | null> = [];
    for (let i = 0; i < value.children.length; i++) {
      const child = sanitizeEditorNode(value.children[i], seen);
      if (child) {
        children.push(child);
        if (rawSizes && i < rawSizes.length) {
          const s = rawSizes[i];
          sizes.push(typeof s === "number" && Number.isFinite(s) && s > 0 ? s : null);
        }
      }
    }
    if (!children.length) return null;
    if (children.length === 1) return children[0];
    const out: PersistedEditorNode = { type: "split", axis, children };
    if (sizes.length === children.length) out.sizes = sizes;
    return out;
  }
  return null;
}

function editorLayout(value: unknown): PersistedEditorLayout | undefined {
  if (!isRecord(value)) return undefined;
  const center = sanitizeEditorNode(value.center, new Set());
  return center ? { center } : undefined;
}

function terminalLayout(value: unknown): TerminalLayout | undefined {
  if (!isRecord(value) || !Array.isArray(value.panes)) return;
  const seen = new Set<string>();
  const panes: string[][] = [];
  for (const pane of value.panes) {
    if (panes.length >= MAX_GROUPS || !Array.isArray(pane)) return;
    const ids: string[] = [];
    for (const id of pane) {
      if (typeof id !== "string" || !id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    }
    panes.push(ids);
  }
  if (!panes.length) return;
  const rawActive = Array.isArray(value.active) ? value.active : [];
  const active = panes.map((ids, index) => {
    const id = rawActive[index];
    return typeof id === "string" && ids.includes(id) ? id : ids[0] ?? null;
  });
  const axis = value.axis === "column" ? "column" : value.axis === "row" ? "row" : undefined;
  return axis ? { panes, active, axis } : { panes, active };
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
