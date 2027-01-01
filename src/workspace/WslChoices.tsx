// The WSL distributions of a Windows computer, to pick one as a folder's host.
import { Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { t } from "../i18n";
import { colors, fontSize, radius, space } from "../theme";
import { px } from "../uiScale";

/** The distribution a target such as `wsl:Ubuntu:~/project` names. */
export function distributionOf(target: string): string | null {
  return /^wsl:([^:/~]+):/.exec(target)?.[1] ?? null;
}

export function WslChoices(props: { onPick: (target: string) => void }) {
  const names = signal<string[]>([]);
  void Promise.resolve(WorkspaceHost.wslDistributions?.() ?? []).then((found) => names.set(found)).catch(() => undefined);
  return (
    <If when={names().length > 0}>
      <View testID="wsl-choices" style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug }}>
        <Each of={names()}>
          {(name) => (
            <Button testID={"wsl-" + name()} accessibilityLabel={t("workspace.openInWsl", { name: name() })} tooltip={<Text>{t("workspace.openInWsl", { name: name() })}</Text>}
              onPress={() => props.onPick(`wsl:${name()}:~`)}
              style={{ paddingHorizontal: space.base, paddingVertical: px(2), borderRadius: radius.base, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{name()}</Text>
            </Button>
          )}
        </Each>
      </View>
    </If>
  );
}
