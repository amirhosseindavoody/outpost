/** Built-in theme names. Light is the default. */
export const LIGHT_THEME_NAME = "Light";
export const DARK_THEME_NAME = "Dark";

export type ThemeExtends = "light" | "dark";

export type ThemeSource = {
  file: string;
  text: string;
};

export type ThemeEntry = {
  /** Stable palette id. Built-ins use `light` and `dark`; user themes use the file name. */
  key: string;
  name: string;
  file: string | null;
  extends: ThemeExtends | null;
  /** Present when the theme is valid and includes a colors object. */
  colors?: unknown;
  error: string | null;
};

type PaletteBase = {
  git: Record<string, string>;
  terminal?: Record<string, string>;
};

/** Color maps inside `colors`, each with its own keys. */
const GROUPS = ["git", "terminal"] as const;

function groupOf(base: PaletteBase, key: string): Record<string, string> | undefined {
  return (GROUPS as readonly string[]).includes(key) ? base[key as (typeof GROUPS)[number]] : undefined;
}

/**
 * A color the terminal takes: `#rgb`, `#rrggbb` or `#rrggbbaa`. A color it
 * can't read would stop the whole terminal from drawing, so it is checked here.
 */
function terminalColor(value: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value.trim());
}

const NAME_LIMIT = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function knownColorKey(base: PaletteBase, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(base, key)
    && typeof (base as Record<string, unknown>)[key] === "string";
}

/** Copy `base` and apply string overrides. Unknown keys and non-string values are ignored. */
export function mergeTheme<T extends PaletteBase>(base: T, overrides: unknown): T {
  const next: Record<string, unknown> = { ...base };
  if (isRecord(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      const group = groupOf(base, key);
      if (group) {
        if (!isRecord(value)) continue;
        const merged = { ...group };
        for (const [name, color] of Object.entries(value)) {
          if (typeof color === "string" && Object.prototype.hasOwnProperty.call(group, name)) merged[name] = color.trim();
        }
        next[key] = merged;
        continue;
      }
      if (!knownColorKey(base, key) || typeof value !== "string") continue;
      next[key] = value;
    }
  }
  return next as T;
}

/** Structural errors for one theme document. Unknown color keys are not errors. */
export function validateTheme(value: unknown, base: PaletteBase): string[] {
  if (!isRecord(value)) return ["Theme must be a JSON object"];
  const errors: string[] = [];
  if (value.outpost !== 1) errors.push("outpost must be 1");
  if (typeof value.name !== "string" || value.name.trim() === "") {
    errors.push("name must be a non-empty string");
  } else if (value.name.length > NAME_LIMIT) {
    errors.push("name must be at most 128 characters");
  }
  if (value.extends !== "light" && value.extends !== "dark") {
    errors.push('extends must be "light" or "dark"');
  }
  if (value.colors !== undefined) {
    if (!isRecord(value.colors)) {
      errors.push("colors must be an object");
    } else {
      for (const [key, color] of Object.entries(value.colors)) {
        const group = groupOf(base, key);
        if (group) {
          if (!isRecord(color)) {
            errors.push(`colors.${key} must be an object`);
            continue;
          }
          for (const [name, value] of Object.entries(color)) {
            if (!Object.prototype.hasOwnProperty.call(group, name)) continue;
            if (typeof value !== "string") errors.push(`colors.${key}.${name} must be a string`);
            else if (key === "terminal" && !terminalColor(value)) errors.push(`colors.terminal.${name} must be a color such as #1b7f55`);
          }
          continue;
        }
        if (!knownColorKey(base, key)) continue;
        if (typeof color !== "string") errors.push(`colors.${key} must be a string`);
      }
    }
  }
  return errors;
}

function looseName(value: unknown, file: string): string {
  if (isRecord(value) && typeof value.name === "string" && value.name.trim() !== "") return value.name;
  return file;
}

/** The 16 ANSI colors in the order programs number them, normal then bright. */
const ANSI_COLORS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export type TerminalColors = Record<"background" | "foreground" | (typeof ANSI_COLORS)[number], string>;

/**
 * A theme's terminal colors as the Terminal's `palette` takes them. An empty
 * background or foreground follows the window's.
 */
export function terminalPalette(
  colors: { background: string; foreground: string; terminal: TerminalColors },
): { background: string; foreground: string; ansi: string[] } {
  return {
    background: colors.terminal.background || colors.background,
    foreground: colors.terminal.foreground || colors.foreground,
    ansi: ANSI_COLORS.map((name) => colors.terminal[name]),
  };
}

/** Parse the native `[{file, text}]` payload. Malformed entries are skipped. */
export function readThemeSources(payload: string): ThemeSource[] {
  const parsed: unknown = JSON.parse(payload);
  if (!Array.isArray(parsed)) return [];
  const files: ThemeSource[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || typeof item.file !== "string" || typeof item.text !== "string") continue;
    files.push({ file: item.file, text: item.text });
  }
  return files;
}

