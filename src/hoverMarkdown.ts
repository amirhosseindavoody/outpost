export type HoverSpan = { text: string; code?: boolean };

export type HoverBlock =
  | { kind: "paragraph"; spans: HoverSpan[] }
  | { kind: "code"; text: string; language?: string }
  | { kind: "rule" };

const ESCAPABLE = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

function isThematicBreak(line: string): boolean {
  return /^ {0,3}(?:-[ \t]*){3,}[ \t]*$/.test(line);
}

function openFence(line: string): { marker: "`" | "~"; count: number; info: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match?.[1]) return null;
  const marker = match[1][0] as "`" | "~";
  const info = (match[2] ?? "").trim();
  if (marker === "`" && info.includes("`")) return null;
  return { marker, count: match[1].length, info };
}

function closesFence(line: string, fence: { marker: "`" | "~"; count: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match?.[1]) return false;
  return match[1][0] === fence.marker && match[1].length >= fence.count;
}

function pushSpan(spans: HoverSpan[], text: string, code: boolean) {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && Boolean(last.code) === code) last.text += text;
  else if (code) spans.push({ text, code: true });
  else spans.push({ text });
}

/** Inline code spans and backslash escapes. Code spans keep their contents literal. */
function parseInline(text: string): HoverSpan[] {
  const spans: HoverSpan[] = [];
  let plain = "";
  let i = 0;
  const flushPlain = () => {
    pushSpan(spans, plain, false);
    plain = "";
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      const next = text[i + 1];
      if (next && ESCAPABLE.includes(next)) {
        plain += next;
        i += 2;
        continue;
      }
    }
    if (ch === "`") {
      let count = 0;
      while (text[i + count] === "`") count++;
      const closer = "`".repeat(count);
      let end = text.indexOf(closer, i + count);
      while (end !== -1 && text[end + count] === "`") end = text.indexOf(closer, end + 1);
      if (end !== -1) {
        flushPlain();
        let inner = text.slice(i + count, end).replace(/\r?\n/g, " ");
        if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim()) {
          inner = inner.slice(1, -1);
        }
        pushSpan(spans, inner, true);
        i = end + count;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  flushPlain();
  return spans;
}

/**
 * Hover Markdown from a language server: fenced code, a `---` rule, paragraphs,
 * inline code, and backslash escapes. Diagnostics and docs stay in source order.
 */
export function parseHoverMarkdown(source: string): HoverBlock[] {
  const lines = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const blocks: HoverBlock[] = [];
  const paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const spans = parseInline(paragraph.join("\n"));
    paragraph.length = 0;
    if (!spans.some((span) => span.text.trim())) return;
    blocks.push({ kind: "paragraph", spans });
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fence = openFence(line);
    if (fence) {
      flushParagraph();
      const body: string[] = [];
      index++;
      while (index < lines.length && !closesFence(lines[index] ?? "", fence)) {
        body.push(lines[index] ?? "");
        index++;
      }
      const language = fence.info.split(/\s+/)[0];
      blocks.push(language ? { kind: "code", text: body.join("\n"), language } : { kind: "code", text: body.join("\n") });
      continue;
    }
    if (isThematicBreak(line)) {
      flushParagraph();
      blocks.push({ kind: "rule" });
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  return blocks;
}
