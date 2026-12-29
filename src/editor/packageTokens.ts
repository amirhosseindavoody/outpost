// Colors for languages that packages add. A language lists rules, each a
// pattern and the kind of token it colors; the leftmost match wins, and of
// two at one place the rule listed first, as in most highlighters. A pattern
// may span lines, which is how a block comment is written.
import type { EditorDecoration } from "nsh/base";
import { addedLanguageFor, type LanguageContext } from "../languages";
import { lineStarts, positionAt, type PackageLanguage, type PackageToken } from "../packages";

/** Longer files stay plain, as built-in highlighting leaves very large ones. */
const LONGEST = 512 * 1024;
const MOST = 20_000;

type Scanner = { regex: RegExp; tokens: PackageToken["token"][] };

const scanners = new WeakMap<readonly PackageToken[], Scanner | null>();

/** One pattern of every rule, so the text is read once. */
function scannerFor(rules: readonly PackageToken[]): Scanner | null {
  const known = scanners.get(rules);
  if (known !== undefined) return known;
  const parts: string[] = [];
  const tokens: Scanner["tokens"] = [];
  for (const rule of rules) {
    try {
      new RegExp(rule.match, "m");
    } catch {
      continue; // One bad rule leaves the others.
    }
    parts.push(`(?<t${tokens.length}>${rule.match})`);
    tokens.push(rule.token);
  }
  let scanner: Scanner | null = null;
  try {
    if (parts.length) scanner = { regex: new RegExp(parts.join("|"), "gm"), tokens };
  } catch {
    // Two rules with the same group name can't share a pattern.
  }
  scanners.set(rules, scanner);
  return scanner;
}

export function tokenDecorations(text: string, rules: readonly PackageToken[]): EditorDecoration[] {
  const scanner = text.length <= LONGEST ? scannerFor(rules) : null;
  if (!scanner) return [];
  const starts = lineStarts(text);
  const decorations: EditorDecoration[] = [];
  for (const match of text.matchAll(scanner.regex)) {
    if (!match[0]) continue;
    const token = scanner.tokens.find((_, index) => match.groups?.[`t${index}`] !== undefined);
    if (!token) continue;
    decorations.push({
      range: { start: positionAt(starts, match.index), end: positionAt(starts, match.index + match[0].length) },
      token,
    });
    if (decorations.length >= MOST) break;
  }
  return decorations;
}

/** The decorations of files in added languages, kept until a file's text or language changes. */
export function packageTokens(context: () => LanguageContext) {
  const last = new Map<string, { text: string; rules: readonly PackageToken[]; decorations: EditorDecoration[] }>();
  return (path: string, text: string): EditorDecoration[] => {
    const language = addedLanguageFor(path, context()) as PackageLanguage | undefined;
    const rules = language?.tokens;
    if (!rules?.length) {
      last.delete(path);
      return [];
    }
    const kept = last.get(path);
    if (kept?.text === text && kept.rules === rules) return kept.decorations;
    const decorations = tokenDecorations(text, rules);
    last.set(path, { text, rules, decorations });
    return decorations;
  };
}
