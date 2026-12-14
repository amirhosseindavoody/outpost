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
};

const NAME_LIMIT = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function knownColorKey(base: PaletteBase, key: string): boolean {
  if (key === "git") return false;
  return Object.prototype.hasOwnProperty.call(base, key)
    && typeof (base as Record<string, unknown>)[key] === "string";
}

/** Copy `base` and apply string overrides. Unknown keys and non-string values are ignored. */
export function mergeTheme<T extends PaletteBase>(base: T, overrides: unknown): T {
  const git: Record<string, string> = { ...base.git };
  const next: Record<string, unknown> = { ...base, git };
  if (isRecord(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      if (key === "git") {
        if (!isRecord(value)) continue;
        for (const [gitKey, gitValue] of Object.entries(value)) {
          if (typeof gitValue !== "string") continue;
          if (!Object.prototype.hasOwnProperty.call(base.git, gitKey)) continue;
          git[gitKey] = gitValue;
        }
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
        if (key === "git") {
          if (!isRecord(color)) {
            errors.push("colors.git must be an object");
            continue;
          }
          for (const [gitKey, gitColor] of Object.entries(color)) {
            if (!Object.prototype.hasOwnProperty.call(base.git, gitKey)) continue;
            if (typeof gitColor !== "string") errors.push(`colors.git.${gitKey} must be a string`);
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

/**
 * Resolve a saved theme name against built-ins and user files.
 * Any problem (unknown name, invalid file, thrown parse) returns `light`.
 */
export function resolveThemeColors<T extends PaletteBase>(
  savedName: string,
  files: readonly ThemeSource[],
  light: T,
  dark: T,
): T {
  try {
    const name = savedName.trim() || LIGHT_THEME_NAME;
    const match = listThemes(files, light).find((entry) => entry.name === name && entry.error === null);
    if (!match) return light;
    const base = match.extends === "dark" ? dark : light;
    if (match.colors === undefined) return base;
    return mergeTheme(base, match.colors);
  } catch {
    return light;
  }
}
