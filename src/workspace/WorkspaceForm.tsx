// The form that adds or edits a workspace: its name and where its folder is.
import { Text, View, type Signal } from "nsh";
import { Button, Input } from "nsh/base";
import { colors, fontSize, radius, space } from "../theme";
import { WslChoices, distributionOf } from "./WslChoices";

export function WorkspaceForm(props: {
  name: Signal<string>;
  target: Signal<string>;
  inputStyle: Record<string, unknown>;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={{ paddingTop: space.cozy, gap: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
      <Input testID="workspace-name" value={props.name()} placeholder="Name"
        autoCorrect={false}
        onChange={({ value }) => props.name.set(value)}
        onSubmit={props.onSave}
        style={props.inputStyle} />
      <Input testID="workspace-target" value={props.target()} placeholder="Path or user@host:path"
        autoCorrect={false} autoCapitalize="none"
        onChange={({ value }) => props.target.set(value)}
        onSubmit={props.onSave}
        style={props.inputStyle} />
      <WslChoices onPick={(target) => {
        props.target.set(target);
        if (!props.name().trim()) props.name.set(distributionOf(target) ?? "");
      }} />
      <View style={{ flexDirection: "row", gap: space.cozy }}>
        <Button testID="workspace-save" onPress={props.onSave} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base, backgroundColor: colors.selected }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Save</Text>
        </Button>
        <Button testID="workspace-cancel" onPress={props.onCancel} style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base }}>
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Cancel</Text>
        </Button>
      </View>
    </View>
  );
}
