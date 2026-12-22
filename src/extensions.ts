import type { EditorDecoration } from "nsh/base";

export type ExtensionSource = "workspace" | "user";
export type ExtensionOutputMode = "buffer" | "terminal" | "none";

export type ExtensionCommandSpec = {
  id: string;
  title: string;
  run: string[];
  cwd?: string;
  output: ExtensionOutputMode;
};

export type ExtensionHighlighterSpec = {
  id: string;
  pattern: string;
  scope?: string;
  color: string;
};

export type ExtensionSidebarSpec = {
  id: string;
  title: string;
  run: string[];
  refresh?: boolean;
};

export type ExtensionLanguageSpec = {
  id: string;
  extensions: string[];
  filenames: string[];
  mapsTo?: string;
};

export type ExtensionBlockSpec = {
  id: string;
  title: string;
  /** The program the daemon runs for each method; a tui block runs it in a terminal. */
  run: string[];
  view: "form" | "tui";
  icon?: string;
  methods: Array<{ name: string; description: string }>;
};

export type ExtensionOpenerSpec = {
  id: string;
  title: string;
  block: string;
  extensions: string[];
  globs: string[];
  priority: number;
};

export type ExtensionSettingSpec = {
  key: string;
  title: string;
  description: string;
  kind: "text" | "switch" | "secret";
  default?: string | boolean;
};

export type ExtensionKeybindingSpec = { key: string; command: string };
export type ExtensionEventSpec = { id: string; on: string[]; run: string[] };

export type ExtensionEntry = {
  id: string;
  name: string;
  version: string;
  description: string;
  source: ExtensionSource;
  enabled: boolean;
  trustedRequired: boolean;
  error?: string;
  contributes: {
    commands: ExtensionCommandSpec[];
    highlighters: ExtensionHighlighterSpec[];
    sidebar: ExtensionSidebarSpec[];
    languages: ExtensionLanguageSpec[];
    blocks: ExtensionBlockSpec[];
    openers: ExtensionOpenerSpec[];
    /** These three are missing from older daemons. */
    settings?: ExtensionSettingSpec[];
    keybindings?: ExtensionKeybindingSpec[];
    events?: ExtensionEventSpec[];
  };
  /** The Git URL a user extension was installed from. */
  installedFrom?: string;
  /** What it needs (`protocol:`, `program:`, `os:`, `client:`), and what the daemon lacks. */
  requires?: string[];
  missing?: string[];
};

export type ExtensionPaletteCommand = {
  id: string;
  extensionId: string;
  commandId: string;
  label: string;
  detail: string;
  output: ExtensionOutputMode;
  run: string[];
  disabled: boolean;
};

export type ExtensionSidebarSection = {
  key: string;
  extensionId: string;
  sidebarId: string;
  title: string;
};

/** One sidebar stdout line. `line` is 1-based. */
export type ExtensionSidebarLine = {
  label: string;
  detail?: string;
  path?: string;
  line?: number;
};

export type CompiledHighlighter = {
  extensionId: string;
  id: string;
  scope?: string;
  color?: string;
  regex?: RegExp;
  error?: string;
};

export type ExtensionRunResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type ExtensionCommandPresentation =
  | { kind: "status"; message: string }
  | { kind: "buffer"; title: string; text: string; status?: string };

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const COLOR_TOKEN = /^[A-Za-z][A-Za-z0-9._-]*$/;
const HIGHLIGHT_CAP = 500;

