import { sanitizeRulers } from "./editorView";
import { modulesFrom, type Modules } from "./modules";
import { parseAnimationStyle, parsePaneStyle, type AnimationStyle, type PaneStyle } from "./ui/tokens";
import { parseOpenerOverrides, type OpenerOverrides } from "./blocks/openers";

export type ConfigPayload = {
  path: string | null;
  json: string;
};

export type KeybindingContext = "global" | "editor" | "terminal";

export type KeybindingRule = {
  key: string;
  action: string | null;
  context?: KeybindingContext;
};

export type LspServerConfig = {
  name: string;
  command: string;
  args: string[];
  languages: string[];
  features: string[];
  /** How long a request waits for this server, in milliseconds. */
  timeout_ms?: number;
};

export type LspServerEntry = Pick<LspServerConfig, "name"> &
  Partial<Omit<LspServerConfig, "name">> & {
    enabled?: boolean;
    path?: string;
    preferPath?: boolean;
    /** The server's commands that may run when a file is saved. */
    commandsOnSave?: string[];
  };

export type BuiltInLspName = "tombi" | "ruff" | "ty";

export type LspUiEntry = {
  name: BuiltInLspName;
  label: string;
  enabled: boolean;
  command: string;
  argsText: string;
  languages: string[];
  features: string[];
  /** Kept from the daemon config; the form has no field for it. */
  timeoutMs?: number;
  path?: string;
  preferPath?: boolean;
  commandsOnSave?: string[];
  hasEnabledSetting?: boolean;
};

export type EffectiveSettings = {
  editorFontSize: number;
  terminalFontSize: number;
  /** `terminal.theme`: light or dark colors of the terminal's own, the window's unless set. */
  terminalTheme: "light" | "dark" | undefined;
  wordWrap: boolean;
  formatOnSave: boolean;
  autoSave: boolean;
  trimTrailingWhitespace: boolean;
  insertFinalNewline: boolean;
  showWhitespaces: boolean;
  /** `editor.vim`: Vim's keys in the editor. */
  vim: boolean;
  /** `editor.inlayHints`: types and parameter names from the language server, on unless turned off. */
  inlayHints: boolean;
  /** `updates.check`: whether to look for new releases, on unless turned off. */
  checkUpdates: boolean;
  /** `notifications.agents`: desktop notifications when an agent asks for permission, on unless turned off. */
  agentNotifications: boolean;
  /** `editor.colorSwatches`: a square before each color in the text, on unless turned off. */
  colorSwatches: boolean;
  indentGuides: boolean;
  rulers: number[];
  hiddenPatterns: string[];
  keybindings: KeybindingRule[];
  uiZoom: number;
  contentZoom: number;
  /** Settings > Interface > Animation: `appearance.animation` in client.json. */
  animation: AnimationStyle;
  /** `appearance.smoothScrolling`: the notches of the mouse wheel run together in one glide, off unless turned on. */
  smoothScrolling: boolean;
  /** Settings > Interface > Panes: `appearance.panes` in client.json. */
  panes: PaneStyle;
  /** `openers`: the opener to use by file pattern, the client's over the workspace's. */
  openers: OpenerOverrides;
  /** `roles`: the block kind that fills a role (such as `explorer`), the client's over the workspace's. */
  roles: Record<string, string>;
  fileAssociations: Record<string, string>;
  /** `editor.codeActionsOnSave`: kinds such as `source.organizeImports` to run on a save by hand. */
  codeActionsOnSave: string[];
  /** `modules`: the parts of outpost that are on. */
  modules: Modules;
  /** `editor.formatters`: a program, `server` or `off` by extension, the workspace's over the client's. */
  formatters: Record<string, string>;
  /** `git.commitWith`: commits hold what is staged, or the files ticked in Source Control. */
  commitWith: "staged" | "ticked";
  /** `search.view` and `search.results`: where the search shows, and its results as files or under their folders. */
  searchView: "sidebar" | "dialog";
  searchResults: "list" | "tree";
};

/** The workspace's own settings, in the workspace. */
export const WORKSPACE_SETTINGS_FILE = ".outpost/settings.json";

export const DEFAULT_FONT_SIZE = 13;
export const DEFAULT_ZOOM = 100;
export const MIN_ZOOM = 80;
export const MAX_ZOOM = 200;
export const DEFAULT_HIDDEN_PATTERNS = [".git"];

