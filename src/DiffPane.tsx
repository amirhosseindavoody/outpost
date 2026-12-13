import { Text, View, signal } from "nsh";
import { Button, DiffView, Editor, type DiffHunk, type DiffViewRef, type EditorRef } from "nsh/base";
import type { GitDiffSnapshot } from "./gitTree";
import {
  buildEditableSplitSpacers,
  buildPatchFromViewHunk,
  computeLineHunks,
  type DiffComparisonMode,
  type DiffTabSpec,
} from "./gitDiff";
import { Icon, IconButton } from "./Icon";
import { colors, font, fontSize, layout, radius, space } from "./theme";

function hunkCounterLabel(total: number, current: number | null): string {
  if (total === 0) return "0 hunks";
  if (current !== null && current < total) return `Hunk ${current + 1}/${total}`;
  return `${total} ${total === 1 ? "hunk" : "hunks"}`;
}

export type DiffTabItem = {
  id: string;
  spec: DiffTabSpec;
  diff: GitDiffSnapshot;
  layout: "split" | "unified";
  editable: boolean;
  draft: string | null;
  currentHunk: number | null;
};

export function DiffPane(props: {
  item: () => DiffTabItem;
  fontSize?: () => number;
  workingText?: () => string | null;
  workingDirty?: () => boolean;
  onChangeEditableText?: (next: string) => void;
  onSaveWorkingCopy?: () => Promise<void>;
  onSetLayout: (nextLayout: "split" | "unified") => void;
  onToggleEditable: () => void | Promise<void>;
  onSwitchMode: (mode: DiffComparisonMode) => void | Promise<void>;
  onSetCurrentHunk?: (index: number | null) => void;
  onHunkAction: (action: "stage" | "unstage" | "revert", patch: string) => Promise<void>;
  onOpenFile: (path: string, location?: { line: number; column?: number }) => void;
  onShowFileHistory?: () => void;
  onClose?: () => void;
  onError?: (failure: unknown) => void;
}) {
  const diff = () => props.item().diff;
  const spec = () => props.item().spec;
  const isEditable = () => props.item().editable && props.item().layout === "split" && !diff().binary;
  const liveNewText = () => {
    const mode = spec().mode;
    if (mode === "head" || mode === "unstaged") {
      return props.workingText?.() ?? diff().new_text;
    }
    return diff().new_text;
  };
  const liveDirty = () => {
    const mode = spec().mode;
    return (mode === "head" || mode === "unstaged") && Boolean(props.workingDirty?.());
  };
  const hunks = () => (diff().binary ? [] : computeLineHunks(diff().old_text, liveNewText(), 3));
  const statsHunks = signal<number | null>(null);
  const hunkBusy = signal(false);
  const currentHunk = () => props.item().currentHunk;

  let diffViewRef: DiffViewRef | undefined;
  let leftEditorRef: EditorRef | undefined;
  let rightEditorRef: EditorRef | undefined;
  let syncingFrom: "left" | "right" | null = null;
  let syncResetTimer: number | undefined;

  const editorFontSize = () => props.fontSize?.() ?? 13;
  const editorLineHeight = () => Math.round(editorFontSize() * 1.54);
  const language = () => diff().path.split("/").pop() || "plaintext";
  const splitAlignment = () => buildEditableSplitSpacers(
    diff().old_text,
    liveNewText(),
    editorLineHeight(),
    {
      added: colors.git.added,
      addedBg: "rgba(76, 183, 130, 0.14)",
      deleted: colors.git.deleted,
      deletedBg: colors.destructiveBg,
    },
  );

  function syncScroll(from: "left" | "right", offset: { x: number; y: number }) {
    if (syncingFrom && syncingFrom !== from) return;
    syncingFrom = from;
    clearTimeout(syncResetTimer);
    const peer = from === "left" ? rightEditorRef : leftEditorRef;
    peer?.setScrollOffset(offset);
    syncResetTimer = setTimeout(() => {
      if (syncingFrom === from) syncingFrom = null;
    }, 24);
  }

  function statusSummary() {
    const d = diff();
    const s = spec();
    if (d.binary) return "Binary file differs cleanly outside text view";
    const prefix = s.mode === "unstaged"
      ? "Working tree vs Index"
      : s.mode === "staged"
        ? "Index vs HEAD"
        : s.mode === "commit"
          ? `Commit ${(s.rev ?? "").slice(0, 7)}`
          : (!d.old_exists && d.new_exists)
            ? "New file vs HEAD"
            : (d.old_exists && !d.new_exists)
              ? "Deleted in working copy"
              : "HEAD vs Working tree";
    const suffix = d.truncated ? " · Truncated at 1 MiB" : "";
    return prefix + suffix;
  }

  async function stepHunk(direction: -1 | 1) {
    const list = hunks();
    if (isEditable()) {
      if (!list.length) return;
      const cur = currentHunk();
      const next = cur === null
        ? (direction > 0 ? 0 : list.length - 1)
        : (cur + direction + list.length) % list.length;
      props.onSetCurrentHunk?.(next);
      const target = list[next];
      if (target) {
        rightEditorRef?.goToLine(target.newStart0);
      }
      return;
    }
    const idx = direction > 0
      ? await diffViewRef?.nextHunk().catch(() => null)
      : await diffViewRef?.previousHunk().catch(() => null);
    if (idx !== null && idx !== undefined) {
      props.onSetCurrentHunk?.(idx);
    } else if (list.length) {
      const cur = currentHunk();
      const next = cur === null
        ? (direction > 0 ? 0 : list.length - 1)
        : (cur + direction + list.length) % list.length;
      diffViewRef?.goToHunk(next);
      props.onSetCurrentHunk?.(next);
    }
  }

  async function runHunkAction(action: "stage" | "unstage" | "revert", viewHunk: DiffHunk) {
    if (hunkBusy()) return;
    const patch = buildPatchFromViewHunk(diff().path, diff().old_text, liveNewText(), viewHunk);
    hunkBusy.set(true);
    try {
      await props.onHunkAction(action, patch);
    } catch (failure) {
      props.onError?.(failure);
    } finally {
      hunkBusy.set(false);
    }
  }

  const totalHunks = () => {
    const fromView = statsHunks();
    const computed = hunks().length;
    return computed > 0 ? computed : (fromView ?? 0);
  };

  const canSwitchMode = () => spec().mode !== "commit";
  const canEdit = () => !diff().binary && (spec().mode === "head" || spec().mode === "unstaged");

  const chipStyle = (active: boolean) => ({
    paddingHorizontal: space.cozy,
    paddingVertical: space.hair,
    borderRadius: radius.sm,
    backgroundColor: active ? colors.selected : "transparent",
  });

  return (
    <View testID="diff-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: space.base,
          paddingHorizontal: space.comfy,
          paddingVertical: space.cozy,
          backgroundColor: colors.surface,
          borderBottomWidth: 1,
          borderColor: colors.border,
          flexWrap: "wrap",
        }}
      >
        <Icon name="arrow-left-right" size={layout.iconXs} color={colors.primary} />
        <View style={{ flex: 1, minWidth: 140 }}>
          <Text class="truncate" style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.base }}>{diff().path}</Text>
          <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{statusSummary()}</Text>
        </View>

        <If when={canSwitchMode()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2, padding: 2, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background }}>
            <Button testID="diff-mode-head" onPress={() => { void props.onSwitchMode("head"); }} style={chipStyle(spec().mode === "head")}>
              <Text style={{ color: spec().mode === "head" ? colors.foreground : colors.muted, fontSize: fontSize.label }}>HEAD</Text>
            </Button>
            <Button testID="diff-mode-unstaged" onPress={() => { void props.onSwitchMode("unstaged"); }} style={chipStyle(spec().mode === "unstaged")}>
              <Text style={{ color: spec().mode === "unstaged" ? colors.foreground : colors.muted, fontSize: fontSize.label }}>Unstaged</Text>
            </Button>
            <Button testID="diff-mode-staged" onPress={() => { void props.onSwitchMode("staged"); }} style={chipStyle(spec().mode === "staged")}>
              <Text style={{ color: spec().mode === "staged" ? colors.foreground : colors.muted, fontSize: fontSize.label }}>Staged</Text>
            </Button>
          </View>
        </If>

        <If when={!diff().binary}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
            <IconButton testID="diff-prev-hunk" icon="arrow-up" label="Previous hunk" disabled={totalHunks() === 0} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void stepHunk(-1); }} />
            <Text testID="diff-hunk-counter" style={{ color: colors.muted, fontSize: fontSize.label, minWidth: 52, textAlign: "center" }}>
              {hunkCounterLabel(totalHunks(), currentHunk())}
            </Text>
            <IconButton testID="diff-next-hunk" icon="arrow-down" label="Next hunk" disabled={totalHunks() === 0} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => { void stepHunk(1); }} />
          </View>
        </If>

        <Button
          testID="diff-layout"
          accessibilityLabel="Toggle diff layout"
          onPress={() => props.onSetLayout(props.item().layout === "split" ? "unified" : "split")}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}
        >
          <Icon name={props.item().layout === "split" ? "columns-2" : "rows-2"} size={layout.iconXs} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{props.item().layout === "split" ? "Split" : "Unified"}</Text>
        </Button>

        <If when={canEdit()}>
          <Button
            testID="diff-edit-toggle"
            onPress={() => { void props.onToggleEditable(); }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, borderWidth: 1, borderColor: isEditable() ? colors.primary : colors.border, backgroundColor: isEditable() ? colors.primaryBg : colors.background }}
          >
            <Icon name="pencil" size={layout.iconXs} color={isEditable() ? colors.primary : colors.muted} />
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{isEditable() ? "Review" : "Edit"}</Text>
          </Button>
        </If>

        <If when={isEditable() && liveDirty() && props.onSaveWorkingCopy}>
          <Button
            testID="diff-save"
            onPress={() => { void props.onSaveWorkingCopy?.(); }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.primary }}
          >
            <Icon name="save" size={layout.iconXs} color={colors.background} />
            <Text style={{ color: colors.background, fontWeight: 600, fontSize: fontSize.sm }}>Save</Text>
          </Button>
        </If>

        <If when={props.onShowFileHistory}>
          <Button
            testID="diff-file-history"
            onPress={() => props.onShowFileHistory?.()}
            style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
          >
            <Icon name="history" size={layout.iconXs} color={colors.muted} />
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>History</Text>
          </Button>
        </If>

        <Button
          testID="diff-open-file"
          onPress={() => props.onOpenFile(diff().path)}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}
        >
          <Icon name="file-pen" size={layout.iconXs} color={colors.muted} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Open File</Text>
        </Button>

        <If when={props.onClose}>
          <IconButton testID="diff-close" icon="x" label="Close diff" size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
        </If>
      </View>

      <If when={diff().binary} else={
        <If when={isEditable()} else={
          <DiffView
            testID="diff-view"
            ref={(ref) => { diffViewRef = ref; }}
            oldValue={diff().old_text}
            newValue={liveNewText()}
            language={language()}
            layout={props.item().layout}
            inline="word"
            fontFamily={font.mono}
            fontSize={editorFontSize()}
            onStatsChange={({ stats }) => statsHunks.set(stats.hunks)}
            renderHunkActions={spec().mode === "commit" ? undefined : (hunk) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                <If when={spec().mode === "staged"}>
                  <Button
                    testID={"diff-hunk-unstage-" + hunk.index}
                    disabled={hunkBusy()}
                    onPress={() => { void runHunkAction("unstage", hunk); }}
                    style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>Unstage</Text>
                  </Button>
                </If>
                <If when={spec().mode === "head" || spec().mode === "unstaged"}>
                  <>
                    <Button
                      testID={"diff-hunk-stage-" + hunk.index}
                      disabled={hunkBusy() || liveDirty()}
                      onPress={() => { void runHunkAction("stage", hunk); }}
                      style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
                    >
                      <Text style={{ color: colors.git.added, fontSize: fontSize.label }}>Stage</Text>
                    </Button>
                    <Button
                      testID={"diff-hunk-revert-" + hunk.index}
                      disabled={hunkBusy() || liveDirty()}
                      onPress={() => { void runHunkAction("revert", hunk); }}
                      style={{ paddingHorizontal: space.cozy, paddingVertical: 2, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
                    >
                      <Text style={{ color: colors.destructive, fontSize: fontSize.label }}>Revert</Text>
                    </Button>
                  </>
                </If>
              </View>
            )}
            style={{ flex: 1, minHeight: 0 }}
          />
        }>
          <View testID="diff-editable-split" style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
            <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
              <Editor
                testID="diff-left-editor"
                ref={(ref) => { leftEditorRef = ref; }}
                value={diff().old_text}
                language={language()}
                readOnly
                softWrap={false}
                fontFamily={font.mono}
                fontSize={editorFontSize()}
                lineHeight={editorLineHeight()}
                decorations={splitAlignment().oldDecorations}
                blocks={splitAlignment().oldBlocks}
                onScroll={({ offset }) => syncScroll("left", offset)}
                style={{ flex: 1, minHeight: 0 }}
              />
            </View>
            <View style={{ width: 1, backgroundColor: colors.border }} />
            <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
              <Editor
                testID="diff-right-editor"
                ref={(ref) => { rightEditorRef = ref; }}
                value={liveNewText()}
                language={language()}
                softWrap={false}
                fontFamily={font.mono}
                fontSize={editorFontSize()}
                lineHeight={editorLineHeight()}
                decorations={splitAlignment().newDecorations}
                blocks={splitAlignment().newBlocks}
                onScroll={({ offset }) => syncScroll("right", offset)}
                onChange={({ value }) => props.onChangeEditableText?.(value)}
                style={{ flex: 1, minHeight: 0 }}
              />
            </View>
          </View>
        </If>
      }>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.base }}>Binary files are omitted from text diff preview.</Text>
        </View>
      </If>
    </View>
  );
}