const COLOR_ALIASES: Record<string, string> = {
  keyword: "primary",
  type: "primary",
  function: "info",
  string: "success",
  comment: "subtle",
  number: "info",
  constant: "warning",
  title: "foreground",
  attr: "info",
  built: "primary",
  deletion: "destructive",
  error: "destructive",
  invalid: "destructive",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Shell line for a new terminal tab. The trailing CR submits it. */
export function extensionCommandShellLine(argv: readonly string[]): string {
  return `${argv.map(shellQuote).join(" ")}\r`;
}

/** Terminal output uses a terminal tab when that API exists. Otherwise the caller shows a buffer. */
export function extensionCommandUsesTerminal(output: ExtensionOutputMode, terminalAvailable: boolean): boolean {
  return output === "terminal" && terminalAvailable;
}

export function extensionSuccessMessage(label: string): string {
  return `${label} finished`;
}

export function extensionFailureMessage(label: string, exitCode: number, stderr: string): string {
  const text = stderr.trim();
  if (text) return text;
  return `${label} failed (${exitCode})`;
}

export function extensionBufferText(stdout: string, stderr: string, exitCode: number): string {
  if (exitCode === 0) return stdout;
  if (stdout && stderr) return stdout.endsWith("\n") ? stdout + stderr : `${stdout}\n${stderr}`;
  return stderr || stdout;
}

/** How to show a command the daemon already ran. Terminal output falls back to a buffer here. */
export function presentExtensionResult(input: {
  label: string;
  output: ExtensionOutputMode;
  exitCode: number;
  stdout: string;
  stderr: string;
}): ExtensionCommandPresentation {
  const failure = input.exitCode !== 0
    ? extensionFailureMessage(input.label, input.exitCode, input.stderr)
    : undefined;
  if (input.output === "none") {
    return { kind: "status", message: failure ?? extensionSuccessMessage(input.label) };
  }
  return {
    kind: "buffer",
    title: input.label,
    text: extensionBufferText(input.stdout, input.stderr, input.exitCode),
    ...(failure ? { status: failure } : {}),
  };
}

function parseStringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value;
}

function parseCommand(value: unknown): ExtensionCommandSpec | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.title !== "string") return null;
  const run = parseStringList(value.run);
  const output = value.output === "buffer" || value.output === "terminal" || value.output === "none" ? value.output : null;
  if (!run || !output) return null;
  const command: ExtensionCommandSpec = { id: value.id, title: value.title, run, output };
  if (typeof value.cwd === "string") command.cwd = value.cwd;
  return command;
}

function parseHighlighter(value: unknown): ExtensionHighlighterSpec | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.pattern !== "string" || typeof value.color !== "string") return null;
  const highlighter: ExtensionHighlighterSpec = { id: value.id, pattern: value.pattern, color: value.color };
  if (typeof value.scope === "string") highlighter.scope = value.scope;
  return highlighter;
}

function parseLanguage(value: unknown): ExtensionLanguageSpec | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  const extensions = Array.isArray(value.extensions)
    ? value.extensions.filter((item): item is string => typeof item === "string")
    : [];
  const filenames = Array.isArray(value.filenames)
    ? value.filenames.filter((item): item is string => typeof item === "string")
    : [];
  const language: ExtensionLanguageSpec = { id: value.id, extensions, filenames };
  if (typeof value.mapsTo === "string" && value.mapsTo) language.mapsTo = value.mapsTo;
  return language;
}

function parseSidebar(value: unknown): ExtensionSidebarSpec | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.title !== "string") return null;
  const run = parseStringList(value.run);
  if (!run) return null;
  const sidebar: ExtensionSidebarSpec = { id: value.id, title: value.title, run };
  if (typeof value.refresh === "boolean") sidebar.refresh = value.refresh;
  return sidebar;
}

function parseBlock(value: unknown): ExtensionBlockSpec | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string") return null;
  if (value.view !== "form" && value.view !== "tui") return null;
  const methods = Array.isArray(value.methods)
    ? value.methods.filter(isRecord).filter((item) => typeof item.name === "string")
      .map((item) => ({ name: item.name as string, description: typeof item.description === "string" ? item.description : "" }))
    : [];
  const run = parseStringList(value.run) ?? [];
  if (!run.length) return null;
  const block: ExtensionBlockSpec = { id: value.id, title: value.title, run, view: value.view, methods };
  if (typeof value.icon === "string") block.icon = value.icon;
  return block;
}

function parseOpener(value: unknown): ExtensionOpenerSpec | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string" || typeof value.block !== "string") return null;
  return {
    id: value.id,
    title: value.title,
    block: value.block,
    extensions: parseStringList(value.extensions) ?? [],
    globs: parseStringList(value.globs) ?? [],
    priority: typeof value.priority === "number" ? value.priority : 0,
  };
}

