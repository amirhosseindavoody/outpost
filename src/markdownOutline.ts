export type MarkdownHeading = {
  level: number;
  text: string;
  line: number;
};

const HEADING_LIMIT = 400;

function fenceOpen(line: string): { marker: "`" | "~"; count: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (!match?.[1]) return null;
  return { marker: match[1][0] as "`" | "~", count: match[1].length };
}

function fenceClose(line: string, fence: { marker: "`" | "~"; count: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!match?.[1]) return false;
  return match[1][0] === fence.marker && match[1].length >= fence.count;
}

function atxHeading(line: string): { level: number; text: string } | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
  if (!match?.[1]) return null;
  if (match[2] === undefined && !/^ {0,3}#{1,6}[ \t]*$/.test(line)) return null;
  const text = (match[2] ?? "").replace(/[ \t]+#+\s*$/, "").trim();
  return { level: match[1].length, text };
}

function setextLevel(line: string): 1 | 2 | null {
  if (/^ {0,3}={3,}[ \t]*$/.test(line)) return 1;
  if (/^ {0,3}-{3,}[ \t]*$/.test(line)) return 2;
  return null;
}

function breaksParagraph(line: string): boolean {
  if (/^ {4,}\S/.test(line) || /^\t/.test(line)) return true;
  if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) return true;
  if (/^ {0,3}[-*+][ \t]+/.test(line)) return true;
  if (/^ {0,3}\d{1,9}[.)][ \t]+/.test(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (/^ {0,3}\|/.test(line)) return true;
  return false;
}

/** How a line begins that can be more than a paragraph's: with a mark, a digit or an indent. This runs over a whole file at every key. */
const MARKED = /^(?: {0,3}[#=\-~`*_+>|\d]| {4}|\t)/;

export function markdownHeadings(source: string): MarkdownHeading[] {
  const lines = (source.includes("\r\n") ? source.replaceAll("\r\n", "\n") : source).split("\n");
  const headings: MarkdownHeading[] = [];
  let fence: { marker: "`" | "~"; count: number } | null = null;
  let paragraphStart: number | null = null;
  let paragraphText = "";

  const push = (heading: MarkdownHeading) => {
    if (headings.length < HEADING_LIMIT) headings.push(heading);
  };
  const endParagraph = () => {
    paragraphStart = null;
    paragraphText = "";
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const lineNo = index + 1;
    if (fence) {
      if (fenceClose(line, fence)) fence = null;
      endParagraph();
      continue;
    }
    if (!MARKED.test(line)) {
      const text = line.trim();
      if (text === "") {
        endParagraph();
      } else if (paragraphStart === null) {
        paragraphStart = lineNo;
        paragraphText = text;
      } else {
        paragraphText = `${paragraphText} ${text}`;
      }
      continue;
    }
    const opened = fenceOpen(line);
    if (opened) {
      fence = opened;
      endParagraph();
      continue;
    }
    const setext = setextLevel(line);
    if (setext && paragraphStart !== null) {
      push({ level: setext, text: paragraphText, line: paragraphStart });
      endParagraph();
      continue;
    }
    const atx = atxHeading(line);
    if (atx) {
      endParagraph();
      push({ level: atx.level, text: atx.text, line: lineNo });
      continue;
    }
    if (line.trim() === "" || breaksParagraph(line)) {
      endParagraph();
      continue;
    }
    const text = line.trim();
    if (paragraphStart === null) {
      paragraphStart = lineNo;
      paragraphText = text;
    } else {
      paragraphText = `${paragraphText} ${text}`;
    }
  }
  return headings;
}

export function activeHeadingIndex(headings: readonly MarkdownHeading[], line: number): number {
  let active = -1;
  for (let index = 0; index < headings.length; index++) {
    if ((headings[index]?.line ?? 0) <= line) active = index;
    else break;
  }
  return active;
}
