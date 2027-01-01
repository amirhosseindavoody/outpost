import { Overlay, Scroll, Text, View, keymap, type JSX } from "nsh";
import { rtlLabel, t } from "../i18n";
import type { ModuleName, Modules } from "../modules";
import { ModuleSwitches } from "../settings/ModuleSwitches";
import { colors, fontSize, radius, space } from "../theme";
import { Button, ButtonRow, PanelFrame, Scrim } from "../ui";
import { px, textPx } from "../uiScale";

export type Choice = { id: string; label: string; chosen: boolean; choose: () => void };

/** The first launch: theme, language and which parts to have. Each choice is saved as it is made. */
export function Welcome(props: {
  themes: Choice[];
  languages: Choice[];
  modules: Modules;
  onModule: (name: ModuleName, on: boolean) => void;
  onClose: () => void;
}) {
  keymap.bind({ escape: props.onClose }, { when: "always", overFocused: true });

  const section = (title: string, content: JSX.Element) => (
    <View style={{ gap: space.base }}>
      <Text style={{ color: colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{title}</Text>
      {content}
    </View>
  );
  const chips = (testID: string, choices: Choice[]) => (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.base }}>
      <Each of={choices} key={(choice) => choice.id}>
        {(choice) => (
          <Button testID={`${testID}-${choice().id}`} size="sm" variant={choice().chosen ? "primary" : "secondary"} label={choice().label} onPress={() => choice().choose()} />
        )}
      </Each>
    </View>
  );

  return (
    <Overlay onCancel={props.onClose} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: space.group }}>
      <Scrim testID="welcome-backdrop" />
      <PanelFrame testID="welcome" width={px(520)} maxWidth="100%" elevation="dialog" padding={space.wide}>
        <Scroll style={{ maxHeight: px(620) }} contentStyle={{ gap: space.wide }}>
          <View style={{ gap: space.snug }}>
            <Text style={{ color: colors.foreground, fontSize: textPx(18), fontWeight: 600, ...rtlLabel }}>{t("welcome.title")}</Text>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{t("welcome.about")}</Text>
          </View>
          {section(t("welcome.theme"), chips("welcome-theme", props.themes))}
          {section(t("welcome.language"), chips("welcome-language", props.languages))}
          {section(t("welcome.parts"), (
            <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }}>
              <ModuleSwitches modules={props.modules} onChange={props.onModule} />
            </View>
          ))}
          <ButtonRow>
            <Button testID="welcome-start" variant="primary" label={t("welcome.start")} onPress={props.onClose} />
          </ButtonRow>
        </Scroll>
      </PanelFrame>
    </Overlay>
  );
}