function parseSetting(value: unknown): ExtensionSettingSpec | null {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.title !== "string") return null;
  if (value.type !== "text" && value.type !== "switch" && value.type !== "secret") return null;
  const setting: ExtensionSettingSpec = {
    key: value.key,
    title: value.title,
    description: typeof value.description === "string" ? value.description : "",
    kind: value.type,
  };
  if (typeof value.default === "string" || typeof value.default === "boolean") setting.default = value.default;
  return setting;
}

function parseKeybinding(value: unknown): ExtensionKeybindingSpec | null {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.command !== "string") return null;
  return { key: value.key, command: value.command };
}

function parseEventHandler(value: unknown): ExtensionEventSpec | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return { id: value.id, on: parseStringList(value.on) ?? [], run: parseStringList(value.run) ?? [] };
}

function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed) items.push(parsed);
  }
  return items;
}

function parseEntry(value: unknown): ExtensionEntry | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (typeof value.name !== "string" || typeof value.version !== "string") return null;
  if (value.source !== "workspace" && value.source !== "user") return null;
  if (typeof value.enabled !== "boolean") return null;
  const contributes = isRecord(value.contributes) ? value.contributes : {};
  const entry: ExtensionEntry = {
    id: value.id,
    name: value.name,
    version: value.version,
    description: typeof value.description === "string" ? value.description : "",
    source: value.source,
    enabled: value.enabled,
    trustedRequired: value.trusted_required === true,
    contributes: {
      commands: parseList(contributes.commands, parseCommand),
      highlighters: parseList(contributes.highlighters, parseHighlighter),
      sidebar: parseList(contributes.sidebar, parseSidebar),
      languages: parseList(contributes.languages, parseLanguage),
      blocks: parseList(contributes.blocks, parseBlock),
      openers: parseList(contributes.openers, parseOpener),
      settings: parseList(contributes.settings, parseSetting),
      keybindings: parseList(contributes.keybindings, parseKeybinding),
      events: parseList(contributes.events, parseEventHandler),
    },
  };
  if (typeof value.error === "string" && value.error) entry.error = value.error;
  if (typeof value.installed_from === "string" && value.installed_from) entry.installedFrom = value.installed_from;
  const requires = parseStringList(value.requires) ?? [];
  if (requires.length) entry.requires = requires;
  const missing = parseStringList(value.missing) ?? [];
  if (missing.length) entry.missing = missing;
  return entry;
}

/** Parse a `list_extensions` / `reload_extensions` / `set_extension_enabled` payload. Invalid JSON yields an empty list. */
export function parseExtensionList(raw: string): ExtensionEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  if (parsed.type != null && parsed.type !== "extensions") return [];
  return parseList(parsed.entries, parseEntry);
}

export function parseExtensionRun(raw: string): ExtensionRunResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid extension result");
  }
  if (!isRecord(parsed)) throw new Error("Invalid extension result");
  if (parsed.type != null && parsed.type !== "extension_run") throw new Error("Invalid extension result");
  return {
    exitCode: typeof parsed.exit_code === "number" && Number.isFinite(parsed.exit_code) ? parsed.exit_code : 1,
    stdout: typeof parsed.stdout === "string" ? parsed.stdout : "",
    stderr: typeof parsed.stderr === "string" ? parsed.stderr : "",
  };
}

/** Languages from enabled extensions. Untrusted workspace extensions are skipped. */
export function enabledExtensionLanguages(entries: readonly ExtensionEntry[], trusted: boolean): ExtensionLanguageSpec[] {
  const languages: ExtensionLanguageSpec[] = [];
  for (const entry of entries) {
    if (!usableExtension(entry)) continue;
    if (entry.trustedRequired && !trusted) continue;
    for (const language of entry.contributes.languages) {
      if (!language.id) continue;
      languages.push(language);
    }
  }
  return languages;
}

/** Enabled extensions' commands, labeled `<name>: <title>`. */
export function extensionPaletteCommands(entries: readonly ExtensionEntry[], trusted: boolean): ExtensionPaletteCommand[] {
  const commands: ExtensionPaletteCommand[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!usableExtension(entry)) continue;
    const blocked = entry.trustedRequired && !trusted;
    for (const command of entry.contributes.commands) {
      if (!command.id || !command.title) continue;
      let id = `extension:${entry.id}:${command.id}`;
      let suffix = 2;
      while (seen.has(id)) {
        id = `extension:${entry.id}:${command.id}:${suffix}`;
        suffix += 1;
      }
      seen.add(id);
      commands.push({
        id,
        extensionId: entry.id,
        commandId: command.id,
        label: `${entry.name}: ${command.title}`,
        detail: blocked ? "Trust the workspace to run this extension" : "Extension",
        output: command.output,
        run: command.run,
        disabled: blocked,
      });
    }
  }
  return commands;
}

