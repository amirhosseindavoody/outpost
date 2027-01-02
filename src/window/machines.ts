// The machines that folders are opened on. A machine is named as a target
// names it: "" for this computer, `user@host` or a name of the SSH settings,
// `wsl:<distribution>` or `container:<id>`.
import { t } from "../i18n";
import { normalizeTargetString, type NamedWorkspace } from "../session";

/** The folders of earlier that the window remembers. */
const RECENT_LIMIT = 30;

/** The machine and the path of a target. */
export function splitTarget(target: string): { machine: string; path: string } {
  const named = /^((?:container|wsl):[^:/~]+):(.*)$/s.exec(target);
  if (named) return { machine: named[1]!, path: named[2]! };
  // `dev@[::1]:/srv`, and not a drive such as `C:\work`.
  const host = /^([^/\\\s]*\[[^\]]*\]|[^/\\\s:]{2,}):(.*)$/s.exec(target);
  return host ? { machine: host[1]!, path: host[2]! } : { machine: "", path: target };
}

export const machineOf = (target: string): string => splitTarget(target).machine;

export const targetOn = (machine: string, path: string): string => (machine ? `${machine}:${path}` : path);

/** What the window calls a machine. */
export function machineLabel(machine: string): string {
  if (!machine) return t("machines.here");
  if (machine.startsWith("wsl:")) return `${machine.slice("wsl:".length)} (WSL)`;
  return machine.replace(/^container:/, "container ");
}

/** Whether `text` can be the name of a host for SSH. */
export const isHostName = (text: string): boolean => /^(?:[^\s@/\\:-][^\s@/\\:]*@)?(?:\[[0-9a-fA-F:.]+\]|[^\s@/\\:[\]-][^\s@/\\:[\]]*)$/.test(text);

/** Every machine once: this computer, then those that were added, then those of the saved workspaces. */
export function machinesOf(added: readonly string[], saved: readonly NamedWorkspace[]): string[] {
  return [...new Set(["", ...added, ...saved.map((item) => machineOf(item.target))])];
}

/** The saved workspaces as the list shows them: under their machines. */
export function groupByMachine(added: readonly string[], saved: readonly NamedWorkspace[]): Array<{ machine: string; items: NamedWorkspace[] }> {
  return machinesOf(added, saved).map((machine) => ({ machine, items: saved.filter((item) => machineOf(item.target) === machine) }));
}

function read(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
  } catch {
    return {};
  }
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim() !== ""))] : []);

/** The machines that state.json keeps, also those without a saved workspace. */
export const extractMachines = (json: string): string[] => strings(read(json).machines);

export function updateMachinesDoc(json: string, machines: readonly string[]): string {
  const document = read(json);
  if (machines.length) document.machines = machines;
  else delete document.machines;
  return JSON.stringify(document);
}

/** The folders that were opened, the newest first, as targets. */
export const extractRecentFolders = (json: string): string[] => strings(read(json).recentFolders);

export function rememberFolderDoc(json: string, target: string): string {
  const document = read(json);
  const key = normalizeTargetString(target);
  const before = strings(document.recentFolders).filter((item) => normalizeTargetString(item) !== key);
  document.recentFolders = [target, ...before].slice(0, RECENT_LIMIT);
  return JSON.stringify(document);
}
