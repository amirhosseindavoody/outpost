// Packages: what the daemon reports about the block kinds packages ship,
// and what the window does with them. A package is a folder whose
// outpost.json lists blocks, and themes, languages and highlighters that
// nothing runs. Its kinds add palette commands and keys (methods with `palette` and `key`), sidebar sections
// (view blocks placed in the sidebar), openers (kinds with `opens`),
// languages and highlighters. Services (`autostart`) run on the daemon and
// need nothing here.
import type { EditorDecoration, EditorToken } from "nsh/base";
import type { ThemeSource } from "./themes";

export type PackageShow = "view" | "terminal" | "none";

export type PackageMethod = {
  name: string;
  description: string;
  palette?: string;
  key?: string;
};

export type PackageToken = { match: string; token: EditorToken };
export type PackageLanguage = { id: string; extensions: string[]; filenames: string[]; mapsTo?: string; tokens: PackageToken[] };
export type PackageHighlighter = { id: string; pattern: string; scope?: string; color: string };
export type PackageOpens = { extensions: string[]; globs: string[]; priority: number };

export type PackageKindSpec = {
  /** The name in the manifest; the registry's kind is `<package>/<kind>`. */
  kind: string;
  title: string;
  description: string;
  icon?: string;
  show: PackageShow;
  place: "dock" | "sidebar";
  methods: PackageMethod[];
  /** Event topics its blocks get. */
  subscribe: string[];
  autostart: boolean;
  opens?: PackageOpens;
  languages: PackageLanguage[];
  highlighters: PackageHighlighter[];
  /** Roles it fills, such as `explorer` or `formatter`; `viewer` when it opens files. */
  roles: string[];
  /** For a formatter: the extensions, without the dot, it formats. */
  formats: string[];
};

export type PackageSetting = {
  key: string;
  title: string;
  description: string;
  kind: "text" | "switch" | "secret";
  default?: string | boolean;
};

export type PackageEntry = {
  id: string;
  name: string;
  version: string;
  description: string;
  source: "workspace" | "user";
  enabled: boolean;
  kinds: PackageKindSpec[];
  settings: PackageSetting[];
  /** Theme files, by their path in the package. */
  themes: ThemeSource[];
  /** Languages and highlighters that belong to no block. */
  languages: PackageLanguage[];
  highlighters: PackageHighlighter[];
  requires: string[];
  missing: string[];
  installedFrom?: string;
  error?: string;
};

/** A package that a source or the official list has. */
export type PackageOffer = { id: string; name: string; version: string; description: string };

/** A package method listed in the command palette. */
export type PackageCommand = {
  id: string;
  /** `<package>/<kind>`. */
  kind: string;
  kindTitle: string;
  show: PackageShow;
  sidebar: boolean;
  method: string;
  label: string;
  detail: string;
};

/** A view block placed in the sidebar. */
export type PackageSidebarKind = { kind: string; title: string; packageName: string };

export type CompiledHighlighter = {
  packageId: string;
  id: string;
  scope?: string;
  color?: string;
  regex?: RegExp;
  error?: string;
};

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

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed) items.push(parsed);
  }
  return items;
}

function parseMethod(value: unknown): PackageMethod | null {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name) return null;
  const method: PackageMethod = { name: value.name, description: typeof value.description === "string" ? value.description : "" };
  if (typeof value.palette === "string" && value.palette) method.palette = value.palette;
  if (typeof value.key === "string" && value.key) method.key = value.key;
  return method;
}

function parseToken(value: unknown): PackageToken | null {
  if (!isRecord(value) || typeof value.match !== "string" || typeof value.token !== "string") return null;
  return { match: value.match, token: value.token as EditorToken };
}

function parseTheme(value: unknown): ThemeSource | null {
  return isRecord(value) && typeof value.file === "string" && typeof value.text === "string" ? { file: value.file, text: value.text } : null;
}

export function parseOffer(value: unknown): PackageOffer | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  const text = (field: unknown) => typeof field === "string" ? field : "";
  return { id: value.id, name: text(value.name) || value.id, version: text(value.version), description: text(value.description) };
}

function parseLanguage(value: unknown): PackageLanguage | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  const language: PackageLanguage = { id: value.id, extensions: strings(value.extensions), filenames: strings(value.filenames), tokens: parseList(value.tokens, parseToken) };
  if (typeof value.mapsTo === "string" && value.mapsTo) language.mapsTo = value.mapsTo;
  return language;
}

function parseHighlighter(value: unknown): PackageHighlighter | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.pattern !== "string" || typeof value.color !== "string") return null;
  const highlighter: PackageHighlighter = { id: value.id, pattern: value.pattern, color: value.color };
  if (typeof value.scope === "string") highlighter.scope = value.scope;
  return highlighter;
}