/** Enabled sidebar contributions that can run in the current trust state. */
export function extensionSidebarSections(entries: readonly ExtensionEntry[], trusted: boolean): ExtensionSidebarSection[] {
  const sections: ExtensionSidebarSection[] = [];
  for (const entry of entries) {
    if (!usableExtension(entry)) continue;
    if (entry.trustedRequired && !trusted) continue;
    for (const item of entry.contributes.sidebar) {
      if (!item.id) continue;
      sections.push({
        key: `${entry.id}:${item.id}`,
        extensionId: entry.id,
        sidebarId: item.id,
        title: item.title || item.id,
      });
    }
  }
  return sections;
}

function parseSidebarLine(line: string): ExtensionSidebarLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.label !== "string" || !parsed.label.trim()) return null;
  if (parsed.detail != null && typeof parsed.detail !== "string") return null;
  if (parsed.path != null && typeof parsed.path !== "string") return null;
  if (parsed.line != null && (typeof parsed.line !== "number" || !Number.isInteger(parsed.line) || parsed.line < 1)) return null;
  const item: ExtensionSidebarLine = { label: parsed.label.trim() };
  if (typeof parsed.detail === "string" && parsed.detail) item.detail = parsed.detail;
  if (typeof parsed.path === "string" && parsed.path && !parsed.path.includes("\0")) item.path = parsed.path;
  if (parsed.path != null && !item.path) return null;
  if (typeof parsed.line === "number") item.line = parsed.line;
  return item;
}

/** Parse JSON lines from sidebar stdout. Blank lines are ignored. `skipped` counts the other lines that are not items. */
export function parseSidebarLines(stdout: string): { items: ExtensionSidebarLine[]; skipped: number } {
  const items: ExtensionSidebarLine[] = [];
  let skipped = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const item = parseSidebarLine(line.trim());
    if (item) items.push(item);
    else skipped += 1;
  }
  return { items, skipped };
}

/** Theme color map plus a few editor token names (`keyword`, `string`, …). */
export function flattenColorTokens(palette: object): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(palette)) {
    if (typeof value === "string") tokens[key] = value;
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [child, color] of Object.entries(value as Record<string, unknown>)) {
        if (typeof color === "string") tokens[`${key}.${child}`] = color;
      }
    }
  }
  for (const [name, key] of Object.entries(COLOR_ALIASES)) {
    if (tokens[key] && tokens[name] === undefined) tokens[name] = tokens[key];
  }
  return tokens;
}

/** `#rrggbb`, or a token name present in `tokens`. Anything else is null. */
export function resolveHighlighterColor(color: string, tokens: Readonly<Record<string, string>>): string | null {
  const value = color.trim();
  if (HEX_COLOR.test(value)) return value.toLowerCase();
  if (!COLOR_TOKEN.test(value)) return null;
  return tokens[value] ?? null;
}

function expandBraces(pattern: string, limit: number): string[] {
  const start = pattern.indexOf("{");
  if (start < 0) return [pattern];
  const end = pattern.indexOf("}", start + 1);
  if (end < 0) return [pattern];
  const body = pattern.slice(start + 1, end);
  if (body.includes("{") || body.includes("}")) return [pattern];
  const parts = body.split(",");
  if (parts.length < 2 || parts.some((part) => part === "")) return [pattern];
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  const expanded: string[] = [];
  for (const part of parts) {
    for (const next of expandBraces(prefix + part + suffix, limit)) {
      expanded.push(next);
      if (expanded.length >= limit) return expanded;
    }
  }
  return expanded;
}

function globRegex(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index] ?? "";
    if (character === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (character === "?") {
      source += "[^/]";
      continue;
    }
    source += /[\\^$+?.()|[\]{}]/.test(character) ? `\\${character}` : character;
  }
  return new RegExp(`^${source}$`);
}