export const DEFAULT_LSP_SERVERS: Record<BuiltInLspName, LspServerConfig> = {
  tombi: {
    name: "tombi",
    command: "tombi",
    args: ["lsp"],
    languages: ["toml"],
    features: [
      "diagnostics",
      "hover",
      "completion",
      "signature_help",
      "definition",
      "references",
      "implementation",
      "document_symbols",
      "workspace_symbols",
      "rename",
      "code_actions",
      "formatting",
    ],
  },
  ruff: {
    name: "ruff",
    command: "ruff",
    args: ["server"],
    languages: ["python"],
    features: ["diagnostics", "code_actions", "formatting"],
  },
  ty: {
    name: "ty",
    command: "ty",
    args: ["server"],
    languages: ["python"],
    features: [
      "diagnostics",
      "hover",
      "completion",
      "signature_help",
      "definition",
      "references",
      "implementation",
      "document_symbols",
      "workspace_symbols",
      "rename",
      "code_actions",
    ],
  },
};

export const BUILT_IN_LSP_ORDER: Array<{ name: BuiltInLspName; label: string }> = [
  { name: "tombi", label: "Tombi (TOML)" },
  { name: "ruff", label: "Ruff (Python)" },
  { name: "ty", label: "ty (Python)" },
];

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonObject(json: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(json || "{}");
  if (!isPlainObject(parsed)) {
    throw new Error("Configuration must be a JSON object");
  }
  return parsed;
}

export function tryParseJsonObject(json: string): Record<string, unknown> {
  try {
    return parseJsonObject(json);
  } catch {
    return {};
  }
}

export function formatJsonObject(obj: Record<string, unknown>): string {
  return JSON.stringify(obj, null, 2) + "\n";
}

export function validZoom(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < MIN_ZOOM || rounded > MAX_ZOOM) return undefined;
  return rounded;
}

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value)));
}

export function zoomedFontSize(base: number, zoom: number): number {
  return Math.min(72, Math.max(8, Math.round(base * zoom / 100)));
}

function validFontSize(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 8 && value <= 72
    ? value
    : undefined;
}

function validStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function parseKeybindings(value: unknown): KeybindingRule[] {
  if (!Array.isArray(value)) return [];
  const rules: KeybindingRule[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!key) continue;
    const action = typeof item.action === "string" ? item.action.trim() : item.action === null ? null : undefined;
    if (action === undefined || action === "") continue;
    const context = item.context === "editor" || item.context === "terminal" || item.context === "global"
      ? item.context
      : "global";
    rules.push({ key, action, context });
  }
  return rules;
}

