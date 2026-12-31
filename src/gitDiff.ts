import type { EditorBlock, EditorDecoration } from "nsh/base";

export type DiffComparisonMode = "head" | "unstaged" | "staged" | "commit";

export type DiffTabSpec = {
  path: string;
  mode: DiffComparisonMode;
  rev?: string;
  contextPath?: string | null;
};

export type LineChangeKind = "add" | "modify" | "delete";

export type LineHunk = {
  index: number;
  kind: LineChangeKind;
  oldStart0: number;
  oldCount: number;
  newStart0: number;
  newCount: number;
  oldTrailingNewline: boolean;
  newTrailingNewline: boolean;
  oldLines: string[];
  newLines: string[];
  contextBefore: string[];
  contextAfter: string[];
};

/** Two texts that share lines in so different an order that more of them than this must go or come show one large change. */
const MAX_CHANGES = 1_000;

export function isDiffTabId(id: string): boolean {
  return id.startsWith("diff:");
}

export function encodeDiffTabId(spec: DiffTabSpec): string {
  if (spec.mode === "head") return `diff:${spec.path}`;
  if (spec.mode === "unstaged") return `diff:unstaged:${spec.path}`;
  if (spec.mode === "staged") return `diff:staged:${spec.path}`;
  return `diff:commit:${spec.rev ?? "HEAD"}:${spec.path}`;
}

export function parseDiffTabId(id: string): DiffTabSpec | null {
  if (!id.startsWith("diff:")) return null;
  const rest = id.slice("diff:".length);
  if (rest.startsWith("unstaged:")) {
    const path = rest.slice("unstaged:".length);
    return path ? { path, mode: "unstaged" } : null;
  }
  if (rest.startsWith("staged:")) {
    const path = rest.slice("staged:".length);
    return path ? { path, mode: "staged" } : null;
  }
  if (rest.startsWith("commit:")) {
    const afterCommit = rest.slice("commit:".length);
    const sep = afterCommit.indexOf(":");
    if (sep <= 0) return null;
    const rev = afterCommit.slice(0, sep);
    const path = afterCommit.slice(sep + 1);
    return path ? { path, mode: "commit", rev } : null;
  }
  return rest ? { path: rest, mode: "head" } : null;
}

export function diffTabLabel(spec: DiffTabSpec): string {
  const file = spec.path.split("/").pop() || spec.path;
  if (spec.mode === "unstaged") return `${file} (Unstaged)`;
  if (spec.mode === "staged") return `${file} (Staged)`;
  if (spec.mode === "commit") return `${file} (${(spec.rev ?? "commit").slice(0, 7)})`;
  return `${file} (HEAD)`;
}

export function splitGitLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (!text) return { lines: [], trailingNewline: false };
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trailingNewline = normalized.endsWith("\n");
  const body = trailingNewline ? normalized.slice(0, -1) : normalized;
  return { lines: body.split("\n"), trailingNewline };
}

type RawOp = { kind: "eq" | "del" | "ins"; oldLine?: number; newLine?: number };

/**
 * How far one can get from the end of both lists with 0, 1, 2... lines deleted or
 * added (Myers' algorithm, from the end): `reach[d][(k + d) / 2]` is the most old
 * lines that `d` changes leave behind, where that is `k` more than the new lines.
 * The work grows with the changes and not with the lines between them. Null when
 * it would take more than MAX_CHANGES.
 */
function reachFromEnd(before: Int32Array, after: Int32Array): Int32Array[] | null {
  const oldCount = before.length;
  const newCount = after.length;
  const reach: Int32Array[] = [];
  for (let d = 0; d <= Math.min(MAX_CHANGES, oldCount + newCount); d++) {
    const row = new Int32Array(d + 1).fill(-1);
    const last = reach[d - 1];
    for (let at = Math.max(0, d - newCount); at <= d - Math.max(0, d - oldCount); at++) {
      const k = 2 * at - d;
      let x = 0;
      if (last) {
        const added = at < d ? last[at]! : -1;
        const deleted = at > 0 && last[at - 1]! >= 0 ? last[at - 1]! + 1 : -1;
        x = added > deleted ? added : deleted;
      }
      if (x < 0) continue;
      // Not past the start of either list.
      x = Math.min(x, oldCount, newCount + k);
      let y = x - k;
      while (x < oldCount && y < newCount && before[oldCount - 1 - x] === after[newCount - 1 - y]) {
        x++;
        y++;
      }
      row[at] = x;
      if (x === oldCount && y === newCount) {
        reach.push(row);
        return reach;
      }
    }
    reach.push(row);
  }
  return null;
}

