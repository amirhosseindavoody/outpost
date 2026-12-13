export type FileGlyph = { glyph: string; color: string };

const MUTED_DIRS = new Set(["target", "node_modules", "dist", "build", "vendor", ".cargo", "__pycache__", ".venv"]);

const EXACT_FILES: Record<string, FileGlyph> = {
  dockerfile: { glyph: "dk", color: "#7ec4f6" },
  containerfile: { glyph: "dk", color: "#7ec4f6" },
  makefile: { glyph: "mk", color: "#d5a6bd" },
  justfile: { glyph: "mk", color: "#d5a6bd" },
  "cmakelists.txt": { glyph: "mk", color: "#d5a6bd" },
  license: { glyph: "lc", color: "#e8c479" },
  licence: { glyph: "lc", color: "#e8c479" },
  copying: { glyph: "lc", color: "#e8c479" },
  ".gitignore": { glyph: "cf", color: "#a4b3c4" },
  ".gitattributes": { glyph: "cf", color: "#a4b3c4" },
  ".gitmodules": { glyph: "cf", color: "#a4b3c4" },
  ".editorconfig": { glyph: "cf", color: "#a4b3c4" },
  "cargo.lock": { glyph: "lk", color: "#a4b3c4" },
  "package-lock.json": { glyph: "lk", color: "#a4b3c4" },
  "pnpm-lock.yaml": { glyph: "lk", color: "#a4b3c4" },
  "yarn.lock": { glyph: "lk", color: "#a4b3c4" },
  "bun.lock": { glyph: "lk", color: "#a4b3c4" },
  "poetry.lock": { glyph: "lk", color: "#a4b3c4" },
  "uv.lock": { glyph: "lk", color: "#a4b3c4" },
};

const EXTENSIONS: Record<string, FileGlyph> = {
  rs: { glyph: "rs", color: "#f29d79" },
  ts: { glyph: "ts", color: "#7ec4f6" },
  tsx: { glyph: "ts", color: "#7ec4f6" },
  mts: { glyph: "ts", color: "#7ec4f6" },
  cts: { glyph: "ts", color: "#7ec4f6" },
  js: { glyph: "js", color: "#e8c479" },
  jsx: { glyph: "js", color: "#e8c479" },
  mjs: { glyph: "js", color: "#e8c479" },
  cjs: { glyph: "js", color: "#e8c479" },
  py: { glyph: "py", color: "#e8c479" },
  pyi: { glyph: "py", color: "#e8c479" },
  pyw: { glyph: "py", color: "#e8c479" },
  go: { glyph: "go", color: "#7ed6df" },
  c: { glyph: "c", color: "#7ec4f6" },
  h: { glyph: "c", color: "#7ec4f6" },
  cc: { glyph: "c+", color: "#7ec4f6" },
  cpp: { glyph: "c+", color: "#7ec4f6" },
  cxx: { glyph: "c+", color: "#7ec4f6" },
  hh: { glyph: "c+", color: "#7ec4f6" },
  hpp: { glyph: "c+", color: "#7ec4f6" },
  hxx: { glyph: "c+", color: "#7ec4f6" },
  java: { glyph: "jv", color: "#f29d79" },
  kt: { glyph: "jv", color: "#f29d79" },
  kts: { glyph: "jv", color: "#f29d79" },
  scala: { glyph: "jv", color: "#f29d79" },
  rb: { glyph: "rb", color: "#f28b82" },
  php: { glyph: "ph", color: "#b6a4f2" },
  swift: { glyph: "sw", color: "#f29d79" },
  zig: { glyph: "zg", color: "#e8c479" },
  lua: { glyph: "lu", color: "#7ec4f6" },
  json: { glyph: "{}", color: "#e8c479" },
  jsonc: { glyph: "{}", color: "#e8c479" },
  json5: { glyph: "{}", color: "#e8c479" },
  toml: { glyph: "::", color: "#b6a4f2" },
  yaml: { glyph: "::", color: "#b6a4f2" },
  yml: { glyph: "::", color: "#b6a4f2" },
  ini: { glyph: "::", color: "#b6a4f2" },
  conf: { glyph: "::", color: "#b6a4f2" },
  cfg: { glyph: "::", color: "#b6a4f2" },
  env: { glyph: "::", color: "#b6a4f2" },
  md: { glyph: "md", color: "#7ec4f6" },
  mdx: { glyph: "md", color: "#7ec4f6" },
  rst: { glyph: "md", color: "#7ec4f6" },
  txt: { glyph: "md", color: "#7ec4f6" },
  sh: { glyph: "sh", color: "#8be0c2" },
  bash: { glyph: "sh", color: "#8be0c2" },
  zsh: { glyph: "sh", color: "#8be0c2" },
  fish: { glyph: "sh", color: "#8be0c2" },
  ps1: { glyph: "sh", color: "#8be0c2" },
  html: { glyph: "<>", color: "#f29d79" },
  htm: { glyph: "<>", color: "#f29d79" },
  xml: { glyph: "<>", color: "#f29d79" },
  svg: { glyph: "<>", color: "#f29d79" },
  css: { glyph: "#", color: "#7ec4f6" },
  scss: { glyph: "#", color: "#7ec4f6" },
  sass: { glyph: "#", color: "#7ec4f6" },
  less: { glyph: "#", color: "#7ec4f6" },
  sql: { glyph: "db", color: "#b6a4f2" },
  png: { glyph: "im", color: "#d5a6bd" },
  jpg: { glyph: "im", color: "#d5a6bd" },
  jpeg: { glyph: "im", color: "#d5a6bd" },
  gif: { glyph: "im", color: "#d5a6bd" },
  webp: { glyph: "im", color: "#d5a6bd" },
  ico: { glyph: "im", color: "#d5a6bd" },
  bmp: { glyph: "im", color: "#d5a6bd" },
  avif: { glyph: "im", color: "#d5a6bd" },
  lock: { glyph: "lk", color: "#a4b3c4" },
  patch: { glyph: "+-", color: "#8be0c2" },
  diff: { glyph: "+-", color: "#8be0c2" },
  zip: { glyph: "ar", color: "#a4b3c4" },
  tar: { glyph: "ar", color: "#a4b3c4" },
  gz: { glyph: "ar", color: "#a4b3c4" },
  bz2: { glyph: "ar", color: "#a4b3c4" },
  xz: { glyph: "ar", color: "#a4b3c4" },
  zst: { glyph: "ar", color: "#a4b3c4" },
  "7z": { glyph: "ar", color: "#a4b3c4" },
};

export function entryGlyph(name: string, kind: "directory" | "file" | "other"): FileGlyph {
  const lower = name.toLowerCase();
  if (kind === "directory") {
    return { glyph: "▸", color: MUTED_DIRS.has(lower) ? "#768799" : "#8be0c2" };
  }
  if (kind === "other") {
    return { glyph: "↗", color: "#a4b3c4" };
  }
  const exact = EXACT_FILES[lower];
  if (exact) return exact;
  if (lower.startsWith("dockerfile.")) return { glyph: "dk", color: "#7ec4f6" };
  if (lower.startsWith(".env")) return { glyph: "::", color: "#b6a4f2" };
  if (lower === "readme" || lower.startsWith("readme.")) return { glyph: "md", color: "#7ec4f6" };
  if (lower.startsWith("license.")) return { glyph: "lc", color: "#e8c479" };
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = EXTENSIONS[lower.slice(dot + 1)];
    if (ext) return ext;
  }
  return { glyph: "·", color: "#a4b3c4" };
}