function parseKind(value: unknown): PackageKindSpec | null {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.title !== "string") return null;
  if (value.show !== "view" && value.show !== "terminal" && value.show !== "none") return null;
  const kind: PackageKindSpec = {
    kind: value.kind,
    title: value.title,
    description: typeof value.description === "string" ? value.description : "",
    show: value.show,
    place: value.place === "sidebar" ? "sidebar" : "dock",
    methods: parseList(value.methods, parseMethod),
    subscribe: strings(value.subscribe),
    autostart: value.autostart === true,
    languages: parseList(value.languages, parseLanguage),
    highlighters: parseList(value.highlighters, parseHighlighter),
    roles: strings(value.roles),
    formats: strings(value.formats).map((ext) => ext.toLowerCase()),
  };
  if (typeof value.icon === "string") kind.icon = value.icon;
  if (value.opens && !kind.roles.includes("viewer")) kind.roles.push("viewer");
  if (isRecord(value.opens)) {
    kind.opens = {
      extensions: strings(value.opens.extensions),
      globs: strings(value.opens.globs),
      priority: typeof value.opens.priority === "number" ? value.opens.priority : 0,
    };
  }
  return kind;
}

function parseSetting(value: unknown): PackageSetting | null {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.title !== "string") return null;
  if (value.type !== "text" && value.type !== "switch" && value.type !== "secret") return null;
  const setting: PackageSetting = {
    key: value.key,
    title: value.title,
    description: typeof value.description === "string" ? value.description : "",
    kind: value.type,
  };
  if (typeof value.default === "string" || typeof value.default === "boolean") setting.default = value.default;
  return setting;
}

function parseEntry(value: unknown): PackageEntry | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  const entry: PackageEntry = {
    id: value.id,
    name: typeof value.name === "string" && value.name ? value.name : value.id,
    version: typeof value.version === "string" ? value.version : "",
    description: typeof value.description === "string" ? value.description : "",
    source: value.source === "workspace" ? "workspace" : "user",
    enabled: value.enabled !== false,
    kinds: parseList(value.kinds, parseKind),
    settings: parseList(value.settings, parseSetting),
    themes: parseList(value.themes, parseTheme),
    languages: parseList(value.languages, parseLanguage),
    highlighters: parseList(value.highlighters, parseHighlighter),
    requires: strings(value.requires),
    missing: strings(value.missing),
  };
  if (typeof value.installed_from === "string" && value.installed_from) entry.installedFrom = value.installed_from;
  if (typeof value.error === "string" && value.error) entry.error = value.error;
  return entry;
}

/** Parse a `packages` reply. Anything else yields an empty list. */
export function parsePackageList(raw: string): PackageEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || (parsed.type != null && parsed.type !== "packages")) return [];
  return parseList(parsed.packages, parseEntry);
}

/** What this window can do for a package, for `client:<feature>` requirements. */
export const CLIENT_FEATURES: ReadonlySet<string> = new Set([
  "view", "terminal", "sidebar", "palette", "keys", "opens", "languages", "highlighters", "settings", "events", "themes", "tokens",
]);

/** The requirements neither the daemon nor this window meets. */
export function unmetRequirements(entry: PackageEntry): string[] {
  const unmet = [...entry.missing];
  for (const requirement of entry.requires) {
    if (!requirement.startsWith("client:")) continue;
    if (!CLIENT_FEATURES.has(requirement.slice("client:".length)) && !unmet.includes(requirement)) unmet.push(requirement);
  }
  return unmet;
}

/** On, valid, and nothing it needs is missing. Its blocks still run only in trusted workspaces. */
export function usablePackage(entry: PackageEntry): boolean {
  return entry.enabled && !entry.error && unmetRequirements(entry).length === 0;
}

function usableKinds(entries: readonly PackageEntry[], trusted: boolean): Array<{ entry: PackageEntry; kind: PackageKindSpec; id: string }> {
  if (!trusted) return [];
  return entries
    .filter(usablePackage)
    .flatMap((entry) => entry.kinds.map((kind) => ({ entry, kind, id: `${entry.id}/${kind.kind}` })));
}

/** Methods with a palette title, labeled `<package>: <title>`. */
export function packageCommands(entries: readonly PackageEntry[], trusted: boolean): PackageCommand[] {
  return usableKinds(entries, trusted).flatMap(({ entry, kind, id }) =>
    kind.methods
      .filter((method) => method.palette)
      .map((method) => ({
        id: `package-method:${id}:${method.name}`,
        kind: id,
        kindTitle: kind.title,
        show: kind.show,
        sidebar: kind.place === "sidebar",
        method: method.name,
        label: `${entry.name}: ${method.palette}`,
        detail: method.description || kind.title,
      })),
  );
}

/** A key a package binds, with the command it runs. */
export type PackageKeyBinding = { key: string; command: PackageCommand };

/**
 * Keys on methods of usable packages. A key that outpost or the user
 * already binds stays theirs, and the first package to bind a key wins.
 */
