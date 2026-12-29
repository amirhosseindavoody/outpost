// The opener registry: every way outpost can show a file, and the rule that
// picks one. Opening anything (the explorer, quick open, a terminal link,
// `outpost open`, an agent's tool call, a search result) asks this registry
// which opener to use instead of each place deciding for itself.
//
// An opener matches a resource by its extension, a glob, its sniffed kind and
// its size. When several match, a setting such as
// `"openers": { "*.csv": "dev.outpost.table" }` wins (the user's client.json,
// then the workspace's .outpost/settings.json), then the highest priority.
// "Open With…" lists every opener that matches.

import { matchesGlob } from "../languages";
import { isPlainObject } from "../settings";
import type { IconName } from "../Icon";

/** What a file holds, as far as anyone has looked. */
export type ResourceKind = "text" | "image" | "archive" | "binary" | "unknown";

export type Resource = {
  /** Workspace-relative path, or a virtual one such as `untitled:1`. */
  path: string;
  /** Size in bytes when known. */
  size?: number;
  kind?: ResourceKind;
  /** Text that holds terminal escape codes (colors from a build log). */
  escapes?: boolean;
};

export type OpenerMatch = {
  /** Lower-case extensions without the dot (`csv`, `tar.gz`). */
  extensions?: readonly string[];
  /** Globs on the file name (`Dockerfile*`). */
  globs?: readonly string[];
  kinds?: readonly ResourceKind[];
  /** Matches only when the size is known and at least this many bytes. */
  minSize?: number;
  /** Matches when the size is unknown or below this many bytes. */
  maxSize?: number;
  /** Path prefixes before `:` (`untitled`); a plain path has none. */
  schemes?: readonly string[];
  /** Matches only text known to hold terminal escape codes. */
  escapes?: boolean;
};

export type Opener = {
  id: string;
  label: string;
  detail?: string;
  icon?: IconName;
  /** Higher wins among matches. The text editor is 0. */
  priority: number;
  match: OpenerMatch;
};

/** Openers that show a preview beside the text, which stays the file's own tab. */
export const isPreviewOpener = (id: string | undefined) => id === MARKDOWN_OPENER || id === LATEX_OPENER;

/** Whether the eye and Mod+Shift+M show a preview of this file. */
export const isPreviewable = (path: string) => extensionsOf(path).some((ext) => [...MARKDOWN_EXTENSIONS, ...LATEX_EXTENSIONS].includes(ext));

/** The size the daemon keeps a file in one buffer up to (1 MiB). */
export const LARGE_FILE_BYTES = 1024 * 1024;

export const EDITOR_OPENER = "dev.outpost.editor";
export const MARKDOWN_OPENER = "dev.outpost.markdown";
export const LARGE_OPENER = "dev.outpost.large";
export const IMAGE_OPENER = "dev.outpost.image";
export const TABLE_OPENER = "dev.outpost.table";
export const HEX_OPENER = "dev.outpost.hex";
export const ANSI_OPENER = "dev.outpost.ansi";
export const ARCHIVE_OPENER = "dev.outpost.archive";
export const PDF_OPENER = "dev.outpost.pdf";
export const WORD_OPENER = "dev.outpost.word";
export const SHEET_OPENER = "dev.outpost.sheet";
export const LATEX_OPENER = "dev.outpost.latex";

/** Archives the daemon can list and read without extracting. */
export const BROWSABLE_ARCHIVES = ["zip", "jar", "whl", "apk", "vsix", "nupkg", "epub", "tar", "tar.gz", "tgz"];

/** Openers that show a file in a viewer tab instead of a text buffer. */
export const VIEWER_OPENERS: readonly string[] = [IMAGE_OPENER, TABLE_OPENER, HEX_OPENER, ANSI_OPENER, ARCHIVE_OPENER, PDF_OPENER, WORD_OPENER, SHEET_OPENER];

/** A viewer tab's path: `view:` and the file's path. Viewer tabs hold no
 * daemon buffer, so the editor leaves them out of buffer sync. */
export const VIEWER_PREFIX = "view:";

export function viewerPath(path: string): string {
  return VIEWER_PREFIX + path;
}

export function isViewerPath(path: string): boolean {
  return path.startsWith(VIEWER_PREFIX);
}

/** The file a viewer tab shows. */
export function viewerTarget(path: string): string {
  return isViewerPath(path) ? path.slice(VIEWER_PREFIX.length) : path;
}

const LATEX_EXTENSIONS = ["tex", "ltx"];
const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx"];