export function resolveEffectiveSettings(
  clientJson: string,
  workspaceJson: string,
  storageSoftWrap?: boolean | null,
): EffectiveSettings {
  const client = tryParseJsonObject(clientJson);
  const workspace = tryParseJsonObject(workspaceJson);
  const clientEditor = isPlainObject(client.editor) ? client.editor : {};
  const workspaceEditor = isPlainObject(workspace.editor) ? workspace.editor : {};
  const clientTerminal = isPlainObject(client.terminal) ? client.terminal : {};
  const workspaceTerminal = isPlainObject(workspace.terminal) ? workspace.terminal : {};
  const clientExplorer = isPlainObject(client.explorer) ? client.explorer : {};
  const workspaceExplorer = isPlainObject(workspace.explorer) ? workspace.explorer : {};

  const editorFontSize = validFontSize(workspaceEditor.fontSize)
    ?? validFontSize(clientEditor.fontSize)
    ?? DEFAULT_FONT_SIZE;
  const terminalFontSize = validFontSize(workspaceTerminal.fontSize)
    ?? validFontSize(clientTerminal.fontSize)
    ?? editorFontSize;
  const wordWrap = typeof workspaceEditor.wordWrap === "boolean"
    ? workspaceEditor.wordWrap
    : typeof clientEditor.wordWrap === "boolean"
      ? clientEditor.wordWrap
      : typeof storageSoftWrap === "boolean"
        ? storageSoftWrap
        : false;
  const formatOnSave = typeof workspaceEditor.formatOnSave === "boolean"
    ? workspaceEditor.formatOnSave
    : typeof clientEditor.formatOnSave === "boolean"
      ? clientEditor.formatOnSave
      : false;
  const autoSave = typeof workspaceEditor.autoSave === "boolean"
    ? workspaceEditor.autoSave
    : typeof clientEditor.autoSave === "boolean"
      ? clientEditor.autoSave
      : false;
  const trimTrailingWhitespace = typeof workspaceEditor.trimTrailingWhitespace === "boolean"
    ? workspaceEditor.trimTrailingWhitespace
    : typeof clientEditor.trimTrailingWhitespace === "boolean"
      ? clientEditor.trimTrailingWhitespace
      : false;
  const insertFinalNewline = typeof workspaceEditor.insertFinalNewline === "boolean"
    ? workspaceEditor.insertFinalNewline
    : typeof clientEditor.insertFinalNewline === "boolean"
      ? clientEditor.insertFinalNewline
      : false;
  const inlayHints = (typeof workspaceEditor.inlayHints === "boolean" ? workspaceEditor.inlayHints : clientEditor.inlayHints) !== false;
  const showWhitespaces = typeof workspaceEditor.showWhitespaces === "boolean"
    ? workspaceEditor.showWhitespaces
    : typeof clientEditor.showWhitespaces === "boolean"
      ? clientEditor.showWhitespaces
      : false;
  const indentGuides = typeof workspaceEditor.indentGuides === "boolean"
    ? workspaceEditor.indentGuides
    : typeof clientEditor.indentGuides === "boolean"
      ? clientEditor.indentGuides
      : true;
  const rulers = sanitizeRulers(workspaceEditor.rulers)
    ?? sanitizeRulers(clientEditor.rulers)
    ?? [];
  const hiddenPatterns = validStringList(workspaceExplorer.hiddenPatterns)
    ?? validStringList(clientExplorer.hiddenPatterns)
    ?? DEFAULT_HIDDEN_PATTERNS;
  const appearance = isPlainObject(client.appearance) ? client.appearance : {};
  const uiZoom = validZoom(appearance.uiZoom) ?? DEFAULT_ZOOM;
  const contentZoom = validZoom(appearance.contentZoom) ?? DEFAULT_ZOOM;

  return {
    editorFontSize: zoomedFontSize(editorFontSize, contentZoom),
    terminalTheme: clientTerminal.theme === "light" || clientTerminal.theme === "dark" ? clientTerminal.theme : undefined,
    terminalFontSize: zoomedFontSize(terminalFontSize, contentZoom),
    wordWrap,
    formatOnSave,
    autoSave,
    trimTrailingWhitespace,
    insertFinalNewline,
    showWhitespaces,
    inlayHints,
    vim: clientEditor.vim === true,
    indentGuides,
    colorSwatches: clientEditor.colorSwatches !== false,
    agentNotifications: !(isPlainObject(client.notifications) && client.notifications.agents === false),
    checkUpdates: !(isPlainObject(client.updates) && client.updates.check === false),
    rulers,
    hiddenPatterns,
    keybindings: parseKeybindings(client.keybindings),
    uiZoom,
    contentZoom,
    animation: parseAnimationStyle(appearance.animation),
    smoothScrolling: appearance.smoothScrolling === true,
    panes: parsePaneStyle(appearance.panes),
    openers: parseOpenerOverrides(client, workspace),
    roles: { ...roleChoices(workspace), ...roleChoices(client) },
    fileAssociations: { ...associationsFrom(client), ...associationsFrom(workspace) },
    codeActionsOnSave: (validStringList(workspaceEditor.codeActionsOnSave) ?? validStringList(clientEditor.codeActionsOnSave) ?? [])
      .filter((kind) => /^source(\.\w+)+$/.test(kind)).slice(0, 8),
    formatters: { ...formatterChoices(clientEditor.formatters), ...formatterChoices(workspaceEditor.formatters) },
    modules: modulesFrom(client),
    commitWith: isPlainObject(client.git) && client.git.commitWith === "ticked" ? "ticked" : "staged",
    searchView: isPlainObject(client.search) && client.search.view === "dialog" ? "dialog" : "sidebar",
    searchResults: isPlainObject(client.search) && client.search.results === "tree" ? "tree" : "list",
  };
}

