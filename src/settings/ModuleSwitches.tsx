import { Text, View } from "nsh";
import { t } from "../i18n";
import { DAEMON_MODULES, MODULES, type ModuleName, type Modules } from "../modules";
import { colors, fontSize, space } from "../theme";
import { Switch } from "../ui";
import { px } from "../uiScale";

/** One switch for each part of outpost that can be turned off. */
export function ModuleSwitches(props: { modules: Modules; onChange: (name: ModuleName, on: boolean) => void }) {
  return (
    <View testID="module-switches">
      <Each of={[...MODULES]} key={(name) => name}>
        {(name) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.wide, paddingVertical: space.base, paddingHorizontal: space.section, borderTopWidth: name() === MODULES[0] ? 0 : 1, borderColor: colors.border }}>
            <View style={{ flex: 1, minWidth: 0, gap: px(2) }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{t(`module.${name()}`)}</Text>
              <Text style={{ color: colors.muted, fontSize: fontSize.label }}>
                {t(`module.${name()}.about`) + (DAEMON_MODULES.includes(name()) ? " " + t("module.onHost") : "")}
              </Text>
            </View>
            <Switch testID={"module-" + name()} label={t(`module.${name()}`)} checked={props.modules[name()]} onChange={(on) => props.onChange(name(), on)} />
          </View>
        )}
      </Each>
    </View>
  );
}
