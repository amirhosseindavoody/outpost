import { computed } from "nsh";
import type { EditorDecoration, EditorSelection } from "nsh/base";
import { occurrenceDecorations, sameRanges } from "../editorView";
import { bookmarkDecorations } from "../editorExtras";
import { computeLiveGutterDecorations } from "../gitDiff";
import { logDecorations } from "../logHighlight";
import { conflictDecorations, parseMergeConflicts } from "../mergeConflicts";
import { colors } from "../theme";

/**
 * What is drawn over a file's text. A drag with the mouse selects something else
 * many times a second, so each part is made again only when what it is made from
 * changes, and the list stays the same one while no part does.
 */
export function fileDecorations(file: {
  path: string;
  text: () => string;
  selections: () => EditorSelection[];
  /** The text in Git, when it is known. */
  committed: () => string | null | undefined;
  /** The merge conflict that is looked at, or null when nothing is being merged. */
  conflict: () => number | null;
  bookmarks: () => number[];
  more: (text: string) => EditorDecoration[];
}): () => EditorDecoration[] {
  const text = computed(file.text);
  const marks = computed(() => [...logDecorations(file.path, text()), ...file.more(text())]);
  const conflicts = computed(() => {
    const index = file.conflict();
    return index === null ? null : conflictDecorations(parseMergeConflicts(text()), index, {
      currentBg: "rgba(65, 111, 210, 0.12)",
      currentBar: colors.primary,
      incomingBg: colors.warningBg,
      incomingBar: colors.warning,
      baseBg: colors.accent,
      baseBar: colors.muted,
    });
  });
  const changes = computed(() => computeLiveGutterDecorations(file.committed(), text(), {
    added: colors.git.added,
    modified: colors.git.modified,
    deleted: colors.git.deleted,
  }));
  const words = computed(() => occurrenceDecorations(text(), file.selections()), { equals: sameRanges });
  return computed(() => {
    const merging = conflicts();
    return merging
      ? [...marks(), ...merging]
      : [...marks(), ...changes(), ...words(), ...bookmarkDecorations(file.bookmarks(), colors.primary)];
  });
}
