import { Scroll, Text, View } from "nsh";
import { Button, DiffView } from "nsh/base";
import { useHost } from "../host";
import type { BufferRevision, WorkspaceEditBufferUpdate } from "../FileEditor";
import { Icon } from "../Icon";
import { colors, fontSize, layout, radius, space } from "../theme";
import { px } from "../uiScale";

export type WorkspaceReplaceFilePreview = {
  kind: "edit" | "create" | "rename" | "delete";
  path: string;
  new_path?: string | null;
  old_text: string;
  new_text: string;
  old_exists: boolean;
  new_exists: boolean;
  open_buffer: boolean;
  dirty_before: boolean;
  edit_count: number;
};

export type WorkspaceReplacePreviewState = {
  proposal_id: string;
  query: string;
  replacement: string;
  files: WorkspaceReplaceFilePreview[];
  selectedPaths: Set<string>;
  selectedIndex: number;
  total_matches: number;
  truncated: boolean;
  layout: "split" | "unified";
  applying: boolean;
  error: string | null;
};

export function WorkspaceReplacePreviewPane(props: {
  preview: () => WorkspaceReplacePreviewState;
  onUpdate: (next: WorkspaceReplacePreviewState | null) => void;
  onApplied: (appliedFiles: string[], buffers: WorkspaceEditBufferUpdate[]) => void;
}) {
  const workspaceHost = useHost();
  const preview = props.preview;

  function toggleFileSelected(path: string) {
    const current = preview();
    const next = new Set(current.selectedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    props.onUpdate({ ...current, selectedPaths: next, error: null });
  }

  async function applySelected(knownRevisions: () => Promise<BufferRevision[]>) {
    const current = preview();
    if (current.applying || !current.selectedPaths.size) return;
    props.onUpdate({ ...current, applying: true, error: null });
    try {
      const known = await knownRevisions();
      const selectedList = current.files
        .filter((file) => current.selectedPaths.has(file.path))
        .map((file) => file.path);
      const raw = await workspaceHost.workspaceReplaceApply(
        current.proposal_id,
        JSON.stringify(known),
        JSON.stringify(selectedList),
      );
      const result: {
        proposal_id: string;
        applied_files: string[];
        buffers: WorkspaceEditBufferUpdate[];
      } = JSON.parse(raw);
      props.onUpdate(null);
      props.onApplied(result.applied_files, result.buffers);
    } catch (failure) {
      props.onUpdate({
        ...current,
        applying: false,
        error: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }

  async function cancelPreview() {
    const current = preview();
    props.onUpdate(null);
    await workspaceHost.workspaceReplaceCancel(current.proposal_id).catch(() => {});
  }

  return { toggleFileSelected, applySelected, cancelPreview };
}

export function WorkspaceReplacePreviewView(props: {
  preview: () => WorkspaceReplacePreviewState;
  knownRevisions: () => Promise<BufferRevision[]>;
  onUpdate: (next: WorkspaceReplacePreviewState | null) => void;
  onApplied: (appliedFiles: string[], buffers: WorkspaceEditBufferUpdate[]) => void;
}) {
  const preview = props.preview;
  const controller = WorkspaceReplacePreviewPane(props);
  const files = () => preview().files;
  const selectedFile = () => files()[preview().selectedIndex] ?? files()[0] ?? null;

  return (
    <View testID="ws-replace-preview-pane" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.comfy, paddingVertical: space.base, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name="search" size={layout.iconXs} color={colors.primary} />
        <Text class="truncate" style={{ color: colors.foreground, fontWeight: 600, fontSize: fontSize.base, flex: 1 }}>
          Replace "{preview().query}" → "{preview().replacement}" ({preview().selectedPaths.size}/{files().length} files, {preview().total_matches} matches{preview().truncated ? "+" : ""})
        </Text>
        <Button
          testID="ws-replace-layout"
          onPress={() => props.onUpdate({ ...preview(), layout: preview().layout === "split" ? "unified" : "split" })}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected }}
        >
          <Icon name={preview().layout === "split" ? "columns-2" : "rows-2"} size={layout.iconXs} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>
            {preview().layout === "split" ? "Split" : "Unified"}
          </Text>
        </Button>
        <Button testID="ws-replace-cancel" onPress={() => { void controller.cancelPreview(); }} style={{ paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
        </Button>
        <Button
          testID="ws-replace-apply"
          disabled={preview().applying || preview().selectedPaths.size === 0}
          onPress={() => { void controller.applySelected(props.knownRevisions); }}
          style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: preview().selectedPaths.size === 0 ? colors.elevated : colors.primary }}
        >
          <Icon name="check" size={layout.iconXs} color={colors.background} />
          <Text style={{ color: colors.background, fontWeight: 600, fontSize: fontSize.sm }}>
            {preview().applying ? "Applying…" : "Apply"}
          </Text>
        </Button>
      </View>

      <If when={preview().error}>
        <View style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="ws-replace-error" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{preview().error}</Text>
        </View>
      </If>

      <If when={files().length > 0} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text testID="ws-replace-empty" style={{ color: colors.muted, fontSize: fontSize.base }}>No matching occurrences to replace</Text>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <Scroll style={{ width: px(240), borderRightWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <Each of={files()} key={(item) => item.path}>
              {(item, index) => {
                const isSelected = () => index() === preview().selectedIndex;
                const isChecked = () => preview().selectedPaths.has(item().path);
                return (
                  <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: colors.border, backgroundColor: isSelected() ? colors.selected : "transparent", paddingLeft: space.cozy }}>
                    <Button
                      testID={"ws-replace-select-" + item().path}
                      accessibilityLabel={"Include " + item().path}
                      onPress={() => controller.toggleFileSelected(item().path)}
                      style={{
                        width: px(16),
                        height: px(16),
                        borderRadius: radius.sm,
                        borderWidth: 1,
                        borderColor: isChecked() ? colors.primary : colors.border,
                        backgroundColor: isChecked() ? colors.primary : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <If when={isChecked()}>
                        <Icon name="check" size={px(10)} color={colors.foreground} />
                      </If>
                    </Button>
                    <Button
                      testID={"ws-replace-file-" + index()}
                      onPress={() => props.onUpdate({ ...preview(), selectedIndex: index() })}
                      style={{ flex: 1, minWidth: 0, paddingHorizontal: space.base, paddingVertical: space.cozy, gap: px(2) }}
                      hoverStyle={{ backgroundColor: colors.accent }}
                    >
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{item().path}</Text>
                      <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                        {item().open_buffer ? (item().dirty_before ? "Open (unsaved)" : "Open buffer") : "On disk"} · {item().edit_count} {item().edit_count === 1 ? "match" : "matches"}
                      </Text>
                    </Button>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <If when={selectedFile()}>
              <DiffView
                testID="ws-replace-diff"
                oldValue={selectedFile()!.old_text}
                newValue={selectedFile()!.new_text}
                language={selectedFile()!.path.split("/").pop()}
                layout={preview().layout}
                style={{ flex: 1, minHeight: 0 }}
              />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
