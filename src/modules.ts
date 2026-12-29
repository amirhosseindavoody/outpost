// The parts of outpost that can be turned off, as `modules` in client.json:
// `{"modules": {"agents": false}}`. All are on unless turned off.

export const MODULES = ["git", "terminal", "agents", "ssh", "lsp", "packages"] as const;
export type ModuleName = (typeof MODULES)[number];
export type Modules = Record<ModuleName, boolean>;

/** Those whose work the daemon does: turning one off stops it on the host too. */
export const DAEMON_MODULES: readonly ModuleName[] = ["lsp", "packages"];

export function modulesFrom(client: Record<string, unknown>): Modules {
  const chosen = (client.modules ?? {}) as Record<string, unknown>;
  return Object.fromEntries(MODULES.map((name) => [name, chosen[name] !== false])) as Modules;
}

const GROUPS: Record<string, ModuleName> = {
  Git: "git",
  Terminal: "terminal",
  Run: "terminal",
  Agents: "agents",
  LSP: "lsp",
  Packages: "packages",
};

/** Whether the commands of a group show and run. */
export function groupOn(group: string, modules: Modules): boolean {
  const module = GROUPS[group];
  return !module || modules[module];
}