/** Adds the shortest way from `oldLines` to `newLines`, which begin at line `start` of both files. */
function diffMiddle(ops: RawOp[], oldLines: string[], newLines: string[], start: number) {
  // Only lines that both have can stay. Numbers compare faster than lines.
  const ids = new Map<string, number>();
  const inOld = new Set(oldLines);
  for (const line of newLines) if (inOld.has(line) && !ids.has(line)) ids.set(line, ids.size);
  const shared = (lines: string[]) => lines.flatMap((line, at) => ids.has(line) ? [at] : []);
  const oldAt = shared(oldLines);
  const newAt = shared(newLines);
  const before = Int32Array.from(oldAt, (at) => ids.get(oldLines[at]!)!);
  const after = Int32Array.from(newAt, (at) => ids.get(newLines[at]!)!);
  const reach = reachFromEnd(before, after);

  let oldLine = 0;
  let newLine = 0;
  const changeUpTo = (oldEnd: number, newEnd: number) => {
    while (oldLine < oldEnd) ops.push({ kind: "del", oldLine: start + oldLine++ });
    while (newLine < newEnd) ops.push({ kind: "ins", newLine: start + newLine++ });
  };
  let left = reach ? reach.length - 1 : 0;
  for (let i = 0, j = 0; reach && i < before.length && j < after.length;) {
    if (before[i] === after[j]) {
      changeUpTo(oldAt[i++]!, newAt[j++]!);
      ops.push({ kind: "eq", oldLine: start + oldLine++, newLine: start + newLine++ });
      continue;
    }
    left--;
    // Without the old line, is the rest still that much shorter?
    const x = before.length - i - 1;
    const at = (x - (after.length - j) + left) / 2;
    if (at >= 0 && at <= left && reach[left]![at]! >= x) i++;
    else j++;
  }
  changeUpTo(oldLines.length, newLines.length);
}

function diffSequence(oldLines: string[], newLines: string[]): RawOp[] {
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const ops: RawOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ kind: "eq", oldLine: i, newLine: i });
  }

  const midOldLen = oldLines.length - prefix - suffix;
  const midNewLen = newLines.length - prefix - suffix;

  if (midOldLen === 0 && midNewLen === 0) {
    // Identical inside.
  } else {
    diffMiddle(ops, oldLines.slice(prefix, prefix + midOldLen), newLines.slice(prefix, prefix + midNewLen), prefix);
  }

  for (let k = 0; k < suffix; k++) {
    ops.push({
      kind: "eq",
      oldLine: oldLines.length - suffix + k,
      newLine: newLines.length - suffix + k,
    });
  }
  return ops;
}

export function computeLineHunks(oldText: string, newText: string, contextLines = 3): LineHunk[] {
  const oldParsed = splitGitLines(oldText);
  const newParsed = splitGitLines(newText);
  const ops = diffSequence(oldParsed.lines, newParsed.lines);

  const hunks: LineHunk[] = [];
  let i = 0;
  let oldCursor = 0;
  let newCursor = 0;
  while (i < ops.length) {
    if (ops[i].kind === "eq") {
      oldCursor++;
      newCursor++;
      i++;
      continue;
    }
    const oldStart0 = oldCursor;
    const newStart0 = newCursor;
    let oldCount = 0;
    let newCount = 0;
    while (i < ops.length && ops[i].kind !== "eq") {
      if (ops[i].kind === "del") {
        oldCount++;
        oldCursor++;
      } else {
        newCount++;
        newCursor++;
      }
      i++;
    }
    const beforeCount = Math.min(contextLines, oldStart0, newStart0);
    const contextBefore = oldParsed.lines.slice(oldStart0 - beforeCount, oldStart0);
    const availableAfter = Math.min(oldParsed.lines.length - oldCursor, newParsed.lines.length - newCursor);
    const afterCount = Math.min(contextLines, availableAfter);
    const contextAfter = oldParsed.lines.slice(oldCursor, oldCursor + afterCount);
    const kind: LineChangeKind =
      oldCount > 0 && newCount > 0 ? "modify" : oldCount > 0 ? "delete" : "add";
    hunks.push({
      index: hunks.length,
      kind,
      oldStart0,
      oldCount,
      newStart0,
      newCount,
      oldTrailingNewline: oldParsed.trailingNewline,
      newTrailingNewline: newParsed.trailingNewline,
      oldLines: oldParsed.lines.slice(oldStart0, oldStart0 + oldCount),
      newLines: newParsed.lines.slice(newStart0, newStart0 + newCount),
      contextBefore,
      contextAfter,
    });
  }
  return hunks;
}

