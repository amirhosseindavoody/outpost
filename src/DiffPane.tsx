import { Text, View, signal } from "nsh";
import { Button, DiffView, Editor, type DiffHunk, type DiffViewRef, type EditorRef } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { GitDiffSnapshot } from "./gitTree";
import {
  buildEditableSplitSpacers,
  buildPatchFromViewHunk,
  computeLineHunks,
  type DiffComparisonMode,
  type DiffTabSpec,
} from "./gitDiff";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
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
      addedBg: "rgba(27, 127, 85, 0.12)",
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

  function openModeMenu() {
    const mode = spec().mode;
    void Menu.popup([
      { label: t("diff.mode.head"), checked: mode === "head", onSelect: () => { void props.onSwitchMode("head"); } },
      { label: t("diff.mode.unstaged"), checked: mode === "unstaged", onSelect: () => { void props.onSwitchMode("unstaged"); } },
      { label: t("diff.mode.staged"), checked: mode === "staged", onSelect: () => { void props.onSwitchMode("staged"); } },
    ]).catch((failure) => props.onError?.(failure));
  }

  function openMoreMenu() {
    void Menu.popup([
      { label: t("diff.showHistory"), onSelect: () => props.onShowFileHistory?.() },
    ]).catch((failure) => props.onError?.(failure));
  }

  return (
    <View testID="diff-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: space.tight,
          height: layout.tabBarHeight,
          paddingLeft: space.comfy,
          paddingRight: space.base,
          borderBottomWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Text class="truncate" style={{ flexShrink: 1, minWidth: 0, color: colors.foreground, fontWeight: 600, fontSize: fontSize.sm }}>{diff().path}</Text>
        <If when={canSwitchMode()} else={<Text class="truncate" style={{ flexShrink: 1, minWidth: 0, color: colors.muted, fontSize: fontSize.label, marginLeft: space.cozy }}>{statusSummary()}</Text>}>
          <Button testID="diff-mode" accessibilityLabel={t("diff.mode")} hasPopup onPress={openModeMenu}
            hoverStyle={{ backgroundColor: colors.accent }}
            style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 1, minWidth: 0, paddingHorizontal: space.cozy, height: layout.controlXs, borderRadius: radius.base }}>
            <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>{statusSummary()}</Text>
            <Icon name="chevron-down" size={layout.iconXs} color={colors.subtle} />
          </Button>
        </If>
        <View style={{ flex: 1 }} />
        <If when={!diff().binary}>
          <Text testID="diff-hunk-counter" style={{ color: colors.muted, fontSize: fontSize.label, marginRight: space.tight }}>
            {hunkCounterLabel(totalHunks(), currentHunk())}
          </Text>
          <IconButton testID="diff-prev-hunk" icon="arrow-up" label={t("diff.previousHunk")} disabled={totalHunks() === 0} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void stepHunk(-1); }} />
          <IconButton testID="diff-next-hunk" icon="arrow-down" label={t("diff.nextHunk")} disabled={totalHunks() === 0} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void stepHunk(1); }} />
        </If>
        <If when={isEditable() && liveDirty() && props.onSaveWorkingCopy}>
          <IconButton testID="diff-save" icon="save" label={t("menu.save")} color={colors.primary} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void props.onSaveWorkingCopy?.(); }} />
        </If>
        <If when={canEdit()}>
          <IconButton testID="diff-edit-toggle" icon="pencil" label={isEditable() ? t("diff.review") : t("diff.edit")} selected={isEditable()} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void props.onToggleEditable(); }} />
        </If>
        <IconButton testID="diff-layout" icon={props.item().layout === "split" ? "rows-2" : "columns-2"}
          label={props.item().layout === "split" ? t("diff.unified") : t("diff.split")} size={layout.controlSm} iconSize={layout.iconSm}
          onPress={() => props.onSetLayout(props.item().layout === "split" ? "unified" : "split")} />
        <IconButton testID="diff-open-file" icon="file-text" label={t("diff.openFile")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onOpenFile(diff().path)} />
        <If when={props.onShowFileHistory}>
          <IconButton testID="diff-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlSm} iconSize={layout.iconSm} onPress={openMoreMenu} />
        </If>
        <If when={props.onClose}>
          <IconButton testID="diff-close" icon="x" label={t("diff.close")} size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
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
                  <IconButton testID={"diff-hunk-unstage-" + hunk.index} icon="minus" label={t("diff.hunk.unstage")} disabled={hunkBusy()}
                    size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void runHunkAction("unstage", hunk); }} />
                </If>
                <If when={spec().mode === "head" || spec().mode === "unstaged"}>
                  <>
                    <IconButton testID={"diff-hunk-revert-" + hunk.index} icon="rotate-ccw" label={t("diff.hunk.revert")} disabled={hunkBusy() || liveDirty()}
                      size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void runHunkAction("revert", hunk); }} />
                    <IconButton testID={"diff-hunk-stage-" + hunk.index} icon="plus" label={t("diff.hunk.stage")} disabled={hunkBusy() || liveDirty()}
                      size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void runHunkAction("stage", hunk); }} />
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