/** `{"editor": {"formatters": {"py": "black", "md": "off"}}}`. */
function formatterChoices(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .filter(([, name]) => typeof name === "string" && /^[a-z][a-z0-9-]*$/.test(name))
    .map(([extension, name]) => [extension.replace(/^\./, "").toLowerCase(), name as string]));
}

/** `{"roles": {"explorer": "dev.example.tree/tree"}}`: which kind fills each role. */
function roleChoices(config: Record<string, unknown>): Record<string, string> {
  const value = config.roles;
  if (!isPlainObject(value)) return {};
  const choices: Record<string, string> = {};
  for (const [role, kind] of Object.entries(value)) {
    if (typeof kind === "string" && kind.trim()) choices[role] = kind.trim();
  }
  return choices;
}

function associationMap(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  const associations: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") continue;
    const pattern = key.trim();
    const id = item.trim().toLowerCase();
    if (!pattern || !id) continue;
    associations[pattern] = id;
  }
  return associations;
}

function associationsFrom(root: Record<string, unknown>): Record<string, string> {
  const dotted = associationMap(root["files.associations"]);
  const files = isPlainObject(root.files) ? root.files : {};
  return { ...dotted, ...associationMap(files.associations) };
}

export function formatAssociations(associations: Record<string, string>): string {
  return Object.entries(associations).map(([pattern, id]) => `${pattern}=${id}`).join(", ");
}

export function parseAssociationText(text: string): Record<string, string> {
  const associations: Record<string, string> = {};
  for (const part of text.split(/[,\n]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) throw new Error("File association must be pattern=language");
    const pattern = trimmed.slice(0, eq).trim();
    const id = trimmed.slice(eq + 1).trim().toLowerCase();
    if (!pattern || !id) throw new Error("File association must be pattern=language");
    associations[pattern] = id;
  }
  return associations;
}

export function associationsInDocument(root: Record<string, unknown>): Record<string, string> {
  return associationsFrom(root);
}

export function writeAssociations(root: Record<string, unknown>, text: string): void {
  const associations = parseAssociationText(text);
  delete root["files.associations"];
  if (Object.keys(associations).length === 0) {
    if (isPlainObject(root.files)) {
      const files = { ...root.files };
      delete files.associations;
      root.files = files;
      pruneEmptySection(root, "files");
    }
    return;
  }
  const files = ensureNestedObject(root, "files");
  files.associations = associations;
}

export function matchesGlob(name: string, pattern: string): boolean {
  let n = 0;
  let p = 0;
  let star = -1;
  let match = 0;
  while (n < name.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === name[n])) {
      n++;
      p++;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      match = n;
    } else if (star !== -1) {
      p = star + 1;
      n = ++match;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

export function isHiddenEntry(name: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    const trimmed = pattern.trim();
    return trimmed.length > 0 && matchesGlob(name, trimmed);
  });
}

export function parsePatterns(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function formatPatterns(patterns: string[]): string {
  return patterns.join(", ");
}

export function parseArgs(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new Error("Arguments JSON must be an array of strings");
    }
    return parsed;
  }
  const args: string[] = [];
  let current = "";
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < trimmed.length) {
        current += trimmed[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        args.push(current);
        current = "";
        inToken = false;
      }
    } else if (ch === "\\" && i + 1 < trimmed.length) {
      current += trimmed[++i];
      inToken = true;
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (quote) throw new Error("Unterminated quote in arguments");
  if (inToken) args.push(current);
  return args;
}