export const BUILT_IN_OPENERS: readonly Opener[] = [
  {
    id: EDITOR_OPENER,
    label: "Text editor",
    detail: "Edit the file with language tools",
    icon: "code",
    priority: 0,
    match: { kinds: ["text", "unknown"], maxSize: LARGE_FILE_BYTES },
  },
  {
    id: MARKDOWN_OPENER,
    label: "Markdown preview",
    detail: "Show the rendered document",
    icon: "eye",
    priority: -10,
    match: { extensions: MARKDOWN_EXTENSIONS, kinds: ["text", "unknown"], maxSize: LARGE_FILE_BYTES },
  },
  {
    id: LATEX_OPENER,
    label: "LaTeX preview",
    detail: "Typeset the document on the workspace's host",
    icon: "eye",
    priority: -10,
    match: { extensions: LATEX_EXTENSIONS, kinds: ["text", "unknown"], maxSize: LARGE_FILE_BYTES },
  },
  {
    id: PDF_OPENER,
    label: "PDF",
    detail: "Its pages, drawn on the workspace's host",
    icon: "file-text",
    priority: 70,
    match: { extensions: ["pdf"], kinds: ["binary", "unknown"] },
  },
  {
    id: WORD_OPENER,
    label: "Word document",
    detail: "Its text, tables and pictures",
    icon: "file-text",
    priority: 70,
    match: { extensions: ["docx", "docm", "dotx"], kinds: ["archive", "binary", "unknown"] },
  },
  {
    id: SHEET_OPENER,
    label: "Spreadsheet",
    detail: "Its sheets, a page of rows at a time",
    icon: "rows-2",
    priority: 70,
    match: { extensions: ["xlsx", "xlsm", "xlsb", "xls", "ods"], kinds: ["archive", "binary", "unknown"] },
  },
  {
    id: LARGE_OPENER,
    label: "Large file view",
    detail: "Read and edit a window of the file at a time",
    icon: "rows-2",
    priority: 50,
    match: { kinds: ["text", "unknown"], minSize: LARGE_FILE_BYTES },
  },
  {
    id: TABLE_OPENER,
    label: "Table",
    detail: "Rows and columns, a page at a time",
    icon: "rows-2",
    priority: 60,
    match: { extensions: ["csv", "tsv", "tab", "psv"], kinds: ["text", "unknown"] },
  },
  {
    id: ANSI_OPENER,
    label: "Colored output",
    detail: "Terminal colors drawn, other escape codes left out",
    icon: "terminal",
    // Above the editor and the large-file view, below a table: a log with colors reads best this way.
    priority: 55,
    match: { kinds: ["text"], escapes: true },
  },
  {
    id: ARCHIVE_OPENER,
    label: "Archive",
    detail: "Browse the files inside as a folder",
    icon: "package",
    priority: 70,
    match: { extensions: BROWSABLE_ARCHIVES, kinds: ["archive", "binary", "unknown"] },
  },
  {
    id: IMAGE_OPENER,
    label: "Image",
    detail: "Show the picture",
    icon: "eye",
    priority: 70,
    match: { kinds: ["image"] },
  },
  {
    id: HEX_OPENER,
    label: "Hex",
    detail: "Bytes as hex and ASCII",
    icon: "code",
    // Any file can be shown as hex; for text it is only an Open With choice.
    priority: -50,
    match: { kinds: ["text", "unknown", "image", "archive", "binary"] },
  },
];

/** The file name of a path. */
export function fileName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name || path;
}

/** Every extension of a name, longest first: `a.tar.gz` → `tar.gz`, `gz`. */
export function extensionsOf(path: string): string[] {
  const parts = fileName(path).toLowerCase().split(".");
  if (parts.length < 2) return [];
  const rest = parts[0] === "" ? parts.slice(2) : parts.slice(1);
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) out.push(rest.slice(i).join("."));
  return out.filter(Boolean);
}

function schemeOf(path: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):(?!\/\/|\\)/i.exec(path);
  // A Windows drive letter (C:) is not a scheme.
  if (!match || match[1]!.length < 2) return null;
  return match[1]!.toLowerCase();
}

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"];
const ARCHIVE_EXTENSIONS = ["zip", "tar", "tar.gz", "tgz", "tar.bz2", "tar.xz", "gz", "7z", "rar", "jar"];
const BINARY_EXTENSIONS = ["bin", "exe", "dll", "so", "dylib", "o", "a", "class", "wasm", "pdf", "docx", "docm", "dotx", "xlsx", "xlsm", "xlsb", "xls", "ods", "woff", "woff2", "ttf", "otf", "sqlite", "db", "pyc"];

/** A guess from the name alone, for when nothing has looked inside. */
export function guessKind(path: string): ResourceKind {
  const exts = extensionsOf(path);
  if (exts.some((ext) => IMAGE_EXTENSIONS.includes(ext))) return "image";
  if (exts.some((ext) => ARCHIVE_EXTENSIONS.includes(ext))) return "archive";
  if (exts.some((ext) => BINARY_EXTENSIONS.includes(ext))) return "binary";
  return "unknown";
}

