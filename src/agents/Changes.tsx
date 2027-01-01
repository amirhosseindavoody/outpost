// The files a session's agent changed: what is still to be kept or undone,
// change by change, and what was settled.
import { Scroll, Text, View, signal } from "nsh";
import { AlertDialog, Button } from "nsh/base";
import type { ChangedFile } from "../agentWork";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, font, fontSize, layout, radius, space } from "../theme";
import { px } from "../uiScale";
import { AgentDiff, LineCounts } from "./Diff";
import type { AgentReviewFile } from "./protocol";

/** A changed file, with what is left to review of it. */
export type FileChange = {
  label: string;
  path: string;
  status: ChangedFile["status"];
  additions: number;
  deletions: number;
  running: boolean;
  pending?: AgentReviewFile;
  edits: ChangedFile["edits"];
};

/** What the conversation says was changed, and what the daemon says is left to review. */
export function fileChanges(changed: readonly ChangedFile[], review: readonly AgentReviewFile[]): FileChange[] {
  const left = new Map(review.map((file) => [file.path, file]));
  const files: FileChange[] = changed.map((file) => {
    const pending = left.get(file.label);
    left.delete(file.label);
    return {
      label: file.label,
      path: file.path,
      status: pending?.change ?? file.status,
      additions: pending?.additions ?? file.additions,
      deletions: pending?.deletions ?? file.deletions,
      running: file.edits.some((edit) => edit.running),
      pending,
      edits: file.edits,
    };
  });
  for (const pending of left.values()) {
    files.push({ label: pending.path, path: pending.path, status: pending.change, additions: pending.additions, deletions: pending.deletions, running: false, pending, edits: [] });
  }
  // What waits for the user comes first.
  return [...files.filter((file) => file.pending), ...files.filter((file) => !file.pending)];
}

export function changeTotals(files: readonly FileChange[]): { additions: number; deletions: number } {
  return files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 });
}

const LETTER: Record<FileChange["status"], string> = { added: "A", modified: "M", deleted: "D", moved: "R" };
const COLOR: Record<FileChange["status"], string> = {
  added: colors.git.added,
  modified: colors.git.modified,
  deleted: colors.git.deleted,
  moved: colors.git.renamed,
};

export function ChangeLetter(props: { status: FileChange["status"] }) {
  return <Text accessibilityLabel={t(`agent.changes.${props.status}`)} style={{ width: px(12), color: COLOR[props.status], fontSize: fontSize.label, fontFamily: font.mono, fontWeight: 600 }}>{LETTER[props.status]}</Text>;
}

/** A file's name, then the folder it is in. */
export function FileName(props: { label: string }) {
  const at = () => props.label.lastIndexOf("/") + 1;
  return (
    <Text class="truncate" style={{ flexShrink: 1, color: colors.foreground, fontSize: fontSize.sm }}>
      {props.label.slice(at())}
      <Text style={{ color: colors.subtle }}>{at() ? `  ${props.label.slice(0, at() - 1)}` : ""}</Text>
    </Text>
  );
}