export function buildPatchFromViewHunk(
  path: string,
  oldText: string,
  newText: string,
  hunk: { oldStart: number; oldLines: number; newStart: number; newLines: number },
  contextLines = 3,
): string {
  const oldParsed = splitGitLines(oldText);
  const newParsed = splitGitLines(newText);
  const oldStart = Math.max(0, hunk.oldStart);
  const newStart = Math.max(0, hunk.newStart);
  const oldCount = Math.max(0, hunk.oldLines);
  const newCount = Math.max(0, hunk.newLines);

  let before = 0;
  while (before < contextLines) {
    const oldIndex = oldStart - (before + 1);
    const newIndex = newStart - (before + 1);
    if (oldIndex < 0 || newIndex < 0) break;
    if (oldParsed.lines[oldIndex] !== newParsed.lines[newIndex]) break;
    before++;
  }
  let after = 0;
  while (after < contextLines) {
    const oldIndex = oldStart + oldCount + after;
    const newIndex = newStart + newCount + after;
    if (oldIndex >= oldParsed.lines.length || newIndex >= newParsed.lines.length) break;
    if (oldParsed.lines[oldIndex] !== newParsed.lines[newIndex]) break;
    after++;
  }

  const synthetic: LineHunk = {
    index: 0,
    kind: oldCount > 0 && newCount > 0 ? "modify" : oldCount > 0 ? "delete" : "add",
    oldStart0: oldStart,
    oldCount,
    newStart0: newStart,
    newCount,
    oldTrailingNewline: oldParsed.trailingNewline,
    newTrailingNewline: newParsed.trailingNewline,
    oldLines: oldParsed.lines.slice(oldStart, oldStart + oldCount),
    newLines: newParsed.lines.slice(newStart, newStart + newCount),
    contextBefore: oldParsed.lines.slice(oldStart - before, oldStart),
    contextAfter: oldParsed.lines.slice(oldStart + oldCount, oldStart + oldCount + after),
  };
  return buildSingleHunkPatch(path, synthetic);
}