/** Whether `opener` can show `resource`. */
export function openerMatches(opener: Opener, resource: Resource): boolean {
  const rule = opener.match;
  const scheme = schemeOf(resource.path);
  if (rule.schemes ? !scheme || !rule.schemes.includes(scheme) : scheme !== null && scheme !== "untitled") return false;
  const kind = resource.kind ?? guessKind(resource.path);
  if (rule.kinds && !rule.kinds.includes(kind)) return false;
  if (rule.escapes && !resource.escapes) return false;
  if (rule.minSize !== undefined && (resource.size === undefined || resource.size < rule.minSize)) return false;
  if (rule.maxSize !== undefined && resource.size !== undefined && resource.size >= rule.maxSize) return false;
  const exts = extensionsOf(resource.path);
  const name = fileName(resource.path).toLowerCase();
  const byExtension = rule.extensions ? exts.some((ext) => rule.extensions!.includes(ext)) : null;
  const byGlob = rule.globs ? rule.globs.some((glob) => matchesGlob(name, glob.toLowerCase())) : null;
  if (byExtension === null && byGlob === null) return true;
  return byExtension === true || byGlob === true;
}

/** Opener ids chosen by setting, by file pattern: the user's over the workspace's. */
export type OpenerOverrides = Record<string, string>;

function overridesFrom(root: Record<string, unknown>): OpenerOverrides {
  const value = root.openers;
  if (!isPlainObject(value)) return {};
  const out: OpenerOverrides = {};
  for (const [pattern, id] of Object.entries(value)) {
    if (typeof id === "string" && pattern.trim() && id.trim()) out[pattern.trim()] = id.trim();
  }
  return out;
}

/** The `openers` settings: workspace first, then the client's over it. */
export function parseOpenerOverrides(client: Record<string, unknown>, workspace: Record<string, unknown>): OpenerOverrides {
  return { ...overridesFrom(workspace), ...overridesFrom(client) };
}

/** The opener a setting names for `path`: an exact name first, then the
 * longest matching glob. */
export function overrideFor(path: string, overrides: OpenerOverrides): string | undefined {
  const name = fileName(path).toLowerCase();
  let best: { id: string; score: number } | undefined;
  for (const [pattern, id] of Object.entries(overrides)) {
    const lower = pattern.toLowerCase();
    if (lower === name || lower === path.toLowerCase()) return id;
    const target = lower.includes("/") ? path.toLowerCase() : name;
    if (!matchesGlob(target, lower)) continue;
    if (!best || pattern.length > best.score) best = { id, score: pattern.length };
  }
  return best?.id;
}

/** Every opener that can show `resource`, the one to use first. */
export function rankOpeners(resource: Resource, openers: readonly Opener[] = BUILT_IN_OPENERS, overrides: OpenerOverrides = {}): Opener[] {
  const matching = openers.filter((opener) => openerMatches(opener, resource));
  const chosen = overrideFor(resource.path, overrides);
  return matching
    .map((opener, index) => ({ opener, index }))
    .sort((a, b) => {
      const ao = a.opener.id === chosen ? 1 : 0;
      const bo = b.opener.id === chosen ? 1 : 0;
      if (ao !== bo) return bo - ao;
      if (a.opener.priority !== b.opener.priority) return b.opener.priority - a.opener.priority;
      return a.index - b.index;
    })
    .map((entry) => entry.opener);
}

/** The opener to use for `resource`, or null when none can show it. */
export function chooseOpener(resource: Resource, openers: readonly Opener[] = BUILT_IN_OPENERS, overrides: OpenerOverrides = {}): Opener | null {
  return rankOpeners(resource, openers, overrides)[0] ?? null;
}

/** What a failed buffer open says about the file, until the daemon can stat
 * it: a file over the buffer limit, or one with bytes that are not text.
 * This is the only place that reads those messages. */
export function resourceFromOpenError(path: string, message: string): Resource | null {
  if (message.includes("larger than 1 MiB")) return { path, size: LARGE_FILE_BYTES + 1, kind: "text" };
  if (/binary files cannot be viewed|NUL byte|not valid UTF-8/i.test(message)) return { path, kind: "binary" };
  return null;
}

/** Opener ids from packages start with this: `pkg:<package>/<kind>`, the kind that opens the file. */
export const PACKAGE_OPENER_PREFIX = "pkg:";

export function isPackageOpener(id: string): boolean {
  return id.startsWith(PACKAGE_OPENER_PREFIX);
}

/** The package kind a package opener starts. */
export function packageOpenerKind(id: string): string {
  return id.slice(PACKAGE_OPENER_PREFIX.length);
}

/** Openers for package kinds with `opens`, each opening a file in a new
 * block of that kind. Extensions are matched like a built-in by name. */
export function packageOpeners(
  items: ReadonlyArray<{ kind: string; title: string; packageName: string; opens: { extensions: readonly string[]; globs: readonly string[]; priority: number } }>,
): Opener[] {
  return items.map(({ kind, title, packageName, opens }) => {
    const match: OpenerMatch = {};
    const extensions = opens.extensions.map((ext) => ext.replace(/^\./, "").toLowerCase()).filter(Boolean);
    if (extensions.length) match.extensions = extensions;
    if (opens.globs.length) match.globs = opens.globs;
    return {
      id: `${PACKAGE_OPENER_PREFIX}${kind}`,
      label: title,
      detail: packageName,
      icon: "package",
      priority: opens.priority,
      match,
    };
  });
}
