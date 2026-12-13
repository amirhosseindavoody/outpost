import type { EditorDecoration } from "nsh/base";

/** Build UTF-16 ranges for common log fields. */
export function logDecorations(path: string, text: string): EditorDecoration[] {
  if (!/\.log(?:\.\d+)?$/i.test(path)) return [];
  const decorations: EditorDecoration[] = [];
  const patterns = [
    { pattern: /\b(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|CRITICAL)\b/gi, className: "text-amber-400" },
    { pattern: /\b\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)?/g, className: "text-cyan-400" },
    { pattern: /(?:\.{0,2}\/|[A-Za-z]:\\)[^\s"'<>|]+/g, className: "text-green-400" },
  ];
  for (const [line, content] of text.split("\n").entries()) {
    for (const { pattern, className } of patterns) {
      pattern.lastIndex = 0;
      for (const match of content.matchAll(pattern)) {
        const column = match.index;
        decorations.push({ range: { start: { line, column }, end: { line, column: column + match[0].length } }, class: className });
      }
    }
  }
  return decorations;
}
