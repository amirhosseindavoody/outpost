// How a file is indented, for the status bar: read from its own lines.

export type Indentation = { kind: "tabs" } | { kind: "spaces"; size: number };

/** Tabs or spaces, and how many spaces a level takes; null when no line is indented. */
export function detectIndentation(text: string, maxLines = 1000): Indentation | null {
  let tabs = 0;
  const steps = new Map<number, number>();
  let previous = 0;
  let from = 0;
  for (let count = 0; count < maxLines && from < text.length; count++) {
    let end = text.indexOf("\n", from);
    if (end < 0) end = text.length;
    let at = from;
    if (text[at] === "\t") {
      tabs++;
    } else {
      while (at < end && text[at] === " ") at++;
      // A blank line says nothing about the indentation around it.
      if (at < end && text[at] !== "\r") {
        const width = at - from;
        const step = Math.abs(width - previous);
        if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
        previous = width;
      }
    }
    from = end + 1;
  }
  const best = [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (!best) return tabs ? { kind: "tabs" } : null;
  return tabs > best[1] ? { kind: "tabs" } : { kind: "spaces", size: best[0] };
}

/** The number of characters between two places in a text (lines and columns from 0). */
export function selectedLength(text: string, a: { line: number; column: number }, b: { line: number; column: number }): number {
  const offset = (place: { line: number; column: number }) => {
    let at = 0;
    for (let line = 0; line < place.line; line++) {
      const next = text.indexOf("\n", at);
      if (next < 0) return text.length;
      at = next + 1;
    }
    return Math.min(text.length, at + place.column);
  };
  return Math.abs(offset(a) - offset(b));
}