export function packageKeyBindings(entries: readonly PackageEntry[], trusted: boolean, taken: ReadonlySet<string>, normalize: (key: string) => string, identify = normalize): PackageKeyBinding[] {
  const bindings: PackageKeyBinding[] = [];
  const used = new Set(taken);
  for (const { entry, kind, id } of usableKinds(entries, trusted)) {
    for (const method of kind.methods) {
      if (!method.key) continue;
      const key = normalize(method.key);
      const keyId = identify(key);
      if (!key || used.has(keyId)) continue;
      used.add(keyId);
      bindings.push({
        key,
        command: {
          id: `package-key:${id}:${method.name}`,
          kind: id,
          kindTitle: kind.title,
          show: kind.show,
          sidebar: kind.place === "sidebar",
          method: method.name,
          label: `${entry.name}: ${method.palette ?? method.name}`,
          detail: method.description || kind.title,
        },
      });
    }
  }
  return bindings;
}

/** View blocks that show in the sidebar. The daemon starts one of each. */
export function packageSidebarKinds(entries: readonly PackageEntry[], trusted: boolean): PackageSidebarKind[] {
  return usableKinds(entries, trusted)
    .filter(({ kind }) => kind.place === "sidebar" && kind.show === "view")
    .map(({ entry, kind, id }) => ({ kind: id, title: kind.title, packageName: entry.name }));
}

/** Kinds that open files, as `(kind id, title, opens)`. */
export function packageOpenerKinds(entries: readonly PackageEntry[], trusted: boolean): Array<{ kind: string; title: string; packageName: string; opens: PackageOpens }> {
  return usableKinds(entries, trusted).flatMap(({ entry, kind, id }) =>
    kind.opens && kind.place === "dock" && kind.show !== "none" ? [{ kind: id, title: kind.title, packageName: entry.name, opens: kind.opens }] : [],
  );
}

/** Languages from usable packages, trusted or not: they are data, not programs. */
export function packageLanguages(entries: readonly PackageEntry[]): PackageLanguage[] {
  return entries.filter(usablePackage).flatMap((entry) => [...entry.languages, ...entry.kinds.flatMap((kind) => kind.languages)]);
}

/** Themes of usable packages, named as they are saved in the window's own themes folder. */
export function packageThemes(entries: readonly PackageEntry[]): ThemeSource[] {
  return entries.filter(usablePackage).flatMap((entry) =>
    entry.themes.map((theme) => ({ file: `${entry.id}.${theme.file.replace(/^themes\//, "").replace(/[^A-Za-z0-9._-]+/g, "-")}`, text: theme.text })));
}

/** Kinds that fill `role`, as `<package>/<kind>`, from usable packages in a trusted workspace. */
export function packageKindsWithRole(entries: readonly PackageEntry[], trusted: boolean, role: string): Array<{ kind: string; title: string }> {
  return usableKinds(entries, trusted).filter(({ kind }) => kind.roles.includes(role)).map(({ kind, id }) => ({ kind: id, title: kind.title }));
}

/**
 * The formatter kind for a file: a usable package kind with the
 * `formatter` role that lists the file's extension, preferring the one
 * `roles.formatter` names.
 */
export function packageFormatterFor(entries: readonly PackageEntry[], trusted: boolean, path: string, chosen?: string): { kind: string; title: string } | null {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  const fits = usableKinds(entries, trusted).filter(({ kind }) => kind.roles.includes("formatter") && kind.formats.includes(ext));
  const pick = fits.find(({ id }) => id === chosen) ?? fits[0];
  return pick ? { kind: pick.id, title: pick.kind.title } : null;
}

/** Whether a method's result is text to show, and the text. */
export function methodResultText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (isRecord(value) && typeof value.text === "string") return value.text;
  return null;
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

/** Compile highlighters of usable packages. A bad pattern or color becomes an error entry and does not throw. */
export function compileHighlighters(
  entries: readonly PackageEntry[],
  tokens: Readonly<Record<string, string>>,
): CompiledHighlighter[] {
  const compiled: CompiledHighlighter[] = [];
  for (const entry of entries) {
    if (!usablePackage(entry)) continue;
    for (const highlighter of [...entry.highlighters, ...entry.kinds.flatMap((kind) => kind.highlighters)]) {
      const base = { packageId: entry.id, id: highlighter.id, scope: highlighter.scope };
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

export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return starts;
}

export function positionAt(starts: readonly number[], index: number): { line: number; column: number } {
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
  // Not before a rule needs them: this runs at each key.
  let starts: number[] | null = null;
  for (const rule of compiled) {
    if (rule.error || !rule.regex || !rule.color) continue;
    if (!matchFileGlob(rule.scope, path)) continue;
    starts ??= lineStarts(text);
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

export type PackageSettingsState = {
  id: string;
  values: Record<string, string | boolean>;
  secretsSet: string[];
};

/** Parse a `package_settings` reply; null when it isn't one. */
export function parsePackageSettings(raw: string): PackageSettingsState | null {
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
  return { id: parsed.id, values, secretsSet: strings(parsed.secrets_set) };
}

/** "git on the host, and a window that supports sidebar" style text for what a package lacks. */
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
