import { Text, View } from "nsh";
import { Button } from "nsh/base";
import {
  baseReplacementForConflict,
  parseMergeConflicts,
  resolveMergeConflict,
  type ConflictChoice,
} from "./mergeConflicts";
import { IconButton } from "./Icon";
import { colors, fontSize, layout, radius, space } from "./theme";

export function ConflictBar(props: {
  text: () => string;
  stages: () => { base: string | null; current: string | null; incoming: string | null } | null;
  index: () => number;
  onIndex: (next: number) => void;
  onResolved: (next: string, line: number) => void;
}) {
  const conflicts = () => parseMergeConflicts(props.text());
  const active = () => conflicts()[Math.min(props.index(), Math.max(0, conflicts().length - 1))] ?? null;
  const stages = () => props.stages();

  function choose(choice: ConflictChoice) {
    const current = active();
    if (!current) return;
    const stage = stages();
    const fallback = choice === "base"
      ? baseReplacementForConflict(stage?.base, stage?.current, current)
      : null;
    if (choice === "base" && fallback === null && current.baseText === null) return;
    const next = resolveMergeConflict(props.text(), current.index, choice, fallback);
    if (next === null) return;
    const nextCount = parseMergeConflicts(next).length;
    props.onIndex(Math.min(current.index, Math.max(0, nextCount - 1)));
    onResolvedSafe(next, current.startLine);
  }

  function onResolvedSafe(next: string, line: number) {
    props.onResolved(next, line);
  }

  function step(direction: -1 | 1) {
    const count = conflicts().length;
    if (!count) return;
    const next = (props.index() + direction + count) % count;
    props.onIndex(next);
  }

  const baseEnabled = () => {
    const current = active();
    if (!current) return false;
    if (current.baseText !== null) return true;
    const stage = stages();
    return baseReplacementForConflict(stage?.base, stage?.current, current) !== null;
  };

  return (
    <View testID="merge-conflict-bar" style={{
      flexDirection: "row",
      alignItems: "center",
      gap: space.tight,
      paddingHorizontal: space.comfy,
      paddingVertical: space.cozy,
      backgroundColor: colors.warningBg,
      borderBottomWidth: 1,
      borderColor: colors.border,
      flexWrap: "wrap",
    }}>
      <Text testID="merge-conflict-count" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
        {conflicts().length === 0
          ? "No conflict markers remain"
          : `Conflict ${Math.min(props.index(), conflicts().length - 1) + 1} of ${conflicts().length}`}
      </Text>
      <If when={active()}>
        <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label, flexShrink: 1, minWidth: 0 }}>
          {(active()?.currentLabel ?? "Current")} / {(active()?.incomingLabel ?? "Incoming")}
          {active()?.baseLabel ? ` / ${active()?.baseLabel}` : ""}
        </Text>
      </If>
      <IconButton testID="merge-conflict-prev" icon="arrow-up" label="Previous conflict" disabled={conflicts().length === 0} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => step(-1)} />
      <IconButton testID="merge-conflict-next" icon="arrow-down" label="Next conflict" disabled={conflicts().length === 0} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => step(1)} />
      <Button testID="merge-accept-current" disabled={!active()} onPress={() => choose("current")} hoverStyle={choiceHover} style={choiceStyle()}>
        <Text style={choiceText()}>Current</Text>
      </Button>
      <Button testID="merge-accept-incoming" disabled={!active()} onPress={() => choose("incoming")} hoverStyle={choiceHover} style={choiceStyle()}>
        <Text style={choiceText()}>Incoming</Text>
      </Button>
      <Button testID="merge-accept-both" disabled={!active()} onPress={() => choose("both")} hoverStyle={choiceHover} style={choiceStyle()}>
        <Text style={choiceText()}>Both</Text>
      </Button>
      <Button testID="merge-accept-base" disabled={!baseEnabled()} onPress={() => choose("base")} hoverStyle={choiceHover} style={choiceStyle()}>
        <Text style={choiceText()}>Base</Text>
      </Button>
      <If when={conflicts().length === 0}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label }}>Save the file, then stage it.</Text>
      </If>
    </View>
  );
}

const choiceStyle = () => ({
  height: layout.controlXs,
  justifyContent: "center" as const,
  paddingHorizontal: space.cozy,
  borderRadius: radius.base,
});
const choiceHover = { backgroundColor: colors.accent };

const choiceText = () => ({ color: colors.primary, fontSize: fontSize.sm });