export function ChangesPane(props: {
  files: FileChange[];
  busy: boolean;
  /** The file to show first, from the side column. */
  focus: string | null;
  onSettle: (keep: boolean, path?: string, hunk?: string) => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}) {
  const folded = signal<Record<string, boolean>>({});
  const pending = () => props.files.filter((file) => file.pending).length;
  const totals = () => changeTotals(props.files);
  const isOpen = (file: FileChange) => folded()[file.label] ?? (props.focus ? file.label === props.focus : Boolean(file.pending));
  async function undoAll() {
    const answer = await AlertDialog.show({
      title: t("agent.review.undoAllTitle", { count: pending() }),
      description: t("agent.review.undoAllBody"),
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "undo", label: t("agent.review.undo"), role: "destructive" },
      ],
    });
    if (answer.action === "undo") props.onSettle(false);
  }
  return (
    <View testID="agent-changes" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: px(34), paddingLeft: space.section, paddingRight: space.base }}>
        <Text testID="agent-changes-summary" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{t("agent.changes.summary", { count: props.files.length })}</Text>
        <LineCounts additions={totals().additions} deletions={totals().deletions} />
        <View style={{ flex: 1 }} />
        <If when={pending() > 0}>
          <IconButton testID="agent-undo-all" icon="undo-2" label={t("agent.review.undoAll")} disabled={props.busy} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void undoAll(); }} />
          <IconButton testID="agent-keep-all" icon="check-check" label={t("agent.review.keepAll")} disabled={props.busy} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onSettle(true)} />
        </If>
        <IconButton testID="agent-changes-close" icon="x" label={t("agent.changes.close")} size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
      </View>
      <If when={props.files.length > 0} else={
        <View testID="agent-changes-empty" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: space.page }}>
          <Text style={{ color: colors.subtle, fontSize: fontSize.sm, textAlign: "center" }}>{t("agent.changes.empty")}</Text>
        </View>
      }>
        <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingHorizontal: space.base, paddingBottom: space.section, gap: space.tight }}>
          <Each of={props.files} key={(file) => file.label}>
            {(file) => (
              <View testID={"agent-change-" + file().label}>
                <View class="group" style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
                  <Button testID={"agent-change-toggle-" + file().label} accessibilityState={{ expanded: isOpen(file()) }} onPress={() => folded.set({ ...folded(), [file().label]: !isOpen(file()) })}
                    hoverStyle={{ backgroundColor: colors.accent }} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(26), paddingHorizontal: space.snug, borderRadius: radius.base }}>
                    <Icon name={isOpen(file()) ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.subtle} />
                    <ChangeLetter status={file().status} />
                    <FileName label={file().label} />
                    <LineCounts additions={file().additions} deletions={file().deletions} />
                  </Button>
                  <IconButton onRowHover testID={"agent-change-open-" + file().label} icon="file-text" label={t("agent.changes.open")} disabled={file().status === "deleted"} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onOpenFile(file().path)} />
                  <If when={file().pending} else={
                    <View testID={"agent-change-settled-" + file().label} accessibilityLabel={t("agent.review.settled")} style={{ width: layout.controlXs, alignItems: "center" }}>
                      <If when={!file().running}><Icon name="check" size={layout.iconXs} color={colors.subtle} /></If>
                    </View>
                  }>
                    <SettleButtons id={file().label} busy={props.busy} onSettle={(keep) => props.onSettle(keep, file().label)} />
                  </If>
                </View>
                <If when={isOpen(file())}>
                  <View style={{ paddingLeft: px(22), paddingBottom: space.base, gap: space.base }}>
                    <If when={file().pending} else={<Edits file={file()} />}>
                      {(pending) => (
                        <Each of={pending().hunks} key={(hunk) => hunk.id}>
                          {(hunk) => (
                            <View testID={"agent-hunk-" + hunk().id} class="group">
                              <AgentDiff testID={"agent-hunk-diff-" + hunk().id} diff={`--- a/${file().label}\n+++ b/${file().label}\n${hunk().patch}`} maxHeight={420} />
                              <If when={pending().hunks.length > 1}>
                                <View style={{ position: "absolute", right: space.snug, top: space.tight, borderRadius: radius.base, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.border }}>
                                  <SettleButtons id={hunk().id} busy={props.busy} onSettle={(keep) => props.onSettle(keep, file().label, hunk().id)} />
                                </View>
                              </If>
                            </View>
                          )}
                        </Each>
                      )}
                    </If>
                  </View>
                </If>
              </View>
            )}
          </Each>
        </Scroll>
      </If>
    </View>
  );
}

function SettleButtons(props: { id: string; busy: boolean; onSettle: (keep: boolean) => void }) {
  return (
    <View style={{ flexDirection: "row" }}>
      <IconButton testID={"agent-undo-" + props.id} icon="undo-2" label={t("agent.review.undo")} disabled={props.busy} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onSettle(false)} />
      <IconButton testID={"agent-keep-" + props.id} icon="check" label={t("agent.review.keep")} disabled={props.busy} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onSettle(true)} />
    </View>
  );
}

/** What the agent said it did to a file that there is nothing left to review of. */
function Edits(props: { file: FileChange }) {
  return (
    <Each of={props.file.edits} key={(edit) => edit.toolId}>
      {(edit) => (
        <If when={edit().diff} else={<Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{t("agent.changes.noDiff")}</Text>}>
          {(diff) => <AgentDiff testID={"agent-change-diff-" + edit().toolId} diff={diff()} />}
        </If>
      )}
    </Each>
  );
}
