import { colors } from "./theme";

export type FileGlyph = { glyph: string; color: string };

const MUTED_DIRS = new Set(["target", "node_modules", "dist", "build", "vendor", ".cargo", "__pycache__", ".venv"]);

const EXACT_FILES: Record<string, FileGlyph> = {
  dockerfile: { glyph: "dk", color: colors.info },
  containerfile: { glyph: "dk", color: colors.info },
  makefile: { glyph: "mk", color: colors.git.renamed },
  justfile: { glyph: "mk", color: colors.git.renamed },
  "cmakelists.txt": { glyph: "mk", color: colors.git.renamed },
  license: { glyph: "lc", color: colors.warning },
  licence: { glyph: "lc", color: colors.warning },
  copying: { glyph: "lc", color: colors.warning },
  ".gitignore": { glyph: "cf", color: colors.muted },
  ".gitattributes": { glyph: "cf", color: colors.muted },
  ".gitmodules": { glyph: "cf", color: colors.muted },
  ".editorconfig": { glyph: "cf", color: colors.muted },
  "cargo.lock": { glyph: "lk", color: colors.muted },
  "package-lock.json": { glyph: "lk", color: colors.muted },
  "pnpm-lock.yaml": { glyph: "lk", color: colors.muted },
  "yarn.lock": { glyph: "lk", color: colors.muted },
  "bun.lock": { glyph: "lk", color: colors.muted },
  "poetry.lock": { glyph: "lk", color: colors.muted },
  "uv.lock": { glyph: "lk", color: colors.muted },
};

const EXTENSIONS: Record<string, FileGlyph> = {
  rs: { glyph: "rs", color: colors.warning },
  ts: { glyph: "ts", color: colors.info },
  tsx: { glyph: "ts", color: colors.info },
  mts: { glyph: "ts", color: colors.info },
  cts: { glyph: "ts", color: colors.info },
  js: { glyph: "js", color: colors.warning },
  jsx: { glyph: "js", color: colors.warning },
  mjs: { glyph: "js", color: colors.warning },
  cjs: { glyph: "js", color: colors.warning },
  py: { glyph: "py", color: colors.warning },
  pyi: { glyph: "py", color: colors.warning },
  pyw: { glyph: "py", color: colors.warning },
  go: { glyph: "go", color: colors.info },
  c: { glyph: "c", color: colors.info },
  h: { glyph: "c", color: colors.info },
  cc: { glyph: "c+", color: colors.info },
  cpp: { glyph: "c+", color: colors.info },
  cxx: { glyph: "c+", color: colors.info },
  hh: { glyph: "c+", color: colors.info },
  hpp: { glyph: "c+", color: colors.info },
  hxx: { glyph: "c+", color: colors.info },
  java: { glyph: "jv", color: colors.warning },
  kt: { glyph: "jv", color: colors.warning },
  kts: { glyph: "jv", color: colors.warning },
  scala: { glyph: "jv", color: colors.warning },
  rb: { glyph: "rb", color: colors.destructive },
  php: { glyph: "ph", color: colors.git.renamed },
  swift: { glyph: "sw", color: colors.warning },
  zig: { glyph: "zg", color: colors.warning },
  lua: { glyph: "lu", color: colors.info },
  json: { glyph: "{}", color: colors.warning },
  jsonc: { glyph: "{}", color: colors.warning },
  json5: { glyph: "{}", color: colors.warning },
  toml: { glyph: "::", color: colors.git.renamed },
  yaml: { glyph: "::", color: colors.git.renamed },
  yml: { glyph: "::", color: colors.git.renamed },
  ini: { glyph: "::", color: colors.git.renamed },
  conf: { glyph: "::", color: colors.git.renamed },
  cfg: { glyph: "::", color: colors.git.renamed },
  env: { glyph: "::", color: colors.git.renamed },
  md: { glyph: "md", color: colors.info },
  mdx: { glyph: "md", color: colors.info },
  rst: { glyph: "md", color: colors.info },
  txt: { glyph: "md", color: colors.info },
  sh: { glyph: "sh", color: colors.success },
  bash: { glyph: "sh", color: colors.success },
  zsh: { glyph: "sh", color: colors.success },
  fish: { glyph: "sh", color: colors.success },
  ps1: { glyph: "sh", color: colors.success },
  html: { glyph: "<>", color: colors.warning },
  htm: { glyph: "<>", color: colors.warning },
  xml: { glyph: "<>", color: colors.warning },
  svg: { glyph: "<>", color: colors.warning },
  css: { glyph: "#", color: colors.info },
  scss: { glyph: "#", color: colors.info },
  sass: { glyph: "#", color: colors.info },
  less: { glyph: "#", color: colors.info },
  sql: { glyph: "db", color: colors.git.renamed },
  png: { glyph: "im", color: colors.git.renamed },
  jpg: { glyph: "im", color: colors.git.renamed },
  jpeg: { glyph: "im", color: colors.git.renamed },
  gif: { glyph: "im", color: colors.git.renamed },
  webp: { glyph: "im", color: colors.git.renamed },
  ico: { glyph: "im", color: colors.git.renamed },
  bmp: { glyph: "im", color: colors.git.renamed },
  avif: { glyph: "im", color: colors.git.renamed },
  lock: { glyph: "lk", color: colors.muted },
  patch: { glyph: "+-", color: colors.success },
  diff: { glyph: "+-", color: colors.success },
  zip: { glyph: "ar", color: colors.muted },
  tar: { glyph: "ar", color: colors.muted },
  gz: { glyph: "ar", color: colors.muted },
  bz2: { glyph: "ar", color: colors.muted },
  xz: { glyph: "ar", color: colors.muted },
  zst: { glyph: "ar", color: colors.muted },
  "7z": { glyph: "ar", color: colors.muted },
};

export function entryGlyph(name: string, kind: "directory" | "file" | "other"): FileGlyph {
  const lower = name.toLowerCase();
  if (kind === "directory") {
    return { glyph: "▸", color: MUTED_DIRS.has(lower) ? colors.subtle : colors.muted };
  }
  if (kind === "other") {
    return { glyph: "↗", color: colors.muted };
  }
  const exact = EXACT_FILES[lower];
  if (exact) return exact;
  if (lower.startsWith("dockerfile.")) return { glyph: "dk", color: colors.info };
  if (lower.startsWith(".env")) return { glyph: "::", color: colors.git.renamed };
  if (lower === "readme" || lower.startsWith("readme.")) return { glyph: "md", color: colors.info };
  if (lower.startsWith("license.")) return { glyph: "lc", color: colors.warning };
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = EXTENSIONS[lower.slice(dot + 1)];
    if (ext) return ext;
  }
  return { glyph: "·", color: colors.muted };
}
