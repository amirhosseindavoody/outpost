import type { EditorDecoration } from "nsh/base";
import { computeLineHunks } from "./gitDiff";

export type ConflictChoice = "current" | "incoming" | "both" | "base";

export type MergeConflict = {
  index: number;
  startLine: number;
  baseLine: number | null;
  separatorLine: number;
  endLine: number;
  currentLabel: string;
  baseLabel: string | null;
  incomingLabel: string;
  currentText: string;
  baseText: string | null;
  incomingText: string;
};

export function isConflictedGitEntry(entry: { staged: string; unstaged: string }): boolean {
  return entry.staged === "U"
    || entry.unstaged === "U"
    || (entry.staged === "A" && entry.unstaged === "A")
    || (entry.staged === "D" && entry.unstaged === "D");
}

export function parseMergeConflicts(text: string): MergeConflict[] {
  if (!text.includes("<<<<<<<")) return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const conflicts: MergeConflict[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.startsWith("<<<<<<<")) {
      i++;
      continue;
    }
    const startLine = i;
    const currentLabel = line.slice(7).trim() || "Current";
    let baseLine: number | null = null;
    let baseLabel: string | null = null;
    let separatorLine = -1;
    let endLine = -1;

    let j = i + 1;
    while (j < lines.length) {
      const candidate = lines[j];
      if (candidate.startsWith("<<<<<<<")) {
        break;
      }
      if (candidate.startsWith("|||||||") && baseLine === null && separatorLine === -1) {
        baseLine = j;
        baseLabel = candidate.slice(7).trim() || "Base";
      } else if (candidate.startsWith("=======") && separatorLine === -1) {
        separatorLine = j;
      } else if (candidate.startsWith(">>>>>>>") && separatorLine !== -1) {
        endLine = j;
        break;
      }
      j++;
    }

    if (separatorLine === -1 || endLine === -1) {
      i++;
      continue;
    }

    const currentEnd = baseLine !== null ? baseLine : separatorLine;
    const currentText = lines.slice(startLine + 1, currentEnd).join("\n");
    const baseText = baseLine !== null
      ? lines.slice(baseLine + 1, separatorLine).join("\n")
      : null;
    const incomingLabel = lines[endLine].slice(7).trim() || "Incoming";
    const incomingText = lines.slice(separatorLine + 1, endLine).join("\n");

    conflicts.push({
      index: conflicts.length,
      startLine,
      baseLine,
      separatorLine,
      endLine,
      currentLabel,
      baseLabel,
      incomingLabel,
      currentText,
      baseText,
      incomingText,
    });
    i = endLine + 1;
  }

  return conflicts;
}

export function resolveMergeConflict(
  text: string,
  conflictIndex: number,
  choice: ConflictChoice,
  fallbackBaseText?: string | null,
): string | null {
  const conflicts = parseMergeConflicts(text);
  const conflict = conflicts[conflictIndex];
  if (!conflict) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");

  let replacementLines: string[];
  if (choice === "current") {
    replacementLines = conflict.currentText.length > 0 || conflict.separatorLine > conflict.startLine + 1
      ? conflict.currentText.split("\n")
      : [];
    if (conflict.currentText === "" && (conflict.baseLine ?? conflict.separatorLine) === conflict.startLine + 1) {
      replacementLines = [];
    }
  } else if (choice === "incoming") {
    replacementLines = conflict.endLine > conflict.separatorLine + 1
      ? conflict.incomingText.split("\n")
      : [];
  } else if (choice === "base") {
    if (conflict.baseText !== null) {
      replacementLines = conflict.separatorLine > (conflict.baseLine ?? conflict.separatorLine) + 1
        ? conflict.baseText.split("\n")
        : [];
    } else if (fallbackBaseText !== null && fallbackBaseText !== undefined) {
      const normalized = fallbackBaseText.replace(/\r\n/g, "\n");
      const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
      replacementLines = trimmed === "" ? [] : trimmed.split("\n");
    } else {
      return null;
    }
  } else {
    const curLines = (conflict.baseLine ?? conflict.separatorLine) > conflict.startLine + 1
      ? conflict.currentText.split("\n")
      : [];
    const incLines = conflict.endLine > conflict.separatorLine + 1
      ? conflict.incomingText.split("\n")
      : [];
    replacementLines = [...curLines, ...incLines];
  }

  const nextLines = [
    ...lines.slice(0, conflict.startLine),
    ...replacementLines,
    ...lines.slice(conflict.endLine + 1),
  ];
  return nextLines.join(eol);
}

export function baseReplacementForConflict(
  baseFile: string | null | undefined,
  currentStage: string | null | undefined,
  conflict: MergeConflict,
): string | null {
  if (conflict.baseText !== null) return conflict.baseText;
  if (baseFile === null || baseFile === undefined) return null;
  if (currentStage === null || currentStage === undefined) return null;
  const hunks = computeLineHunks(baseFile, currentStage, 0);
  for (const hunk of hunks) {
    if (hunk.newLines.join("\n") === conflict.currentText) return hunk.oldLines.join("\n");
  }
  return null;
}

export function conflictDecorations(
  conflicts: MergeConflict[],
  activeIndex: number,
  palette: {
    currentBg: string;
    currentBar: string;
    incomingBg: string;
    incomingBar: string;
    baseBg: string;
    baseBar: string;
  },
): EditorDecoration[] {
  const out: EditorDecoration[] = [];
  for (const conflict of conflicts) {
    const currentBodyEnd = (conflict.baseLine ?? conflict.separatorLine) - 1;
    out.push({
      range: { start: { line: conflict.startLine, column: 0 }, end: { line: Math.max(conflict.startLine, currentBodyEnd), column: 1 } },
      lineStyle: { backgroundColor: palette.currentBg },
      gutter: { placement: "lines", style: { backgroundColor: conflict.index === activeIndex ? palette.currentBar : palette.currentBg } },
      overviewRuler: { lane: "right", style: { backgroundColor: palette.currentBar } },
    });
    if (conflict.baseLine !== null && conflict.separatorLine > conflict.baseLine) {
      out.push({
        range: { start: { line: conflict.baseLine, column: 0 }, end: { line: conflict.separatorLine - 1, column: 1 } },
        lineStyle: { backgroundColor: palette.baseBg },
        gutter: { placement: "lines", style: { backgroundColor: palette.baseBar } },
      });
    }
    out.push({
      range: { start: { line: conflict.separatorLine, column: 0 }, end: { line: conflict.endLine, column: 1 } },
      lineStyle: { backgroundColor: palette.incomingBg },
      gutter: { placement: "lines", style: { backgroundColor: palette.incomingBar } },
      overviewRuler: { lane: "right", style: { backgroundColor: palette.incomingBar } },
    });
  }
  return out;
}
