/** Language id -> a file name the nsh Editor already highlights. */
export const LANGUAGE_FILES: Record<string, string> = {
  rust: "x.rs",
  python: "x.py",
  javascript: "x.js",
  javascriptreact: "x.jsx",
  typescript: "x.ts",
  typescriptreact: "x.tsx",
  markdown: "x.md",
  json: "x.json",
  jsonc: "x.jsonc",
  yaml: "x.yml",
  toml: "x.toml",
  shellscript: "x.sh",
  csharp: "x.cs",
  cpp: "x.cpp",
  c: "x.c",
  go: "x.go",
  html: "x.html",
  css: "x.css",
  scss: "x.scss",
  svg: "x.svg",
  sql: "x.sql",
  zig: "x.zig",
  ruby: "x.rb",
  swift: "x.swift",
  plaintext: "x.txt",
};

const LANGUAGE_LABELS: Record<string, string> = {
  rust: "Rust",
  typescript: "TypeScript",
  typescriptreact: "TypeScript React",
  javascript: "JavaScript",
  javascriptreact: "JavaScript React",
  python: "Python",
  markdown: "Markdown",
  json: "JSON",
  jsonc: "JSON",
  yaml: "YAML",
  toml: "TOML",
  shellscript: "Shell",
  csharp: "C#",
  cpp: "C++",
  c: "C",
  go: "Go",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  svg: "SVG",
  sql: "SQL",
  zig: "Zig",
  ruby: "Ruby",
  swift: "Swift",
  plaintext: "Plain Text",
};

const EXTENSION_ALIASES: Record<string, string> = {
  py: "python",
  pyi: "python",
  rs: "rust",
  js: "javascript",
  jsx: "javascriptreact",
  ts: "typescript",
  tsx: "typescriptreact",
  md: "markdown",
  yml: "yaml",
  sh: "shellscript",
  cs: "csharp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "cpp",
  hh: "cpp",
  hxx: "cpp",
  hpp: "cpp",
};

const REPRESENTATIVE_IDS: Record<string, string> = Object.fromEntries(
  Object.entries(LANGUAGE_FILES).map(([id, file]) => [file, id]),
);

export type AddedLanguage = {
  id: string;
  extensions: string[];
  filenames: string[];
  mapsTo?: string;
};

export type LanguageContext = {
  associations: Record<string, string>;
  addedLanguages: readonly AddedLanguage[];
  overrides?: Readonly<Record<string, string>>;
};

export type LanguageChoice = {
  id: string;
  label: string;
  detail: string;
};

function isGlob(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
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

function basename(fileName: string): string {
  const name = fileName.split("/").pop() ?? fileName;
  return name || fileName;
}

function cleanId(value: string): string {
  return value.trim().toLowerCase();
}

function associationId(name: string, associations: Record<string, string>): string | undefined {
  const direct = associations[name];
  if (typeof direct === "string" && direct.trim()) return cleanId(direct);
  const lower = name.toLowerCase();
  for (const [pattern, value] of Object.entries(associations)) {
    if (isGlob(pattern) || typeof value !== "string" || !value.trim()) continue;
    if (pattern.toLowerCase() === lower) return cleanId(value);
  }
  let best: { id: string; score: number; index: number } | undefined;
  let index = 0;
  for (const [pattern, value] of Object.entries(associations)) {
    const current = index++;
    if (!isGlob(pattern) || typeof value !== "string" || !value.trim()) continue;
    if (!matchesGlob(lower, pattern.toLowerCase())) continue;
    const score = pattern.length;
    if (!best || score > best.score || (score === best.score && current < best.index)) {
      best = { id: cleanId(value), score, index: current };
    }
  }
  return best?.id;
}

function extensionMatch(name: string, languages: readonly AddedLanguage[]): AddedLanguage | undefined {
  const lower = name.toLowerCase();
  let byName: AddedLanguage | undefined;
  let byExt: AddedLanguage | undefined;
  let extLen = -1;
  for (const language of languages) {
    if (!byName && language.filenames.some((file) => file === name || file.toLowerCase() === lower)) {
      byName = language;
    }
    for (const ext of language.extensions) {
      const suffix = (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase();
      if (suffix.length > 1 && lower.endsWith(suffix) && suffix.length > extLen) {
        byExt = language;
        extLen = suffix.length;
      }
    }
  }
  return byName ?? byExt;
}

function hintFor(id: string, languages: readonly AddedLanguage[], fileName: string): string {
  if (LANGUAGE_FILES[id]) return LANGUAGE_FILES[id];
  const contributed = languages.find((language) => language.id.toLowerCase() === id);
  const mapped = contributed?.mapsTo ? cleanId(contributed.mapsTo) : "";
  if (mapped && LANGUAGE_FILES[mapped]) return LANGUAGE_FILES[mapped];
  if (/^[a-z0-9]+$/.test(id)) return `x.${id}`;
  return fileName;
}

/**
 * File name the Editor `language` prop and `languageLabel` should use.
 * Settings associations beat enabled extension languages, which beat the file name.
 */
export function resolveLanguage(
  fileName: string,
  associations: Record<string, string>,
  addedLanguages: readonly AddedLanguage[],
): string {
  const name = basename(fileName);
  const id = associationId(name, associations) ?? extensionMatch(name, addedLanguages)?.id.toLowerCase();
  if (!id) return name;
  return hintFor(id, addedLanguages, name);
}

export function editorLanguageHint(path: string, ctx?: LanguageContext): string {
  const name = basename(path);
  const override = ctx?.overrides?.[path];
  const associations = override
    ? { ...(ctx?.associations ?? {}), [name]: override }
    : ctx?.associations ?? {};
  return resolveLanguage(name, associations, ctx?.addedLanguages ?? []);
}

/** The added language a file is in: the one picked for it, else by its name. */
export function addedLanguageFor(path: string, ctx: LanguageContext): AddedLanguage | undefined {
  const name = basename(path);
  const id = ctx.overrides?.[path] ?? associationId(name, ctx.associations);
  return id ? ctx.addedLanguages.find((language) => language.id.toLowerCase() === cleanId(id)) : extensionMatch(name, ctx.addedLanguages);
}

/** Language id for a resolved hint or an ordinary file name. */
export function languageIdForHint(hint: string): string | null {
  if (!hint || hint === "plaintext") return hint === "plaintext" ? "plaintext" : null;
  const representative = REPRESENTATIVE_IDS[hint];
  if (representative) return representative;
  const base = basename(hint);
  if (base.endsWith(".C")) return "cpp";
  const ext = base.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase();
  if (!ext) return null;
  return EXTENSION_ALIASES[ext] ?? ext;
}

export function languageLabelFor(hint: string | null | undefined): string {
  if (!hint || hint === "plaintext") return "Plain Text";
  const id = languageIdForHint(hint);
  if (!id || id === "plaintext") return "Plain Text";
  return LANGUAGE_LABELS[id] ?? id.toUpperCase();
}

export function languageChoices(addedLanguages: readonly AddedLanguage[]): LanguageChoice[] {
  const choices: LanguageChoice[] = [];
  const seen = new Set<string>();
  for (const id of Object.keys(LANGUAGE_FILES)) {
    seen.add(id);
    choices.push({ id, label: LANGUAGE_LABELS[id] ?? id, detail: "Language" });
  }
  for (const language of addedLanguages) {
    const id = language.id.trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    choices.push({ id, label: LANGUAGE_LABELS[id] ?? language.id, detail: "Package" });
  }
  return choices;
}