export function buildSingleHunkPatch(path: string, hunk: LineHunk): string {
  const beforeLen = hunk.contextBefore.length;
  const afterLen = hunk.contextAfter.length;
  const totalOld = beforeLen + hunk.oldCount + afterLen;
  const totalNew = beforeLen + hunk.newCount + afterLen;
  const startOld1 = totalOld === 0 ? hunk.oldStart0 : hunk.oldStart0 - beforeLen + 1;
  const startNew1 = totalNew === 0 ? hunk.newStart0 : hunk.newStart0 - beforeLen + 1;

  const lines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${startOld1},${totalOld} +${startNew1},${totalNew} @@`,
  ];
  for (const line of hunk.contextBefore) lines.push(` ${line}`);
  for (let idx = 0; idx < hunk.oldLines.length; idx++) {
    lines.push(`-${hunk.oldLines[idx]}`);
    const isLastOld =
      idx === hunk.oldLines.length - 1
      && afterLen === 0
      && hunk.contextBefore.length + hunk.oldCount > 0;
    if (isLastOld && !hunk.oldTrailingNewline) {
      lines.push("\\ No newline at end of file");
    }
  }
  for (let idx = 0; idx < hunk.newLines.length; idx++) {
    lines.push(`+${hunk.newLines[idx]}`);
    const isLastNew =
      idx === hunk.newLines.length - 1
      && afterLen === 0
      && hunk.contextBefore.length + hunk.newCount > 0;
    if (isLastNew && !hunk.newTrailingNewline) {
      lines.push("\\ No newline at end of file");
    }
  }
  for (const line of hunk.contextAfter) lines.push(` ${line}`);
  return lines.join("\n") + "\n";
}

export function findMatchingLineHunk(
  hunks: LineHunk[],
  viewHunk: { index: number; oldStart: number; oldLines: number; newStart: number; newLines: number },
): LineHunk | null {
  const byRange = hunks.find((item) =>
    item.oldCount === viewHunk.oldLines
    && item.newCount === viewHunk.newLines
    && (
      item.oldStart0 === viewHunk.oldStart
      || item.oldStart0 + 1 === viewHunk.oldStart
      || item.newStart0 === viewHunk.newStart
      || item.newStart0 + 1 === viewHunk.newStart
    ));
  if (byRange) return byRange;
  return hunks[viewHunk.index] ?? null;
}

export function computeLiveGutterDecorations(
  baseText: string | null | undefined,
  workingText: string,
  palette: { added: string; modified: string; deleted: string; addedBg?: string },
): EditorDecoration[] {
  if (baseText === null || baseText === undefined || baseText === workingText) return [];
  const lineCount = splitGitLines(workingText).lines.length;
  const hunks = computeLineHunks(baseText, workingText, 0);
  const decorations: EditorDecoration[] = [];
  for (const hunk of hunks) {
    if (hunk.kind === "delete") {
      const targetLine = Math.min(hunk.newStart0, Math.max(0, lineCount - 1));
      decorations.push({
        range: { start: { line: targetLine, column: 0 }, end: { line: targetLine, column: 0 } },
        gutter: { placement: "lines", style: { backgroundColor: palette.deleted } },
        overviewRuler: { lane: "left", style: { backgroundColor: palette.deleted } },
      });
      continue;
    }
    const startLine = hunk.newStart0;
    const endLine = Math.max(startLine, hunk.newStart0 + hunk.newCount - 1);
    const barColor = hunk.kind === "add" ? palette.added : palette.modified;
    decorations.push({
      range: {
        start: { line: startLine, column: 0 },
        end: { line: endLine, column: 1 },
      },
      gutter: { placement: "lines", style: { backgroundColor: barColor } },
      overviewRuler: { lane: "left", style: { backgroundColor: barColor } },
    });
  }
  return decorations;
}

export function buildEditableSplitSpacers(
  oldText: string,
  newText: string,
  lineHeight: number,
  palette: {
    added: string;
    addedBg: string;
    deleted: string;
    deletedBg: string;
  },
): {
  oldBlocks: EditorBlock[];
  newBlocks: EditorBlock[];
  oldDecorations: EditorDecoration[];
  newDecorations: EditorDecoration[];
} {
  const oldLines = splitGitLines(oldText).lines;
  const newLines = splitGitLines(newText).lines;
  const hunks = computeLineHunks(oldText, newText, 0);
  const oldBlocks: EditorBlock[] = [];
  const newBlocks: EditorBlock[] = [];
  const oldDecorations: EditorDecoration[] = [];
  const newDecorations: EditorDecoration[] = [];

  for (const hunk of hunks) {
    if (hunk.oldCount > 0) {
      const start = hunk.oldStart0;
      const end = hunk.oldStart0 + hunk.oldCount - 1;
      oldDecorations.push({
        range: { start: { line: start, column: 0 }, end: { line: end, column: Math.max(1, oldLines[end]?.length ?? 1) } },
        lineStyle: { backgroundColor: palette.deletedBg },
        gutter: { placement: "lines", style: { backgroundColor: palette.deleted } },
        overviewRuler: { lane: "left", style: { backgroundColor: palette.deleted } },
      });
    }
    if (hunk.newCount > 0) {
      const start = hunk.newStart0;
      const end = hunk.newStart0 + hunk.newCount - 1;
      newDecorations.push({
        range: { start: { line: start, column: 0 }, end: { line: end, column: Math.max(1, newLines[end]?.length ?? 1) } },
        lineStyle: { backgroundColor: palette.addedBg },
        gutter: { placement: "lines", style: { backgroundColor: palette.added } },
        overviewRuler: { lane: "left", style: { backgroundColor: palette.added } },
      });
    }

    const delta = hunk.newCount - hunk.oldCount;
    if (delta > 0) {
      const anchor = hunk.oldCount === 0
        ? { line: Math.min(hunk.oldStart0, Math.max(0, oldLines.length - 1)), placement: hunk.oldStart0 < oldLines.length ? "above" as const : "below" as const }
        : { line: hunk.oldStart0 + hunk.oldCount - 1, placement: "below" as const };
      oldBlocks.push({
        id: `diff-pad-old-${hunk.index}`,
        line: Math.max(0, anchor.line),
        placement: anchor.placement,
        height: delta * lineHeight,
      });
    } else if (delta < 0) {
      const anchor = hunk.newCount === 0
        ? { line: Math.min(hunk.newStart0, Math.max(0, newLines.length - 1)), placement: hunk.newStart0 < newLines.length ? "above" as const : "below" as const }
        : { line: hunk.newStart0 + hunk.newCount - 1, placement: "below" as const };
      newBlocks.push({
        id: `diff-pad-new-${hunk.index}`,
        line: Math.max(0, anchor.line),
        placement: anchor.placement,
        height: (-delta) * lineHeight,
      });
    }
  }

  return { oldBlocks, newBlocks, oldDecorations, newDecorations };
}