export function formatArgs(args: string[]): string {
  return args.map((arg) => {
    if (arg === "" || /[\s"'\\]/.test(arg)) {
      return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    return arg;
  }).join(" ");
}

export function parseOptionalFontSize(text: string, label: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 8 || parsed > 72) {
    throw new Error(`${label} must be a number between 8 and 72`);
  }
  return parsed;
}

export function parseLspUi(daemonObj: Record<string, unknown>): {
  builtIn: LspUiEntry[];
  custom: LspServerEntry[];
} {
  const lspObj = isPlainObject(daemonObj.lsp) ? daemonObj.lsp : {};
  const configured = Array.isArray(lspObj.servers)
    ? lspObj.servers.filter((item): item is LspServerEntry =>
      isPlainObject(item) && typeof item.name === "string")
    : null;
  const builtIn = BUILT_IN_LSP_ORDER.map(({ name, label }) => {
    const fallback = DEFAULT_LSP_SERVERS[name];
    const match = configured?.find((server) => server.name === name);
    if (!configured) {
      return {
        name,
        label,
        enabled: true,
        command: fallback.command,
        argsText: formatArgs(fallback.args),
        languages: [...fallback.languages],
        features: [...fallback.features],
      };
    }
    return {
      name,
      label,
      enabled: Boolean(match) && match?.enabled !== false,
      command: match?.command ?? fallback.command,
      argsText: formatArgs(Array.isArray(match?.args) ? match.args : fallback.args),
      languages: Array.isArray(match?.languages) && match.languages.length
        ? match.languages.filter((lang): lang is string => typeof lang === "string")
        : [...fallback.languages],
      features: Array.isArray(match?.features)
        ? match.features.filter((feature): feature is string => typeof feature === "string")
        : [...fallback.features],
      ...(typeof match?.timeout_ms === "number" ? { timeoutMs: match.timeout_ms } : {}),
      ...(typeof match?.path === "string" ? { path: match.path } : {}),
      ...(typeof match?.preferPath === "boolean" ? { preferPath: match.preferPath } : {}),
      ...(Array.isArray(match?.commandsOnSave) ? { commandsOnSave: match.commandsOnSave } : {}),
      ...(typeof match?.enabled === "boolean" ? { hasEnabledSetting: true } : {}),
    };
  });
  const custom = (configured ?? []).filter(
    (server) => server.name !== "tombi" && server.name !== "ruff" && server.name !== "ty",
  );
  return { builtIn, custom };
}

export function applyLspUi(
  daemonObj: Record<string, unknown>,
  builtIn: LspUiEntry[],
  custom: LspServerEntry[],
): void {
  const nextServers: LspServerEntry[] = [];
  for (const entry of builtIn) {
    if (!entry.enabled && !entry.hasEnabledSetting && entry.path === undefined && entry.preferPath === undefined) continue;
    const command = entry.command.trim();
    if (!command) {
      throw new Error(`Command for ${entry.name} language server cannot be empty`);
    }
    nextServers.push({
      name: entry.name,
      command,
      args: parseArgs(entry.argsText),
      languages: entry.languages,
      features: entry.features,
      ...(entry.timeoutMs === undefined ? {} : { timeout_ms: entry.timeoutMs }),
      ...(entry.hasEnabledSetting || !entry.enabled ? { enabled: entry.enabled } : {}),
      ...(entry.path === undefined ? {} : { path: entry.path }),
      ...(entry.preferPath === undefined ? {} : { preferPath: entry.preferPath }),
      ...(entry.commandsOnSave === undefined ? {} : { commandsOnSave: entry.commandsOnSave }),
    });
  }
  for (const extra of custom) {
    nextServers.push(extra);
  }
  const hasExplicitLsp = isPlainObject(daemonObj.lsp) && "servers" in daemonObj.lsp;
  const matchesDefaults = !custom.length
    && nextServers.length === BUILT_IN_LSP_ORDER.length
    && nextServers.every((server) => {
      const def = DEFAULT_LSP_SERVERS[server.name as BuiltInLspName];
      return def
        && server.timeout_ms === undefined
        && server.command === def.command
        && JSON.stringify(server.args) === JSON.stringify(def.args);
    });
  if (!hasExplicitLsp && matchesDefaults) {
    return;
  }
  const lspObj = isPlainObject(daemonObj.lsp) ? { ...daemonObj.lsp } : {};
  // These managed servers use daemon defaults and have no fields in this form.
  if (!hasExplicitLsp) nextServers.push({ name: "clangd" }, { name: "rust-analyzer" }, { name: "json" });
  lspObj.servers = nextServers;
  daemonObj.lsp = lspObj;
}

export function setOrDelete(
  obj: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value === undefined) delete obj[key];
  else obj[key] = value;
}

export function ensureNestedObject(
  root: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const current = root[key];
  if (isPlainObject(current)) {
    const copy = { ...current };
    root[key] = copy;
    return copy;
  }
  const created: Record<string, unknown> = {};
  root[key] = created;
  return created;
}

export function pruneEmptySection(root: Record<string, unknown>, key: string): void {
  const section = root[key];
  if (isPlainObject(section) && Object.keys(section).length === 0) {
    delete root[key];
  }
}