/** `*.rs` matches a file name in any directory. A glob that contains `/` matches the workspace-relative path. */
export function matchFileGlob(glob: string | undefined, path: string): boolean {
  if (glob == null) return true;
  const pattern = glob.trim();
  if (!pattern) return false;
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const name = normalized.split("/").pop() ?? normalized;
  for (const alternative of expandBraces(pattern, 32)) {
    let regex: RegExp;
    try {
      regex = globRegex(alternative);
    } catch {
      return false;
    }
    if (regex.test(normalized)) return true;
    if (!alternative.includes("/") && regex.test(name)) return true;
  }
  return false;
}

/** Compile enabled highlighters. A bad pattern or color becomes an error entry and does not throw. */
export function compileHighlighters(
  entries: readonly ExtensionEntry[],
  tokens: Readonly<Record<string, string>>,
): CompiledHighlighter[] {
  const compiled: CompiledHighlighter[] = [];
  for (const entry of entries) {
    if (!usableExtension(entry)) continue;
    for (const highlighter of entry.contributes.highlighters) {
      const base = { extensionId: entry.id, id: highlighter.id, scope: highlighter.scope };
      const color = resolveHighlighterColor(highlighter.color, tokens);
      if (!color) {
        compiled.push({ ...base, error: `invalid color ${highlighter.color}` });
        continue;
      }
      if (!highlighter.pattern) {
        compiled.push({ ...base, error: "empty pattern" });
        continue;
      }
      try {
        compiled.push({ ...base, color, regex: new RegExp(highlighter.pattern, "g") });
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        compiled.push({ ...base, error: message });
      }
    }
  }
  return compiled;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function positionAt(starts: readonly number[], index: number): { line: number; column: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high + 1) / 2);
    if ((starts[mid] ?? 0) <= index) low = mid;
    else high = mid - 1;
  }
  return { line: low, column: index - (starts[low] ?? 0) };
}

function highlightStyle(color: string): { color?: string; backgroundColor: string } {
  const hex = /^#([0-9a-f]{6})$/.exec(color);
  if (!hex) return { backgroundColor: color };
  const value = hex[1] ?? "";
  const red = parseInt(value.slice(0, 2), 16);
  const green = parseInt(value.slice(2, 4), 16);
  const blue = parseInt(value.slice(4, 6), 16);
  return { color, backgroundColor: `rgba(${red}, ${green}, ${blue}, 0.28)` };
}

/** Text ranges for enabled highlighters whose glob matches `path`. */
export function highlighterDecorations(
  path: string,
  text: string,
  compiled: readonly CompiledHighlighter[],
): EditorDecoration[] {
  const decorations: EditorDecoration[] = [];
  const starts = lineStarts(text);
  for (const rule of compiled) {
    if (rule.error || !rule.regex || !rule.color) continue;
    if (!matchFileGlob(rule.scope, path)) continue;
    const regex = new RegExp(rule.regex.source, rule.regex.flags.includes("g") ? rule.regex.flags : `${rule.regex.flags}g`);
    for (const match of text.matchAll(regex)) {
      const value = match[0];
      if (!value) continue;
      const index = match.index ?? 0;
      const start = positionAt(starts, index);
      const end = positionAt(starts, index + value.length);
      decorations.push({
        range: { start, end },
        style: highlightStyle(rule.color),
      });
      if (decorations.length >= HIGHLIGHT_CAP) return decorations;
    }
  }
  return decorations;
}

/** The block id `ext:<extension>/<block>` the daemon calls. */
export function extensionBlockId(extension: string, block: string): string {
  return `ext:${extension}/${block}`;
}

/** Extension blocks that can run: enabled, without an error, in a trusted workspace. */
export function runnableExtensionBlocks(entries: readonly ExtensionEntry[], trusted: boolean): Array<{ extension: ExtensionEntry; block: ExtensionBlockSpec }> {
  if (!trusted) return [];
  return entries
    .filter((entry) => usableExtension(entry))
    .flatMap((entry) => entry.contributes.blocks.map((block) => ({ extension: entry, block })));
}

