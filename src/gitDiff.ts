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

const MAX_LCS_CELLS = 2_500_000;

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

  const midOldStart = prefix;
  const midNewStart = prefix;
  const midOldLen = oldLines.length - prefix - suffix;
  const midNewLen = newLines.length - prefix - suffix;

  if (midOldLen === 0 && midNewLen === 0) {
    // Identical inside.
  } else if (midOldLen * midNewLen > MAX_LCS_CELLS) {
    for (let i = 0; i < midOldLen; i++) {
      ops.push({ kind: "del", oldLine: midOldStart + i });
    }
    for (let j = 0; j < midNewLen; j++) {
      ops.push({ kind: "ins", newLine: midNewStart + j });
    }
  } else {
    const cols = midNewLen + 1;
    const dp = new Int32Array((midOldLen + 1) * cols);
    for (let i = midOldLen - 1; i >= 0; i--) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      const aLine = oldLines[midOldStart + i];
      for (let j = midNewLen - 1; j >= 0; j--) {
        if (aLine === newLines[midNewStart + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midOldLen && j < midNewLen) {
      if (oldLines[midOldStart + i] === newLines[midNewStart + j]) {
        ops.push({ kind: "eq", oldLine: midOldStart + i, newLine: midNewStart + j });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        ops.push({ kind: "del", oldLine: midOldStart + i });
        i++;
      } else {
        ops.push({ kind: "ins", newLine: midNewStart + j });
        j++;
      }
    }
    while (i < midOldLen) {
      ops.push({ kind: "del", oldLine: midOldStart + i });
      i++;
    }
    while (j < midNewLen) {
      ops.push({ kind: "ins", newLine: midNewStart + j });
      j++;
    }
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