/** Built-in themes first, then user files. Invalid themes stay in the list with `error` set. */
export function listThemes(files: readonly ThemeSource[], base: PaletteBase): ThemeEntry[] {
  const entries: ThemeEntry[] = [
    { key: "light", name: LIGHT_THEME_NAME, file: null, extends: "light", error: null },
    { key: "dark", name: DARK_THEME_NAME, file: null, extends: "dark", error: null },
  ];
  const used = new Set(entries.map((entry) => entry.name));
  const sorted = [...files].sort((a, b) => a.file.localeCompare(b.file));
  for (const source of sorted) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(source.text);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      entries.push({
        key: source.file,
        name: source.file,
        file: source.file,
        extends: null,
        error: message,
      });
      continue;
    }
    const errors = validateTheme(parsed, base);
    const name = looseName(parsed, source.file);
    let themeExtends: ThemeExtends | null = null;
    let colors: unknown;
    if (errors.length === 0 && isRecord(parsed) && (parsed.extends === "light" || parsed.extends === "dark")) {
      if (used.has(name)) errors.push(`Theme name "${name}" is already used`);
      if (errors.length === 0) {
        used.add(name);
        themeExtends = parsed.extends;
        if (parsed.colors !== undefined) colors = parsed.colors;
      }
    }
    entries.push({
      key: source.file,
      name,
      file: source.file,
      extends: themeExtends,
      ...(colors !== undefined ? { colors } : {}),
      error: errors.length > 0 ? errors.join("; ") : null,
    });
  }
  return entries;
}

/** Whether a `#rgb`, `#rrggbb` or `#rrggbbaa` color is a dark one; undefined for any other way to write a color. */
export function isDarkColor(color: string): boolean | undefined {
  const digits = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())?.[1];
  if (!digits) return undefined;
  const pairs = digits.length === 3 ? [...digits].map((digit) => digit + digit) : digits.match(/../g)!;
  const [r, g, b] = pairs.map((pair) => parseInt(pair, 16));
  return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255 < 0.5;
}

export type ResolvedTheme<T> = {
  colors: T;
  /** The built-in palette `colors` is, or starts from. */
  base: T;
  /** Whether nsh draws its own parts (editor text, code colors, menus) for a dark window. */
  dark: boolean;
};

/**
 * Resolve a saved theme name against built-ins and user files.
 * Any problem (unknown name, invalid file, thrown parse) returns `light`.
 */
export function resolveTheme<T extends PaletteBase & { background: string }>(
  savedName: string,
  files: readonly ThemeSource[],
  light: T,
  dark: T,
): ResolvedTheme<T> {
  try {
    const name = savedName.trim() || LIGHT_THEME_NAME;
    const match = listThemes(files, light).find((entry) => entry.name === name && entry.error === null);
    if (!match) return { colors: light, base: light, dark: false };
    const extendsDark = match.extends === "dark";
    const base = extendsDark ? dark : light;
    if (match.colors === undefined) return { colors: base, base, dark: extendsDark };
    const colors = mergeTheme(base, match.colors);
    // A theme can extend Light and still set a dark background.
    return { colors, base, dark: isDarkColor(colors.background) ?? extendsDark };
  } catch {
    return { colors: light, base: light, dark: false };
  }
}

type WindowColors = Record<
  "background" | "surface" | "elevated" | "accent" | "border" | "foreground" | "muted" | "primary" | "destructive",
  string
>;

/**
 * The palette as nsh's design tokens, which its own components (the editor's
 * text and caret, completion lists) draw with. The same mapping as the
 * `theme` in nsh.json, which has these tokens for Light and Dark.
 */
export function designTokens(colors: WindowColors): Record<string, string> {
  return {
    background: colors.background,
    foreground: colors.foreground,
    card: colors.surface,
    "card-foreground": colors.foreground,
    popover: colors.elevated,
    "popover-foreground": colors.foreground,
    primary: colors.primary,
    "primary-foreground": "#ffffff",
    secondary: colors.accent,
    "secondary-foreground": colors.foreground,
    muted: colors.accent,
    "muted-foreground": colors.muted,
    accent: colors.accent,
    "accent-foreground": colors.foreground,
    destructive: colors.destructive,
    border: colors.border,
    input: colors.border,
    ring: colors.primary,
    sidebar: colors.surface,
    "sidebar-foreground": colors.foreground,
    "sidebar-primary": colors.primary,
    "sidebar-primary-foreground": "#ffffff",
    "sidebar-accent": colors.accent,
    "sidebar-accent-foreground": colors.foreground,
    "sidebar-border": colors.border,
    "sidebar-ring": colors.primary,
  };
}