/** Extension openers whose block can run, as `(extension, opener, block)`. */
export function runnableExtensionOpeners(entries: readonly ExtensionEntry[], trusted: boolean): Array<{ extension: ExtensionEntry; opener: ExtensionOpenerSpec; block: ExtensionBlockSpec }> {
  const out: Array<{ extension: ExtensionEntry; opener: ExtensionOpenerSpec; block: ExtensionBlockSpec }> = [];
  for (const { extension, block } of runnableExtensionBlocks(entries, trusted)) {
    for (const opener of extension.contributes.openers) {
      if (opener.block === block.id) out.push({ extension, opener, block });
    }
  }
  return out;
}

export type ExtensionSettingsState = {
  id: string;
  values: Record<string, string | boolean>;
  secretsSet: string[];
};

/** Parse an `extension_settings` reply; null when it isn't one. */
export function parseExtensionSettings(raw: string): ExtensionSettingsState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.id !== "string") return null;
  const values: Record<string, string | boolean> = {};
  if (isRecord(parsed.values)) {
    for (const [key, value] of Object.entries(parsed.values)) {
      if (typeof value === "string" || typeof value === "boolean") values[key] = value;
    }
  }
  const secretsSet = parseStringList(parsed.secrets_set) ?? [];
  return { id: parsed.id, values, secretsSet };
}

/** Whether `url` is a Git URL the daemon takes: https, ssh, or user@host:path. */
export function isGitUrl(url: string): boolean {
  const text = url.trim();
  if (!text || text.startsWith("-") || /\s/.test(text)) return false;
  if (/^(https|ssh):\/\/[^/]/.test(text)) return true;
  return /^[^/:\s]+@[^/:\s]+:(?!\/\/).+$/.test(text);
}

/** A key an extension binds, with the palette command it runs. */
export type ExtensionKeyBinding = { key: string; command: ExtensionPaletteCommand };

/**
 * The keys of enabled, runnable extensions. A key that outpost or the user
 * already binds stays theirs, and the first extension to bind a key wins.
 */
export function extensionKeyBindings(entries: readonly ExtensionEntry[], trusted: boolean, taken: ReadonlySet<string>, normalize: (key: string) => string): ExtensionKeyBinding[] {
  const commands = extensionPaletteCommands(entries, trusted);
  const bindings: ExtensionKeyBinding[] = [];
  const used = new Set(taken);
  for (const entry of entries) {
    if (!usableExtension(entry)) continue;
    for (const binding of entry.contributes.keybindings ?? []) {
      const key = normalize(binding.key);
      if (!key || used.has(key)) continue;
      const command = commands.find((item) => item.extensionId === entry.id && item.commandId === binding.command && !item.disabled);
      if (!command) continue;
      used.add(key);
      bindings.push({ key, command });
    }
  }
  return bindings;
}

/** What this window can do for an extension, for `client:<feature>` requirements. */
export const CLIENT_FEATURES: ReadonlySet<string> = new Set([
  "commands", "sidebar", "highlighters", "languages", "blocks", "form", "tui", "openers", "settings", "keybindings", "events",
]);

/** The requirements neither the daemon nor this window meets. */
export function unmetRequirements(entry: ExtensionEntry): string[] {
  const unmet = [...(entry.missing ?? [])];
  for (const requirement of entry.requires ?? []) {
    if (!requirement.startsWith("client:")) continue;
    if (!CLIENT_FEATURES.has(requirement.slice("client:".length)) && !unmet.includes(requirement)) unmet.push(requirement);
  }
  return unmet;
}

/** On, valid, and nothing it needs is missing. */
export function usableExtension(entry: ExtensionEntry): boolean {
  return entry.enabled && !entry.error && unmetRequirements(entry).length === 0;
}

/** "git on the host, and the tui view" style text for what an extension lacks. */
export function describeRequirements(requirements: readonly string[]): string {
  const words = requirements.map((requirement) => {
    const [kind, value] = [requirement.slice(0, requirement.indexOf(":")), requirement.slice(requirement.indexOf(":") + 1)];
    switch (kind) {
      case "program": return `${value} on the host`;
      case "os": return `a ${value} host`;
      case "protocol": return `outpost protocol ${value} or later`;
      case "client": return `a window that supports ${value}`;
      default: return requirement;
    }
  });
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
