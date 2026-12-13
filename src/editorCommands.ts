import type { EditorCommand } from "nsh/base";

export type EditorAction = {
  id: string;
  label: string;
  command: EditorCommand;
};

/** Editing actions the Native Shell editor already runs. Column select stays a pointer gesture. */
export const editorActions: EditorAction[] = [
  { id: "editor-add-cursor-above", label: "Add cursor above", command: "addCaretAbove" },
  { id: "editor-add-cursor-below", label: "Add cursor below", command: "addCaretBelow" },
  { id: "editor-select-next", label: "Select next occurrence", command: "selectNextOccurrence" },
  { id: "editor-select-all-occurrences", label: "Select all occurrences", command: "selectAllOccurrences" },
  { id: "editor-expand-selection", label: "Expand selection", command: "expandSelection" },
  { id: "editor-shrink-selection", label: "Shrink selection", command: "shrinkSelection" },
  { id: "editor-split-lines", label: "Split selection into lines", command: "splitSelectionIntoLines" },
  { id: "editor-toggle-comment", label: "Toggle line comment", command: "toggleComment" },
  { id: "editor-toggle-block-comment", label: "Toggle block comment", command: "toggleBlockComment" },
  { id: "editor-matching-bracket", label: "Go to matching bracket", command: "moveToMatchingBracket" },
  { id: "editor-move-line-up", label: "Move line up", command: "moveLinesUp" },
  { id: "editor-move-line-down", label: "Move line down", command: "moveLinesDown" },
  { id: "editor-duplicate-line", label: "Duplicate line", command: "duplicateLinesDown" },
  { id: "editor-delete-line", label: "Delete line", command: "deleteLine" },
  { id: "editor-join-lines", label: "Join lines", command: "joinLines" },
  { id: "editor-sort-lines", label: "Sort lines ascending", command: "sortLinesAscending" },
  { id: "editor-uppercase", label: "Transform to uppercase", command: "transformToUppercase" },
  { id: "editor-lowercase", label: "Transform to lowercase", command: "transformToLowercase" },
  { id: "editor-indent", label: "Indent line", command: "indent" },
  { id: "editor-outdent", label: "Outdent line", command: "outdent" },
  { id: "editor-fold", label: "Fold", command: "fold" },
  { id: "editor-unfold", label: "Unfold", command: "unfold" },
  { id: "editor-fold-all", label: "Fold all", command: "foldAll" },
  { id: "editor-unfold-all", label: "Unfold all", command: "unfoldAll" },
];
